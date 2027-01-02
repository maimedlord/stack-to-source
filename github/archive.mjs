import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { statfsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname } from 'node:path'
import yauzl from 'yauzl'
import { validPart, batchSize } from '../src/engine/options.ts'

const MiB = 1024 * 1024
export const limits = Object.freeze({
  download: 2048 * MiB,
  expanded: 8192 * MiB,
  entries: 500000,
  reserve: 96 * MiB,
})
export function free(path) {
  try {
    const s = statfsSync(path)
    const bytes = s.bsize * s.bavail
    return Number.isFinite(bytes) && bytes >= 0 ? bytes : null
  } catch {
    return null
  }
}
function checkRoom(dir, expected = 0) {
  const available = free(dir)
  if (available !== null && available < limits.reserve + expected)
    throw Error('Not enough free space. Free up disk space and try again.')
}

// Only bytes from GitHub or an already registered local ZIP reach this function.
export async function transfer(stream, destination, signal, progress, expected) {
  let total = 0,
    last = 0
  const hash = createHash('sha256')
  const output = destination ? await open(destination, 'wx', 0o600) : undefined
  try {
    if (output) checkRoom(dirname(destination), expected?.bytes ?? 0)
    for await (const chunk of stream) {
      signal.throwIfAborted()
      total += chunk.length
      if (total > limits.download) throw Error('The ZIP exceeds the 2 GiB download limit.')
      if (expected && total > expected.bytes) throw changed()
      hash.update(chunk)
      if (output) {
        if (total - last > 8 * MiB) {
          last = total
          checkRoom(dirname(destination))
        }
        await output.writeFile(chunk)
      }
      progress.received = total
    }
    signal.throwIfAborted()
    const digest = hash.digest('hex')
    if (expected && (total !== expected.bytes || digest !== expected.digest)) throw changed()
    if (!total) throw Error('The downloaded ZIP was empty.')
    return { bytes: total, digest }
  } finally {
    await output?.close()
  }
}
export const changed = () => Error('This ZIP was changed or replaced. It has been left untouched.')
const invalid = () =>
  Error('This archive contains invalid paths, conflicting names or unsupported entries.')
const invalidZip = () => Error('The ZIP is incomplete or invalid. Download the revision again.')

