import { eligible, language } from '../src/analysis/filter.ts'
import { category, inScope, parseLimit, validPart } from '../src/engine/options.ts'
import { binary, checkRead, streamFile, textLines } from './source.mjs'
import { Parser } from './pool.mjs'

const retry = new Set(['pending', 'changed', 'unavailable', 'failed', 'working'])
function classify(kind, tag, included, size, options) {
  if (kind !== 'file') return kind
  if (tag === 'protected') return 'protected'
  if (!included) return 'excluded'
  if (size > parseLimit(options.memory) && !options.stream) return 'oversized'
  return 'pending'
}

function register(engine, parent, rows) {
  const { store, epoch, count, options } = engine
  const old = store.sql('SELECT id,kind,version,state,included,bytes,tag FROM entries WHERE path=?')
  const insert = store.sql(
    'INSERT INTO entries(path,parent,name,kind,tag,included,bytes,version,seen,state,lang) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
  )
  const touch = store.sql('UPDATE entries SET seen=?,expanded=0 WHERE id=?')
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const [name, kind, bytes, version] = row
    if (
      typeof name !== 'string' ||
      name.length > 1024 ||
      !validPart(name) ||
      !['file', 'link', 'special', 'dir'].includes(kind) ||
      !Number.isSafeInteger(bytes) ||
      bytes < -1 ||
      typeof version !== 'string' ||
      version.length > 255
    ) {
      count.errors++
      continue
    }
    const path = parent.path ? parent.path + '/' + name : name
    if (path.length > 16384) {
      count.errors++
      continue
    }
    const dir = kind === 'dir'
    const tag = category(path, dir, eligible(name))
    const included = Number(
      tag !== 'protected' &&
        (inScope(tag, options.scope) ||
          engine.overrides.some((p) => path === p || path.startsWith(p + '/'))),
    )
    if (bytes === -1 && (included || kind !== 'file' || version)) {
      count.errors++
      continue
    }
    const state = classify(kind, tag, included, bytes, options)
    const prev = engine.fresh ? null : old.get(path)
    if (dir) count.folders++
    else {
      count.discovered++
      if (kind === 'file' && included) count.eligible++
      if (state === 'protected') count.protected++
      if (state === 'excluded') count.excluded++
      if (state === 'oversized') count.oversized++
      if (state === 'link' || state === 'special') count.metadata++
    }
    if (
      prev &&
      prev.kind === kind &&
      prev.included === included &&
      prev.tag === tag &&
      (dir ||
        (prev.version === version &&
          prev.bytes === bytes &&
          !retry.has(prev.state) &&
          (state === 'pending'
            ? ['indexed', 'limited', 'binary', 'text', 'streamed'].includes(prev.state)
            : state === prev.state) &&
          (state !== 'pending' ||
            prev.state === 'binary' ||
            bytes > parseLimit(options.memory) === (prev.state === 'streamed'))))
    ) {
      touch.run(epoch, prev.id)
      if (!dir && included && kind === 'file' && state === 'pending') {
        count.reused++
        tally(count, prev.state)
      }
      continue
    }
    // Directory identities remain stable so children keep their parent.
    if (prev && dir && prev.kind === 'dir') {
      store
        .sql("UPDATE entries SET included=?,tag=?,seen=?,expanded=0,state='dir' WHERE id=?")
        .run(included, tag, epoch, prev.id)
      continue
    }
    if (prev) store.sql('DELETE FROM entries WHERE id=?').run(prev.id)
    if (!dir) count.changed++
    insert.run(
      path,
      parent.id,
      name,
      kind,
      tag,
      included,
      bytes,
      version,
      epoch,
      state,
      kind === 'file' ? language(path) : null,
    )
  }
}
function optionsForBrowser(engine, root) {
  return root ? { scope: engine.options.scope, overrides: engine.overrides } : undefined
}
export async function inventory(engine) {
  const { store, epoch, count, io } = engine
  engine.fresh = !store.sql('SELECT 1 FROM entries LIMIT 1').get()
  let dirs = [{ id: 0, path: '' }]
  // Keep the work queue in SQLite. Buffer bounded slices of the inventory,
  // including directory completion flags. A transaction per tiny directory
  // dominates scan time on wide projects once the index has spilled to disk.
  const expanded = store.sql('UPDATE entries SET expanded=1,state=? WHERE id=?')
  let pages = [],
    pending = 0
  const flush = (finished = [], failed = new Set()) => {
    store.transaction(() => {
      for (const page of pages) register(engine, page.dir, page.items)
      for (const dir of finished)
        if (dir.id) expanded.run(failed.has(dir.id) ? 'unavailable' : 'dir', dir.id)
    })
    pages = []
    pending = 0
  }
  const buffer = (dir, items) => {
    pages.push({ dir, items })
    pending += items.length
    if (pending >= 768) flush()
  }
  while (dirs.length) {
    await engine.yieldJob()
    const failed = new Set()
    if (io.folders) {
      for (let i = 0; i < dirs.length; i += 16) {
        for await (const page of io.folders(
          dirs.slice(i, i + 16),
          optionsForBrowser(engine, !dirs[0].id),
        )) {
          if (page.error) failed.add(page.dir.id)
          else buffer(page.dir, page.items)
          await engine.yieldJob()
        }
      }
    } else
      for (const dir of dirs) {
        await engine.yieldJob()
        const iterator = io.list(dir.path)[Symbol.asyncIterator]()
        try {
          for (;;) {
            let next
            try {
              next = await iterator.next()
            } catch {
              failed.add(dir.id)
              break
            }
            if (next.done) break
            buffer(dir, next.value)
            await engine.yieldJob()
          }
        } finally {
          await iterator.return?.()
        }
      }
    if (failed.has(0)) throw Error('Unable to read this repository. Check access and reopen the folder.')
    count.errors += failed.size
    flush(dirs, failed)
    dirs = store
      .sql(
        "SELECT id,path FROM entries WHERE kind='dir' AND expanded=0 AND seen=? ORDER BY id LIMIT 128",
      )
      .all(epoch)
  }
  let after = 0
  for (;;) {
    const stale = store
      .sql('SELECT id FROM entries WHERE seen<>? AND id>? ORDER BY id LIMIT 512')
      .all(epoch, after)
    if (!stale.length) break
    store.transaction(() => {
      for (const row of stale) {
        store.sql('DELETE FROM entries WHERE id=?').run(row.id)
        after = row.id
      }
    })
    count.removed += stale.length
    await engine.yieldJob()
  }
  // Children are inserted after their parent. Summing from the leaves up
  // avoids materializing every path in a JavaScript tree.
  let cursor = Number.MAX_SAFE_INTEGER
  while (true) {
    const batch = store
      .sql("SELECT id FROM entries WHERE kind='dir' AND expanded=1 AND id<? ORDER BY id DESC LIMIT 512")
      .all(cursor)
    if (!batch.length) break
    store.transaction(() => {
      for (const { id } of batch) {
        store
          .sql(
            "UPDATE entries SET total=(SELECT coalesce(sum(CASE WHEN kind='dir' THEN total ELSE 1 END),0) FROM entries WHERE parent=?) WHERE id=?",
          )
          .run(id, id)
        cursor = id
      }
    })
    await engine.yieldJob()
  }
}
function tally(count, state) {
  if (state === 'indexed' || state === 'limited') count.indexed++
  if (state === 'limited') count.limited++
  if (state === 'text' || state === 'streamed') count.readable++
  if (state === 'streamed') count.streamed++
  if (state === 'binary') count.binary++
  if (state === 'unavailable' || state === 'failed' || state === 'changed') count.errors++
  count.processed++
}
function finish(engine, file, state, lines = null, result = null) {
  const { store, count } = engine
  store
    .sql('UPDATE entries SET state=?,lines=?,client=?,backend=? WHERE id=?')
    .run(state, lines, Number(!!result?.client), Number(!!result?.backend), file.id)
  if (result) {
    const def = store.sql('INSERT INTO defs VALUES(?,?,?,?,?)')
    const ref = store.sql('INSERT INTO refs VALUES(?,?,?,?)')
    for (const row of result.defs) def.run(file.id, ...row)
    for (const row of result.refs) ref.run(file.id, ...row)
    for (const label of result.frameworks) ref.run(file.id, 'technology', label, 0)
  }
  if (!lines) store.sql('DELETE FROM anchors WHERE file=?').run(file.id)
  tally(count, state)
}
// Read batches are limited by both number and bytes. Cap individual parser
// jobs as well as per-worker heaps. Streaming has a separate fixed buffer.
function take(engine) {
  const { store, options } = engine
  const max = parseLimit(options.memory)
  const batch = []
  let bytes = 0
  for (const file of store
    .sql("SELECT id,path,version,bytes,tag FROM entries WHERE state='pending' ORDER BY id LIMIT 24")
    .all()) {
    if (batch.length && bytes + file.bytes > Math.min(max, 1024 * 1024)) break
    bytes += file.bytes
    batch.push(file)
  }
  store.transaction(() => {
    for (const f of batch) store.sql("UPDATE entries SET state='working' WHERE id=?").run(f.id)
  })
  return batch
}
async function parse(engine, parser, inputs) {
  if (!inputs.length) return
  await engine.yieldJob()
  const rows = await parser.run(
    'facts',
    inputs.map(({ file, text }) => ({ path: file.path, text })),
  )
  if (!rows && inputs.length > 1) {
    const half = Math.floor(inputs.length / 2)
    await parse(engine, parser, inputs.slice(0, half))
    await parse(engine, parser, inputs.slice(half))
    return
  }
  engine.store.transaction(() =>
    inputs.forEach(({ file, lines }, i) => {
      const r = rows?.[i]
      finish(engine, file, r ? (r.truncated ? 'limited' : 'indexed') : 'failed', lines, r)
    }),
  )
}
async function indexBatch(engine, parser, batch) {
  const { options, io, store } = engine
  const max = parseLimit(options.memory)
  const first = batch[0]
  if (first.bytes > max) {
    const { state, line } = await streamFile(engine, first)
    finish(engine, first, state, line)
    return
  }
  const rows = await io.read(
    batch.map((f) => ({ path: f.path, version: f.version, at: 0, max: f.bytes })),
  )
  const inputs = []
  store.transaction(() => {
    for (const [i, file] of batch.entries()) {
      const error = checkRead(file, rows[i], 0, file.bytes)
      if (error) {
        finish(engine, file, error)
        continue
      }
      const { data } = rows[i]
      engine.count.bytes += data.length
      if (binary(data)) {
        finish(engine, file, 'binary')
        continue
      }
      const lines = textLines(store, file, data)
      if (!eligible(file.path.split('/').at(-1)) || !file.bytes) {
        finish(engine, file, 'text', lines)
        continue
      }
      inputs.push({ file, lines, text: data.toString('utf8') })
    }
  })
  await parse(engine, parser, inputs)
}
export async function indexFiles(engine) {
  const { memory, workers } = engine.options
  const loops = Array.from({ length: workers }, async () => {
    const parser = new Parser(Math.max(48, Math.floor((memory * 0.54) / workers)))
    engine.workers.add(parser)
    try {
      while (true) {
        await engine.yieldJob()
        const batch = take(engine)
        if (!batch.length) break
        await indexBatch(engine, parser, batch)
      }
    } finally {
      await parser.close()
      engine.workers.delete(parser)
    }
  })
  const results = await Promise.allSettled(loops)
  for (const r of results) if (r.status === 'rejected') throw r.reason
}
