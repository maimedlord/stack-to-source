import { parentPort } from 'node:worker_threads'
import { analyzeFile } from '../src/analysis/parse'
import { buildModel } from '../src/analysis/build'
import { ancestors, fileID, journeyStatus, type Input, type Journey } from '../src/model'

type Ref = [string, string, number]
type Definition = [string, string, number, number]
const describe = (v: string) => v.replace(/[\0\r\n]/g, ' ').slice(0, 256)
function facts({ path, text }: Input) {
  try {
    const f = analyzeFile(path, text)
    const refs: Ref[] = []
    const defs: Definition[] = []
    let truncated = false
    function ref(kind: string, name: string, line: number) {
      if (!name) return
      if (refs.length >= 12000) {
        truncated = true
        return
      }
      refs.push([kind, describe(name), line])
    }
    for (const d of f.defs) {
      if (defs.length >= 6000) {
        truncated = true
        break
      }
      defs.push([d.type, describe(d.qualified || d.name), d.start, d.end])
    }
    for (const i of f.imports) {
      ref('import', i.spec.split(/[?#]/)[0], i.line)
      if (i.reexport) for (const b of i.bindings) ref('export', b.local, i.line)
    }
    for (const c of f.calls) ref(c.render ? 'render' : 'call', c.name, c.line)
    for (const r of f.routes) ref('route', r.method + ' ' + r.url.split(/[?#]/)[0], r.line)
    for (const r of f.requests) ref('request', r.method + ' ' + r.url.split(/[?#]/)[0], r.line)
    for (const q of f.sql) ref('table', q.name, q.line)
    // Only declarations are indexed here. In particular, never store the
    // right side of an assignment or the contents of an environment file.
    let line = 0
    for (const row of text.split('\n')) {
      line++
      const name = row.match(
        /^\s*(?:export\s+(?:default\s+)?(?:(?:async|declare|abstract)\s+)*(?:function|class|const|let|var|interface|type|enum)\s+|(?:module\.)?exports\.)([\w$]+)/,
      )?.[1]
      if (name) ref('export', name, line)
      if (/^\s*export\s*\{/.test(row))
        for (const entry of row.split('{', 2)[1].split('}', 1)[0].split(',')) {
          const key = entry
            .trim()
            .split(/\s+as\s+/)
            .at(-1)
          if (key && /^[\w$]+$/.test(key)) ref('export', key, line)
        }
    }
    if (/\.pyi?$/.test(path))
      for (const d of f.defs)
        if (!d.name.startsWith('_') && d.type !== 'method') ref('export', d.name, d.start)
    const frameworks: string[] = []
    for (const [label, re] of known) if (re.test(text)) frameworks.push(label)
    return {
      defs,
      refs,
      truncated,
      frameworks,
      client: !!f.requests.length,
      backend: !!(
        f.routes.length ||
        f.sql.length ||
        f.mounts.length ||
        f.defs.some((d) => d.type === 'table')
      ),
    }
  } catch {
    return null
  }
}
const known: [string, RegExp][] = [
  ['Next.js', /(?:from\s+['"]next(?:\/|['"])|["']next["']\s*:)/],
  ['React', /(?:from\s+['"]react['"]|["']react["']\s*:)/],
  ['Vue', /from\s+['"]vue['"]/],
  ['FastAPI', /\b(?:from|import)\s+fastapi\b/],
  ['Django', /\b(?:from|import)\s+django\b/],
  ['Flask', /\b(?:from|import)\s+flask\b/],
  ['Express', /(?:from\s+|require\()['"]express['"]/],
  ['SQLAlchemy', /\b(?:from|import)\s+sqlalchemy\b/],
  ['PostgreSQL', /\b(?:postgres(?:ql)?|psycopg\w*|asyncpg)\b/i],
  ['MySQL', /\b(?:mysql|pymysql|mysql2)\b/i],
  ['MongoDB', /\b(?:pymongo|mongodb|mongoose)\b/i],
  ['SQLite', /\bsqlite3?\b/i],
  ['RabbitMQ', /\b(?:rabbitmq|amqplib|aio_pika|pika)\b/i],
  ['Redis', /\b(?:redis|ioredis)\b/i],
]

function summarize(j: Journey) {
  const files = new Set([j.site.file])
  // The hierarchy of a viewport may be different from the analysis tree.
  // Preserve original paths and proof lines even across service boundaries.
  for (const b of j.branches) {
    for (const h of b.hops) {
      h.node = fileID(h.proof[0].file)
      for (const p of h.proof) files.add(p.file)
    }
    for (const p of b.review || []) files.add(p.file)
  }
  return { journey: j, status: journeyStatus(j), files: [...files] }
}
function graph(title: string, inputs: Input[], journeys: boolean) {
  const model = buildModel({ title, inputs, skipJourneys: !journeys, journeyLimit: 1500 })
  const memberships: [string, string, string, string, string?][] = []
  const services = new Map<string, [string, string, string, string?]>()
  for (const item of model.items.values()) {
    if (item.kind === 'service') services.set(item.id, [item.id, item.name, item.role, item.port])
    if (item.kind !== 'file' || !item.file || item.id !== fileID(item.file)) continue
    const service = ancestors(model, item.id).find((i) => i.kind === 'service')
    if (service) memberships.push([item.file, service.id, service.name, service.role, service.port])
  }
  const edges: [string, string, string, number, string, number, number, string][] = []
  let limited = model.warnings.length > 0
  for (const link of model.links) {
    const from = model.items.get(link.from)
    const to = model.items.get(link.to)
    if (!from?.file || !to?.file || from.id === to.id) continue
    if (edges.length >= 60000) {
      limited = true
      break
    }
    edges.push([
      from.file,
      to.file,
      link.kind,
      link.evidence?.line || 1,
      describe(link.label),
      from.span?.start || 0,
      to.span?.start || 0,
      link.evidence?.file || from.file,
    ])
  }
  const results = []
  let bytes = 0
  for (const j of model.journeys) {
    const row = summarize(j)
    bytes += JSON.stringify(row).length
    if (bytes > 12 * 1024 * 1024) {
      limited = true
      break
    }
    results.push(row)
  }
  return { memberships, services: [...services.values()], edges, journeys: results, limited }
}

parentPort!.on(
  'message',
  ({
    title,
    inputs,
    task,
    journeys,
  }: {
    title: string
    inputs: Input[]
    task: string
    journeys: boolean
  }) => {
    try {
      parentPort!.postMessage({
        value: task === 'graph' ? graph(title, inputs, journeys) : inputs.map(facts),
      })
    } catch {
      parentPort!.postMessage({ error: true })
    }
  },
)
