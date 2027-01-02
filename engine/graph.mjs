import { posix } from 'node:path'
import { createHash } from 'node:crypto'
import { Parser } from './pool.mjs'
import { checkRead } from './source.mjs'

const analyzed = "state IN ('indexed','limited')"
const contextFile =
  /(\.service$|(?:compose[^/]*\.ya?ml|nginx\.conf|package\.json|pyproject\.toml|next\.config\.[^/]+|main\.py|settings\.py|schema\.sql)$)/i
const extensions = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.vue',
  '.svelte',
  '.json',
]

// Resolve across analysis windows, including installed dependencies. Do not
// evaluate package scripts, resolve a symlink or infer a match by basename.
function target(store, path, spec) {
  const dir = posix.dirname(path)
  const py = /\.pyi?$/.test(path)
  const roots = []
  if (py) {
    const level = spec.match(/^\.+/)?.[0].length ?? 0
    const mod = spec.slice(level).replaceAll('.', '/')
    if (level) roots.push(posix.join(dir, '../'.repeat(level - 1), mod))
    else {
      roots.push(mod)
      const lib = path.match(/^(.*?site-packages)\//)?.[1]
      if (lib) roots.push(posix.join(lib, mod))
    }
  } else if (spec.startsWith('.')) roots.push(posix.join(dir, spec))
  else if (/^[@~]\//.test(spec)) roots.push('src/' + spec.slice(2))
  else {
    roots.push(spec)
    let parent = dir
    for (let i = 0; i < 48; i++) {
      roots.push(posix.join(parent, 'node_modules', spec))
      if (parent === '.' || parent === '/') break
      parent = posix.dirname(parent)
    }
  }
  const find = store.sql(
    "SELECT id FROM entries WHERE path=? AND kind='file' AND included=1 AND state NOT IN ('binary','unavailable','changed')",
  )
  const exists = store.sql("SELECT 1 FROM entries WHERE path=? AND kind='dir' AND included=1")
  for (const base of roots) {
    if (!base || base.startsWith('../') || base.startsWith('/')) continue
    if (base.includes('node_modules/') && !exists.get(base.split('node_modules/')[0] + 'node_modules'))
      continue
    const exact = find.get(base)
    if (exact) return exact.id
    for (const ext of py ? ['.py', '/__init__.py'] : extensions) {
      const to = find.get(base + ext)
      if (to) return to.id
    }
    if (!py && exists.get(base))
      for (const ext of extensions) {
        const to = find.get(base + '/index' + ext)
        if (to) return to.id
      }
    if (!py && base.endsWith('.js')) {
      const to = find.get(base.slice(0, -3) + '.ts') || find.get(base.slice(0, -3) + '.tsx')
      if (to) return to.id
    }
  }
}
async function imports(engine) {
  const { store } = engine
  if (!engine.dirty) return
  engine.step = {
    done: 0,
    total: store.sql("SELECT count(*) AS n FROM refs WHERE kind='import'").get().n,
    unit: 'imports',
  }
  store.db.exec('DELETE FROM edges WHERE unit IS NULL')
  const put = store.sql("INSERT INTO edges VALUES(?,?,'imports',?,?,0,0,NULL,?)")
  const select = store.sql(
    "SELECT r.rowid AS n,r.file,r.name,r.line,f.path FROM refs r JOIN entries f ON f.id=r.file WHERE r.kind='import' AND r.rowid>? ORDER BY r.rowid LIMIT 400",
  )
  let cursor = 0
  for (;;) {
    const rows = select.all(cursor)
    if (!rows.length) break
    store.transaction(() => {
      for (const r of rows) {
        cursor = r.n
        const to = target(store, r.path, r.name)
        if (to && to !== r.file) put.run(r.file, to, r.line, r.name, r.file)
      }
    })
    engine.step.done += rows.length
    await engine.yieldJob()
  }
}

const fields = 'id,path,bytes,version,tag,client,backend'
async function* windows(engine) {
  const { store, options } = engine
  const budget = Math.min(32, options.memory / 68) * 1024 * 1024
  const maxFiles = Math.min(3200, Math.max(300, Math.floor(options.memory * 1.6)))
  const where = analyzed + " AND tag IN ('source','extra')"
  const totals = store.sql('SELECT count(*) AS n,sum(bytes) AS bytes FROM entries WHERE ' + where).get()
  engine.step = { done: 0, total: totals.n, unit: 'source files' }
  const split = totals.n > maxFiles || totals.bytes > budget
  const limit = split ? Math.floor(maxFiles * 0.64) : maxFiles
  const size = split ? budget * 0.64 : budget
  engine.count.partitioned = split
  // Reserve room for referenced handlers, service configuration and schemas.
  // The graph window's identity includes the versions of all those supporting
  // files, so an edit invalidates every window that depends on it.
  const common = []
  if (split) {
    let cursor = ''
    const candidates = store.sql(
      'SELECT ' + fields + ' FROM entries WHERE ' + where + ' AND path>? ORDER BY path LIMIT 512',
    )
    for (;;) {
      const rows = candidates.all(cursor)
      if (!rows.length) break
      for (const f of rows) {
        cursor = f.path
        if (common.length < maxFiles && (contextFile.test(f.path) || f.backend)) common.push(f)
      }
      if (common.length >= maxFiles) break
      await engine.yieldJob()
    }
    common.sort((a, b) => Number(contextFile.test(b.path)) - Number(contextFile.test(a.path)))
  }
  function expand(files, bytes) {
    const selected = new Map(files.map((f) => [f.id, f]))
    const own = new Set(files.map((f) => f.path))
    const add = (f) => {
      if (!f || selected.has(f.id) || selected.size >= maxFiles || bytes + f.bytes > budget) return
      selected.set(f.id, f)
      bytes += f.bytes
    }
    if (split) {
      const byId = store.sql('SELECT ' + fields + ' FROM entries WHERE id=? AND ' + where)
      const adjacent = store.sql(
        'SELECT dst AS id FROM edges WHERE src=? AND unit IS NULL UNION ALL SELECT src AS id FROM edges WHERE dst=? AND unit IS NULL LIMIT 64',
      )
      for (const f of common)
        if (contextFile.test(f.path) && selected.size < maxFiles * 0.72 && bytes < budget * 0.72) add(f)
      for (const file of selected.values()) {
        if (selected.size >= maxFiles * 0.86 || bytes >= budget * 0.86) break
        for (const { id } of adjacent.all(file.id, file.id)) if (!selected.has(id)) add(byId.get(id))
      }
      for (const f of common) add(f)
    }
    return { files: [...selected.values()], own }
  }
  let files = [],
    bytes = 0
  for (const tag of ['source', 'extra']) {
    let cursor = ''
    const read = store.sql(
      'SELECT ' +
        fields +
        ' FROM entries WHERE ' +
        analyzed +
        ' AND tag=? AND path>? ORDER BY path LIMIT 256',
    )
    while (true) {
      const rows = read.all(tag, cursor)
      if (!rows.length) break
      for (const f of rows) {
        cursor = f.path
        if (files.length && (files.length >= limit || bytes + f.bytes > size)) {
          yield expand(files, bytes)
          files = []
          bytes = 0
        }
        files.push(f)
        bytes += f.bytes
      }
      await engine.yieldJob()
    }
  }
  if (files.length) yield expand(files, bytes)
}
async function readInputs(engine, files) {
  const inputs = []
  for (let index = 0; index < files.length;) {
    const requests = []
    let bytes = 0
    while (index < files.length && requests.length < engine.monitor.batch) {
      const file = files[index]
      if (bytes && bytes + file.bytes > (engine.monitor.reduced ? 262144 : 1048576)) break
      bytes += file.bytes
      requests.push({ path: file.path, version: file.version, at: 0, max: file.bytes })
      index++
    }
    await engine.yieldJob()
    const results = await engine.io.read(requests)
    for (const [i, row] of results.entries()) {
      const file = files[index - requests.length + i]
      const error = checkRead(file, row, 0, file.bytes)
      if (error) {
        // A changing checkout should lose only the affected file, never
        // silently retain its old evidence or suppress the whole group.
        const { store, count } = engine
        store.transaction(() => {
          store.sql('UPDATE entries SET state=?,lines=NULL WHERE id=?').run(error, file.id)
          for (const table of ['refs', 'defs', 'anchors'])
            store.sql('DELETE FROM ' + table + ' WHERE file=?').run(file.id)
          store.sql('DELETE FROM edges WHERE src=? OR dst=?').run(file.id, file.id)
        })
        count.indexed--
        count.errors++
        continue
      }
      inputs.push({ path: file.path, text: row.data.toString('utf8') })
    }
  }
  return inputs
}
function save(engine, id, files, own, result) {
  const { store, epoch } = engine
  const ids = new Map(files.map((f) => [f.path, f.id]))
  store.transaction(() => {
    store.sql('INSERT INTO units VALUES(?,?,?)').run(id, epoch, Number(!!result.limited))
    const member = store.sql('INSERT OR REPLACE INTO members VALUES(?,?,?,?,?,?)')
    const svc = store.sql('INSERT OR REPLACE INTO services VALUES(?,?,?,?,?)')
    for (const [key, name, role, port] of result.services) svc.run(id, key, name, role, port ?? null)
    for (const [file, key, name, role, port] of result.memberships) {
      if (own.has(file)) member.run(id, ids.get(file), key, name, role, port ?? null)
    }
    const put = store.sql('INSERT INTO edges VALUES(?,?,?,?,?,?,?,?,?)')
    const exists = store.sql(
      "SELECT 1 FROM edges WHERE src=? AND dst=? AND kind='imports' AND line=? AND unit IS NULL",
    )
    for (const [from, to, kind, line, label, a, b, proof] of result.edges) {
      const src = ids.get(from),
        dst = ids.get(to)
      if (!src || !dst || !own.has(from) || (kind === 'imports' && exists.get(src, dst, line))) continue
      put.run(src, dst, kind, line, label, a, b, id, ids.get(proof) ?? src)
    }
    const journey = store.sql(
      'INSERT INTO journeys(unit,origin,status,name,site,line,payload) VALUES(?,?,?,?,?,?,?)',
    )
    for (const row of result.journeys) {
      const j = row.journey
      if (!own.has(j.site.file)) continue
      journey.run(id, j.origin, row.status, j.name, j.site.file, j.site.line, JSON.stringify(row))
    }
  })
}
async function analyzeWindow(engine, parser, { files, own }, depth = 0) {
  const { store, epoch } = engine
  const hash = createHash('sha256').update('graph.1:' + Number(engine.discover))
  for (const f of files) hash.update(JSON.stringify([f.path, f.version, f.id, own.has(f.path)]))
  const id = hash.digest('hex')
  if (store.sql('UPDATE units SET seen=? WHERE id=?').run(epoch, id).changes) {
    engine.count.reusedWindows++
    return
  }
  const inputs = await readInputs(engine, files)
  if (!inputs.length) {
    engine.count.failedWindows++
    return
  }
  const incomplete = inputs.length !== files.length
  const result = await parser.run('graph', inputs, engine.title, engine.discover)
  await engine.yieldJob()
  if (!result) {
    if (files.length > 1 && depth < 4) {
      engine.count.partitioned = true
      const mid = Math.floor(files.length / 2)
      for (const subset of [files.slice(0, mid), files.slice(mid)]) {
        const members = new Set(subset.filter((f) => own.has(f.path)).map((f) => f.path))
        if (members.size) await analyzeWindow(engine, parser, { files: subset, own: members }, depth + 1)
      }
    } else engine.count.failedWindows++
    return
  }
  // Never reuse a partially read group on a subsequent scan.
  if (incomplete) result.limited = true
  save(engine, incomplete ? 'incomplete:' + epoch + ':' + id : id, files, own, result)
  engine.count.windows++
}
function rollup(store) {
  const index = store.sql('SELECT id FROM entries WHERE path=?')
  const insert = store.sql(`INSERT INTO projection VALUES(?,?,?,?,?)
   ON CONFLICT(parent,src,dst,kind) DO UPDATE SET weight=weight+excluded.weight`)
  const cache = new Map()
  const get = (path) => {
    if (!path) return 0
    if (cache.has(path)) return cache.get(path)
    const id = index.get(path)?.id
    if (cache.size > 8192) cache.clear()
    cache.set(path, id)
    return id
  }
  return ({ a, b, kind, n }) => {
    const left = a.split('/'),
      right = b.split('/')
    let i = 0
    while (i < left.length && left[i] === right[i]) i++
    const parent = get(left.slice(0, i).join('/'))
    const src = get(left.slice(0, i + 1).join('/')),
      dst = get(right.slice(0, i + 1).join('/'))
    if (src && dst && parent !== undefined) insert.run(parent, src, dst, kind, n)
  }
}
async function aggregate(engine) {
  const { store } = engine
  store.db.exec('DELETE FROM projection')
  const add = rollup(store)
  const select =
    store.sql(`SELECT e.rowid AS n,a.path AS a,b.path AS b,e.kind FROM edges e JOIN entries a ON a.id=e.src
  JOIN entries b ON b.id=e.dst WHERE e.src<>e.dst AND e.rowid>? ORDER BY e.rowid LIMIT 800`)
  let cursor = 0
  while (true) {
    const rows = select.all(cursor)
    if (!rows.length) break
    store.transaction(() => {
      for (const r of rows) {
        cursor = r.n
        add({ ...r, n: 1 })
      }
    })
    engine.step.done += rows.length
    await engine.yieldJob()
  }
}
export function totals(engine) {
  const { store, count } = engine
  count.relationships = store.sql('SELECT count(*) AS n FROM edges').get().n
  count.services = store.sql('SELECT count(DISTINCT service) AS n FROM services').get().n
  count.symbols = store.sql('SELECT count(*) AS n FROM defs').get().n
  count.references = store.sql('SELECT count(*) AS n FROM refs').get().n
  count.limitedWindows = store
    .sql('SELECT count(*) AS n FROM units WHERE limited=1 AND seen=?')
    .get(engine.epoch).n
  const numbers = store
    .sql(
      `SELECT count(*) AS journeys,coalesce(sum(origin='browser'),0) AS browser,
 coalesce(sum(origin='browser' AND status='database'),0) AS verified FROM journeys JOIN units ON unit=units.id WHERE units.seen=?`,
    )
    .get(engine.epoch)
  Object.assign(count, numbers)
}
export async function graph(engine) {
  const { store, epoch, options } = engine
  engine.phase = 'linking'
  await imports(engine)
  await engine.yieldJob()
  engine.phase = engine.discover ? 'journeys' : 'analysis'
  engine.step = undefined
  const parser = new Parser(Math.floor(options.memory * 0.63))
  engine.workers.add(parser)
  try {
    for await (const window of windows(engine)) {
      await analyzeWindow(engine, parser, window)
      engine.step.done += window.own.size
      if (performance.now() - (engine.lastTotals ?? 0) > 800) {
        totals(engine)
        engine.lastTotals = performance.now()
      }
      await engine.yieldJob()
    }
  } finally {
    await parser.close()
    engine.workers.delete(parser)
  }
  const stale = store.sql('DELETE FROM units WHERE seen<>?').run(epoch).changes
  engine.phase = 'mapping'
  engine.step = { done: 0, total: 0, unit: 'connections' }
  if (stale || engine.count.windows || engine.dirty) {
    engine.step.total = store.sql('SELECT count(*) AS n FROM edges WHERE src<>dst').get().n
    await engine.yieldJob()
    await aggregate(engine)
  }
  totals(engine)
}
