import { eligible, language } from '../src/analysis/filter.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { category, inScope, parseLimit, protectedPath, validPart } from '../src/engine/options.ts'
import { binary, checkRead, streamFile, textLines } from './source.mjs'
import { Parser } from './pool.mjs'

const retry = new Set(['pending', 'changed', 'unavailable', 'failed', 'working'])
function classify(kind, tag, included) {
  if (kind !== 'file') return kind
  if (tag === 'protected') return 'protected'
  if (!included) return 'excluded'
  return 'pending'
}

function register(engine, parent, rows) {
  const { store, epoch, count, options, survey } = engine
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
    const supported = eligible(name)
    const tag = category(path, dir, supported)
    const included = Number(
      tag !== 'protected' &&
        (inScope(tag, options.scope) ||
          engine.overrides.some((p) => path === p || path.startsWith(p + '/'))),
    )
    if (bytes === -1 && (included || kind !== 'file' || version)) {
      count.errors++
      continue
    }
    const state = classify(kind, tag, included)
    const prev = engine.fresh ? null : old.get(path)
    if (dir) {
      count.folders++
      if (!parent.id && tag !== 'protected' && survey.branches.length < 4) survey.branches.push(name)
    } else {
      count.discovered++
      if (kind === 'file') {
        survey.files++
        if (tag === 'source') survey.source++
        if (tag === 'dependency') survey.dependencies++
        if (tag === 'generated') survey.generated++
        if (bytes < 0) survey.unknown++
        else {
          survey.bytes += bytes
          survey.largest = Math.max(survey.largest, bytes)
        }
        if (included) {
          count.eligible++
          survey.scopedBytes += bytes
          if (supported) {
            survey.largestSource = Math.max(survey.largestSource, bytes)
            survey.parseBytes += Math.min(bytes, 4194304)
          }
        }
      }
      if (state === 'protected') count.protected++
      if (state === 'excluded') count.excluded++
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
            ? ['indexed', 'limited', 'binary', 'text', 'streamed', 'oversized'].includes(prev.state)
            : state === prev.state)))
    ) {
      touch.run(epoch, prev.id)
      if (!dir && included && kind === 'file' && state === 'pending') {
        if (prev.state === 'oversized') count.oversized++
        else {
          count.reused++
          tally(count, prev.state)
        }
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
  const visiting = (dir) => {
    engine.survey.path = protectedPath(dir.path) ? 'Protected folder' : dir.path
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
        visiting(dirs[i])
        for await (const page of io.folders(
          dirs.slice(i, i + 16),
          optionsForBrowser(engine, !dirs[0].id),
        )) {
          visiting(page.dir)
          if (page.error) failed.add(page.dir.id)
          else buffer(page.dir, page.items)
          await engine.yieldJob()
        }
      }
    } else
      for (const dir of dirs) {
        await engine.yieldJob()
        visiting(dir)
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
function tally(count, state, delta = 1) {
  if (state === 'indexed' || state === 'limited') count.indexed += delta
  if (state === 'limited') count.limited += delta
  if (state === 'text' || state === 'streamed') count.readable += delta
  if (state === 'streamed') count.streamed += delta
  if (state === 'binary') count.binary += delta
  if (state === 'unavailable' || state === 'failed' || state === 'changed') count.errors += delta
  count.processed += delta
}

// Apply the approved parse limit to metadata already collected. Only invalidate
// cached facts for files that switch between parsed, streamed and skipped.
export async function prepareSizes(engine) {
  const { options, store, count, survey } = engine
  const limit = parseLimit(options.memory)
  if (
    !count.oversized &&
    !count.streamed &&
    (survey.largest <= limit || (options.stream && !count.reused))
  )
    return
  const select = store.sql(`SELECT * FROM entries WHERE id>? AND included=1 AND kind='file' AND (
      (state='oversized' AND (?=1 OR bytes<=?)) OR
      (state='streamed' AND bytes<=?) OR
      (bytes>? AND (state IN ('indexed','limited','text') OR (?=0 AND state<>'oversized')))
    ) ORDER BY id LIMIT 256`)
  const insert =
    store.sql(`INSERT INTO entries(path,parent,name,kind,tag,included,bytes,version,seen,state,lang)
    VALUES(?,?,?,'file',?,1,?,?,?,?,?)`)
  let after = 0
  for (;;) {
    const rows = select.all(after, Number(options.stream), limit, limit, limit, Number(options.stream))
    if (!rows.length) break
    store.transaction(() => {
      for (const row of rows) {
        after = row.id
        const state = row.bytes > limit && !options.stream ? 'oversized' : 'pending'
        if (state === 'oversized') count.oversized++
        if (row.state === 'pending') {
          store.sql('UPDATE entries SET state=? WHERE id=?').run(state, row.id)
          continue
        }
        if (row.state === 'oversized') count.oversized--
        else {
          count.reused--
          tally(count, row.state, -1)
        }
        count.changed++
        store.sql('DELETE FROM entries WHERE id=?').run(row.id)
        insert.run(
          row.path,
          row.parent,
          row.name,
          row.tag,
          row.bytes,
          row.version,
          row.seen,
          state,
          row.lang,
        )
      }
    })
    await engine.yieldJob()
  }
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
    if (
      batch.length >= engine.monitor.batch ||
      (batch.length && bytes + file.bytes > Math.min(max, engine.monitor.reduced ? 262144 : 1048576))
    )
      break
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
  await engine.yieldJob()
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
  const loops = Array.from({ length: workers }, async (_, slot) => {
    const parser = new Parser(Math.max(48, Math.floor((memory * 0.54) / workers)))
    engine.workers.add(parser)
    try {
      while (true) {
        await engine.yieldJob()
        if (slot >= engine.monitor.limit(workers)) {
          parser.release()
          if (!engine.store.sql("SELECT 1 FROM entries WHERE state='pending' LIMIT 1").get()) break
          await delay(100)
          continue
        }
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
