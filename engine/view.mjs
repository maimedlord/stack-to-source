// All browser queries are bounded, including the list of proof files for
// a journey. The inventory remains available while the analyzer is busy.
const brief = 'id,path,parent,name,kind,tag,included,bytes,version,state,lang,lines,total'
const maxItems = 120
const limit = 48
const offsetOf = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : 0)
function page(rows, offset, n = limit) {
  return { rows: rows.slice(0, n), offset, more: rows.length > n }
}
function entry(store, id) {
  if (!Number.isSafeInteger(id) || id < 1) throw Error('Invalid file identifier.')
  const file = store.sql('SELECT ' + brief + ' FROM entries WHERE id=?').get(id)
  if (!file) throw Error('This entry is no longer available. Return to the repository root.')
  return file
}
function trail(store, folder) {
  const parts = []
  while (folder) {
    const dir = entry(store, folder)
    if (dir.kind !== 'dir') throw Error('Choose a folder.')
    parts.push({ id: dir.id, name: dir.name, path: dir.path })
    folder = dir.parent
  }
  return parts.reverse()
}
export function catalog(engine, { folder = 0, offset = 0, query = '', filter = 'all' }) {
  const { store } = engine
  offset = offsetOf(offset)
  const term = String(query).trim().slice(0, 180)
  const needle = '%' + term.replace(/[\\%_]/g, '\\$&') + '%'
  const crumbs = trail(store, folder)
  const fields = brief
    .split(',')
    .map((f) => 'e.' + f)
    .join(',')
  const args = [limit + 1, offset]
  let rows
  if (filter === 'symbols' || filter === 'references') {
    const table = filter === 'symbols' ? 'defs' : 'refs'
    rows = store
      .sql(
        `SELECT ${fields},r.name AS match,r.kind AS type,r.line AS line FROM ${table} r JOIN entries e ON e.id=r.file
     WHERE r.name LIKE ? ESCAPE '\\' AND r.kind<>'technology' ORDER BY r.rowid LIMIT ? OFFSET ?`,
      )
      .all(needle, ...args)
  } else if (term || filter !== 'all') {
    const condition = {
      all: '1',
      excluded: 'included=0',
      issues: "state IN ('unavailable','changed','limited','failed','oversized')",
      large: "state IN ('streamed','oversized')",
      protected: "tag='protected'",
      binary: "state='binary'",
    }
    if (!Object.hasOwn(condition, filter)) throw Error('Unknown file filter.')
    rows = store
      .sql(
        'SELECT ' +
          brief +
          ' FROM entries WHERE ' +
          condition[filter] +
          " AND path LIKE ? ESCAPE '\\' ORDER BY path LIMIT ? OFFSET ?",
      )
      .all(needle, ...args)
  } else
    rows = store
      .sql('SELECT ' + brief + ' FROM entries WHERE parent=? ORDER BY kind,name LIMIT ? OFFSET ?')
      .all(folder, ...args)
  return { ...page(rows, offset), crumbs }
}
export function journeyList(engine, { query = '', filter = 'all', offset = 0 }) {
  offset = offsetOf(offset)
  const conditions = {
    all: '1',
    browser: "origin='browser'",
    verified: "origin='browser' AND status='database'",
    partial: "status='partial'",
    conditional: "status='conditional'",
    response: "status='response'",
  }
  if (!Object.hasOwn(conditions, filter)) throw Error('Invalid journey selection.')
  const text = String(query).trim().slice(0, 180)
  const rows = engine.store
    .sql(
      `SELECT j.id,name,site,line,status,origin FROM journeys j JOIN units u ON j.unit=u.id WHERE u.seen=?
   AND ${conditions[filter]} AND (instr(lower(name),lower(?))>0 OR instr(lower(site),lower(?))>0) ORDER BY j.id LIMIT ? OFFSET ?`,
    )
    .all(engine.epoch, text, text, limit + 1, offset)
  return page(rows, offset)
}
export function architecture(engine, { offset = 0 }) {
  offset = offsetOf(offset)
  const { store } = engine
  const rows = store
    .sql(
      `SELECT service AS id,min(name) AS name,min(role) AS role,max(port) AS port,
  (SELECT count(*) FROM members m WHERE m.service=s.service) AS total FROM services s GROUP BY s.service ORDER BY name LIMIT ? OFFSET ?`,
    )
    .all(limit + 1, offset)
  const technologies = store
    .sql(
      "SELECT name,count(DISTINCT file) AS n FROM refs WHERE kind='technology' GROUP BY name ORDER BY n DESC LIMIT 40",
    )
    .all()
  return { ...page(rows, offset), technologies }
}

export function connections(engine, { from, to, kind, offset = 0 }) {
  const { store } = engine
  const a = entry(store, from),
    b = entry(store, to)
  const start = offsetOf(offset)
  // Use path ranges rather than LIKE so folder names containing wildcard
  // characters cannot introduce unrelated files into the evidence list.
  const fields = brief
    .split(',')
    .map((f) => 'p.' + f)
    .join(',')
  const rows = store
    .sql(
      `SELECT ${fields},e.line,e.name AS match,src.path AS source,dst.path AS destination
   FROM edges e JOIN entries src ON src.id=e.src JOIN entries dst ON dst.id=e.dst JOIN entries p ON p.id=e.proof
   WHERE e.src IN (SELECT id FROM entries WHERE path=? OR path>=? AND path<?)
   AND (dst.path=? OR dst.path>=? AND dst.path<?) AND e.kind=? ORDER BY src.path,e.line,e.rowid LIMIT ? OFFSET ?`,
    )
    .all(a.path, a.path + '/', a.path + '0', b.path, b.path + '/', b.path + '0', kind, limit + 1, start)
  return page(rows, start)
}