// Repository names stay inside SQLite as data. Never create a working tree,
// follow archive links, honor mode bits or launch a checkout hook.
export async function unpack(file, output, sha, signal, progress) {
  const zip = await yauzl
    .openPromise(file, { autoClose: false, strictFileNames: true, validateEntrySizes: true })
    .catch(() => {
      throw invalidZip()
    })
  let db
  try {
    if (!zip.entryCount || zip.entryCount > limits.entries)
      throw Error('Choose an archive with at most 500,000 entries.')
    if (zip.comment.toLowerCase() !== sha)
      throw Error('The ZIP does not match the requested GitHub commit.')
    progress.entries = zip.entryCount
    progress.processed = 0
    progress.bytes = 0
    checkRoom(dirname(output))
    db = new DatabaseSync(output)
    db.exec(`PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA cache_size=-8192;
      CREATE TABLE nodes(id INTEGER PRIMARY KEY,path TEXT UNIQUE,parent TEXT,name TEXT,kind TEXT,bytes INTEGER,version TEXT);
      CREATE INDEX children ON nodes(parent,id);
      CREATE TABLE chunks(id INTEGER,at INTEGER,body BLOB,PRIMARY KEY(id,at)) WITHOUT ROWID;
      BEGIN;`)
    const find = db.prepare('SELECT kind FROM nodes WHERE path=?')
    const insert = db.prepare(
      'INSERT INTO nodes(path,parent,name,kind,bytes,version) VALUES(?,?,?,?,?,?)',
    )
    const put = db.prepare('INSERT INTO chunks VALUES(?,?,?)')
    let root,
      previous = '',
      count = 0,
      skipped = 0,
      expanded = 0,
      consumed = 0,
      spaceAt = 0,
      nodes = 0
    const record = (path, parent, name, kind, bytes = 0, version = '') => {
      if (++nodes > limits.entries) throw invalid()
      return insert.run(path, parent, name, kind, bytes, version).lastInsertRowid
    }
    for await (const entry of zip.eachEntry()) {
      signal.throwIfAborted()
      const name = entry.fileName
      const folder = name.endsWith('/')
      const parts = (folder ? name.slice(0, -1) : name).split('/')
      const prefix = parts.shift()
      root ??= prefix
      if (
        !validPart(prefix) ||
        prefix !== root ||
        name.length > 4096 ||
        parts.length > 128 ||
        parts.some((p) => !validPart(p) || /[\x00-\x1f\x7f]/.test(p) || Buffer.byteLength(p) > 255) ||
        (!parts.length && !folder) ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0 ||
        entry.isEncrypted()
      )
        throw invalid()
      progress.processed++
      if (progress.processed % 250 === 0) checkRoom(dirname(output))
      if (!parts.length) continue
      const type = (entry.externalFileAttributes >>> 16) & 0xf000
      if (type === 0xa000) {
        skipped++
        continue
      }
      if (type !== 0 && type !== (folder ? 0x4000 : 0x8000)) throw invalid()
      const size = entry.uncompressedSize
      if (expanded + size > limits.expanded)
        throw Error('The archive exceeds the 8 GiB extraction limit.')
      if (folder && size !== 0) throw invalid()
      const leaf = folder ? undefined : parts.pop()
      const parent = parts.join('/')
      if (parent !== previous) {
        let dir = ''
        for (const part of parts) {
          const path = dir ? dir + '/' + part : part
          const row = find.get(path)
          if (!row) record(path, dir, part, 'dir')
          else if (row.kind !== 'dir') throw invalid()
          dir = path
        }
        previous = parent
      }
      if (folder) continue
      const path = parent ? parent + '/' + leaf : leaf
      if (find.get(path)) throw invalid()
      const id = record(path, parent, leaf, 'file', size, sha + ':' + entry.crc32)
      if (size > 8 * MiB) checkRoom(dirname(output), size)
      let at = 0,
        crc = 0
      const body = await zip.openReadStreamPromise(entry)
      for await (const chunk of body) {
        signal.throwIfAborted()
        if (at + chunk.length > size) throw invalidZip()
        crc = crc32(chunk, crc)
        put.run(id, at, chunk)
        at += chunk.length
        consumed += chunk.length
        progress.bytes = consumed
        if (consumed - spaceAt >= 8 * MiB) {
          checkRoom(dirname(output))
          spaceAt = consumed
        }
      }
      if (at !== size || crc !== entry.crc32) throw invalidZip()
      count++
      expanded += at
    }
    if (!count) throw Error('No regular files were found in this revision.')
    db.exec('COMMIT')
    return { count, expanded, skipped }
  } catch (e) {
    signal.throwIfAborted()
    if (e.code === 'ERR_SQLITE_ERROR')
      throw Error('Cannot unpack the snapshot. Check the available disk space.')
    if (
      !/^(This archive|The archive|The ZIP|Choose an archive|No regular files|Not enough free space)/.test(
        e.message,
      )
    )
      throw invalidZip()
    throw e
  } finally {
    db?.close()
    zip.close()
  }
}

// Provide the same paged reads as a local folder, without decoding entire
// files. Stable versions allow reuse of a saved index after reopening the ZIP.
export function archiveIO(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  const children = db.prepare(
    'SELECT id,name,kind,bytes,version FROM nodes WHERE parent=? AND id>? ORDER BY id LIMIT ?',
  )
  const node = db.prepare("SELECT id,bytes,version FROM nodes WHERE path=? AND kind='file'")
  const chunks = db.prepare(
    'SELECT at,body FROM chunks WHERE id=? AND at>=(SELECT max(at) FROM chunks WHERE id=? AND at<=?) AND at<? ORDER BY at',
  )
  return {
    close() {
      db.close()
    },
    async *list(path) {
      let cursor = 0
      while (true) {
        const rows = children.all(path, cursor, batchSize)
        if (rows.length) yield rows.map((r) => [r.name, r.kind, r.bytes, r.version])
        if (rows.length < batchSize) break
        cursor = rows.at(-1).id
      }
    },
    async read(requests) {
      return requests.map(({ path, at, max, version }) => {
        const f = node.get(path)
        if (!f || (version && version !== f.version)) return { error: 'changed' }
        const end = Math.min(f.bytes, at + max)
        const data = Buffer.alloc(Math.max(0, end - at))
        if (data.length) {
          for (const chunk of chunks.iterate(f.id, f.id, at, end)) {
            const start = Math.max(at, chunk.at)
            data.set(chunk.body.subarray(start - chunk.at, end - chunk.at), start - at)
          }
        }
        return { data, size: f.bytes, version: f.version }
      })
    },
  }
}
