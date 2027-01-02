import { blockSize, defaultReadSize, parseLimit } from '../src/engine/options.ts'

const range = (file, at, max, reveal = false) => ({
  path: file.path,
  version: file.version,
  at,
  max,
  reveal,
})
const changed = 'This file changed. Refresh the index to read the current version.'
export function checkRead(file, row, at, max) {
  if (row?.error === 'changed' || (row?.version && file.version && row.version !== file.version))
    return 'changed'
  if (!row?.data || row.size !== file.bytes || row.data.length !== Math.min(max, file.bytes - at))
    return 'unavailable'
  return null
}
async function read(io, file, at, max, reveal = false) {
  const [r] = await io.read([range(file, at, max, reveal)])
  const error = checkRead(file, r, at, max)
  if (error)
    throw Error(
      error === 'changed' ? changed : 'File unavailable. Check read access and refresh the index.',
    )
  return r.data
}
export function binary(data) {
  if (data.includes(0)) return true
  let controls = 0
  const n = Math.min(8192, data.length)
  for (let i = 0; i < n; i++) if (data[i] < 9 || (data[i] > 13 && data[i] < 32)) controls++
  return controls > n / 20
}
// Anchors fit on disk even for a multi-gigabyte file. Record the next
// line start every 512 lines and continuation offsets on very long lines.
function checkpointLines(store, file, data, at, point) {
  let { line, start } = point
  const insert = store.sql('INSERT OR REPLACE INTO anchors VALUES(?,?,?)')
  // Keep the first byte of the current line as well as its continuation.
  insert.run(file.id, start, line)
  if (at !== start) insert.run(file.id, at, line)
  for (let i = data.indexOf(10); i >= 0; i = data.indexOf(10, i + 1)) {
    line++
    start = at + i + 1
    if (line % 512 === 1) insert.run(file.id, start, line)
  }
  return { line, start }
}
export function textLines(store, file, data) {
  let point = { line: 1, start: 0 }
  for (let at = 0; at < data.length; at += blockSize) {
    point = checkpointLines(store, file, data.subarray(at, at + blockSize), at, point)
  }
  return point.line
}
export async function streamFile(engine, file) {
  const { io, store } = engine
  let point = { line: 1, start: 0 }
  for (let at = 0; at < file.bytes; at += blockSize) {
    await engine.yieldJob()
    const [row] = await io.read([range(file, at, blockSize)])
    const error = checkRead(file, row, at, blockSize)
    if (error) return { state: error }
    if (binary(row.data)) return { state: 'binary' }
    point = store.transaction(() => checkpointLines(store, file, row.data, at, point))
    engine.count.bytes += row.data.length
  }
  return { state: 'streamed', line: point.line }
}
const continuation = (b) => (b & 0xc0) === 0x80
// A page is bounded by bytes, including when one source line spans many
// megabytes. 'before' walks back without creating an unbounded page stack.
export async function sourcePage(engine, { id, at, before, line, reveal = false }) {
  const { io, store, options } = engine
  const file = store.sql('SELECT * FROM entries WHERE id=?').get(id)
  if (!file || file.kind !== 'file') throw Error('Select a regular file.')
  if (file.tag === 'protected' && reveal !== true)
    throw Error('Explicit permission is required to view this protected file.')
  if (file.bytes === -1) {
    // Excluded browser entries have no file handle or stat until opened.
    const [meta] = await io.read([range(file, 0, 0, reveal)])
    if (!meta?.version || meta.error) throw Error('File unavailable. Check read access.')
    file.version = meta.version
    file.bytes = meta.size
  }
  if (file.state === 'binary') throw Error('Binary file. Only metadata is available.')
  if (file.bytes > parseLimit(options.memory) && !options.stream)
    throw Error('Enable large-file streaming in engine settings.')
  const full = file.bytes <= defaultReadSize
  const upper = full ? file.bytes : Math.min(before ?? file.bytes, file.bytes)
  if (!Number.isSafeInteger(upper) || upper < 0) throw Error('Invalid page boundary.')
  let start = full
    ? 0
    : Math.min(upper, Math.max(0, before !== undefined ? before - defaultReadSize : (at ?? 0)))
  if (!Number.isSafeInteger(start) || start < 0) throw Error('Invalid source position.')
  let first = 1
  if (!full && line !== undefined) {
    if (!Number.isSafeInteger(line) || line <= 0 || !file.lines)
      throw Error('Line index unavailable for this file.')
    line = Math.min(line, file.lines)
    const anchor = store
      .sql('SELECT at,line FROM anchors WHERE file=? AND line<=? ORDER BY line DESC LIMIT 1')
      .get(file.id, line)
    if (anchor) {
      const row = store
        .sql('SELECT at FROM anchors WHERE file=? AND line=? ORDER BY at LIMIT 1')
        .get(file.id, anchor.line)
      start = row.at
      first = anchor.line
      while (first < line && start < file.bytes) {
        // Jump over the interior of exceptionally long lines.
        const skip = store
          .sql('SELECT at FROM anchors WHERE file=? AND line=? ORDER BY at DESC LIMIT 1')
          .get(file.id, first)
        if (skip && skip.at > start) start = skip.at
        const block = await read(io, file, start, blockSize, reveal)
        let i = -1
        while (first < line && (i = block.indexOf(10, i + 1)) >= 0) first++
        start += i < 0 ? block.length : i + 1
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
  } else if (start) {
    const checkpoint = store
      .sql('SELECT at,line FROM anchors WHERE file=? AND at<=? ORDER BY at DESC LIMIT 1')
      .get(id, start)
    first = checkpoint?.line ?? 0
    if (checkpoint) {
      for (let offset = checkpoint.at; offset < start; offset += blockSize) {
        const bytes = await read(io, file, offset, Math.min(blockSize, start - offset), reveal)
        for (let p = bytes.indexOf(10); p >= 0; p = bytes.indexOf(10, p + 1)) first++
      }
    }
  }
  const len = Math.min(upper - start, defaultReadSize + 4)
  const bytes = await read(io, file, start, len, reveal)
  if (binary(bytes)) throw Error('Binary file. Only metadata is available.')
  let end = Math.min(defaultReadSize, bytes.length)
  let skip = 0
  if (before !== undefined && start) {
    const br = bytes.indexOf(10)
    if (br >= 0 && br < defaultReadSize / 2) skip = br + 1
    else while (skip < end && continuation(bytes[skip])) skip++
    if (skip && first) for (let i = 0; i < skip; i++) if (bytes[i] === 10) first++
  } else if (end < bytes.length) {
    const br = bytes.lastIndexOf(10, end - 1)
    if (br >= defaultReadSize / 2) end = br + 1
    else while (end > 0 && continuation(bytes[end])) end--
  }
  if (end <= skip && bytes.length) throw Error('Text encoding unavailable.')
  return {
    id,
    path: file.path,
    lang: file.lang,
    bytes: file.bytes,
    lines: file.lines,
    start: start + skip,
    first,
    next: start + end < file.bytes ? start + end : null,
    text: bytes.subarray(skip, end).toString('utf8'),
    version: file.version,
  }
}