export function view(engine, request) {
  const { store } = engine
  const { journey, file, service, anchors, folder = 0, all = false } = request
  const offset = offsetOf(request.offset)
  const crumbs = trail(store, folder)
  let rows,
    proof,
    edges,
    clipped = false
  const selected = new Map()
  const paths = store.sql('SELECT ' + brief + ' FROM entries WHERE path=?')
  if (anchors) {
    if (
      !Array.isArray(anchors) ||
      !anchors.length ||
      anchors.length > 16 ||
      !anchors.every((x) => Number.isSafeInteger(x) && x > 0)
    )
      throw Error('Invalid map selection.')
    rows = [...new Set(anchors)].map((id) => entry(store, id))
    if (rows.some((r) => r.kind !== 'file' || !r.included || r.tag === 'protected'))
      throw Error('An evidence file is outside the current analysis scope.')
  } else if (journey) {
    const payload = store
      .sql('SELECT payload FROM journeys j JOIN units u ON u.id=j.unit WHERE j.id=? AND u.seen=?')
      .get(journey, engine.epoch)
    if (!payload) throw Error('This journey changed. Choose it again from the index.')
    const data = JSON.parse(payload.payload)
    proof = data.journey
    if (data.files.length > 512) throw Error('This journey exceeds the 512-file map window.')
    rows = data.files.map((path) => paths.get(path)).filter(Boolean)
    if (rows.length !== data.files.length) throw Error('This journey needs an index refresh.')
  } else if (file) {
    rows = [entry(store, file)]
    const adjacent = store
      .sql(
        'SELECT dst AS id FROM edges WHERE src=? UNION SELECT src AS id FROM edges WHERE dst=? LIMIT 81',
      )
      .all(file, file)
    if (adjacent.length > 80) clipped = true
    for (const r of adjacent.slice(0, 80)) if (r.id !== file) rows.push(entry(store, r.id))
  } else if (service) {
    rows = store
      .sql(
        'SELECT ' +
          brief +
          ' FROM entries WHERE id IN (SELECT file FROM members WHERE service=?) ORDER BY path LIMIT ? OFFSET ?',
      )
      .all(service, maxItems + 1, offset)
  } else {
    const only = all ? '' : ' AND included=1'
    rows = store
      .sql(
        'SELECT ' +
          brief +
          ' FROM entries WHERE parent=?' +
          only +
          ' ORDER BY kind,name LIMIT ? OFFSET ?',
      )
      .all(folder, maxItems + 1, offset)
  }
  const more = !journey && !file && rows.length > maxItems
  if (more) rows.length = maxItems
  const previews = []
  const parents = [folder]
  if (!journey && !file && !service && !anchors) {
    const selectedChildren = store.sql(
      'SELECT ' +
        brief +
        ' FROM entries WHERE parent=?' +
        (all ? '' : ' AND included=1') +
        ' ORDER BY kind,name LIMIT 17',
    )
    // Only unfold complete small groups. A partial set could look like a
    // complete folder. Wide folders have their own paged drill-down instead.
    for (const batch of [rows, previews]) {
      const level = batch.slice()
      for (const f of level) {
        if (f.kind !== 'dir' || previews.length >= 160) continue
        const children = selectedChildren.all(f.id)
        if (children.length <= 16 && previews.length + children.length <= 160) {
          parents.push(f.id)
          previews.push(...children)
        }
      }
    }
  }
  const symbols = []
  let remaining = 3600
  const lookup = store.sql('SELECT name,role,port,service FROM members WHERE file=? LIMIT 1')
  const defs = store.sql('SELECT kind,name,line,stop FROM defs WHERE file=? ORDER BY line LIMIT ?')
  for (const row of [...rows, ...previews]) {
    selected.set(row.id, row)
    if (row.kind === 'dir') {
      const member = store
        .sql(
          "SELECT name,role,port,service FROM members WHERE file IN (SELECT id FROM entries WHERE path>=? AND path<? AND kind='file' ORDER BY path LIMIT 48) AND (name=? OR service=?) LIMIT 1",
        )
        .get(row.path + '/', row.path + '0', row.name, 'svc:' + row.path)
      if (member) row.member = member
      continue
    }
    row.member = lookup.get(row.id)
    const take = Math.min(file === row.id ? 1600 : journey ? 400 : 160, remaining)
    const found = defs.all(row.id, take + 1)
    if (found.length > take) {
      clipped = true
      found.pop()
    }
    for (const d of found) symbols.push({ ...d, file: row.id })
    remaining -= found.length
  }
  const ids = JSON.stringify([...selected.keys()])
  if (journey || file || service || anchors) {
    edges = store
      .sql(
        `SELECT src,dst,kind,line,name,srcLine,dstLine,proof,1 AS weight FROM edges
     WHERE src IN (SELECT value FROM json_each(?)) AND dst IN (SELECT value FROM json_each(?)) LIMIT 3001`,
      )
      .all(ids, ids)
  } else {
    edges = store
      .sql(
        `SELECT src,dst,kind,weight FROM projection WHERE parent IN (SELECT value FROM json_each(?)) AND src IN (SELECT value FROM json_each(?))
      AND dst IN (SELECT value FROM json_each(?)) ORDER BY weight DESC LIMIT 3001`,
      )
      .all(JSON.stringify(parents), ids, ids)
  }
  if (edges.length > 3000) {
    clipped = true
    edges.pop()
  }
  return {
    rows,
    previews,
    crumbs,
    symbols,
    edges,
    journey: proof,
    more,
    offset,
    clipped,
    pageSize: maxItems,
  }
}
