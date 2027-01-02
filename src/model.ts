import type { Entry } from './engine/types'
export type Kind = 'system' | 'service' | 'folder' | 'group' | 'file' | 'symbol'
export type Role =
  'web' | 'gateway' | 'api' | 'postgres' | 'redis' | 'queue' | 'worker' | 'config' | 'normal'
export type SymbolType =
  'function' | 'class' | 'method' | 'table' | 'route' | 'section' | 'view' | 'type'
export type Relation =
  'imports' | 'calls' | 'renders' | 'request' | 'proxy' | 'configured' | 'uses' | 'manual'
export type Input = { path: string; text: string; external?: boolean }
export type Span = { start: number; end: number }
export type Item = {
  id: string
  parent: string | null
  name: string
  kind: Kind
  children: string[]
  role: Role
  info: string
  file?: string
  lang?: string
  span?: Span
  symbolType?: SymbolType
  port?: string
  count: number
}
// Every step has a primary line and may carry corroborating lines in other files.
// A branch represents one possible destination, never a runtime event sequence.
export type Site = { file: string; line: number }
export type Proof = Site & { label: string }
export type HopKind =
  | 'event'
  | 'request'
  | 'proxy'
  | 'service'
  | 'mount'
  | 'handler'
  | 'call'
  | 'sql'
  | 'table'
  | 'store'
  | 'response'
export type Hop = {
  kind: HopKind
  node: string
  title: string
  detail: string
  proof: [Proof, ...Proof[]]
}
export type Origin = 'browser' | 'test' | 'job' | 'client'
export type Destination = 'database' | 'response' | 'partial'
export type JourneyStatus = Destination | 'conditional'
export type Deployment = 'configured' | 'unverified' | 'conflict'
export type JourneyBranch = {
  status: Destination
  when?: {
    method: string
    condition: string
    missingHandler?: boolean
    deployment: Deployment
    notes: string[]
  }
  name: string
  hops: Hop[]
  gaps: string[]
  review?: Proof[]
}
export type Journey = {
  origin: Origin
  application: string
  // One logical request can have several independent destinations.
  site: Site
  deployment: Deployment
  deploymentNotes: string[]
  id: string
  name: string
  method: string
  url: string
  matched: boolean
  dynamicRequest?: boolean
  branches: JourneyBranch[]
}
export type Link = {
  weight?: number
  from: string
  to: string
  kind: Relation
  label: string
  evidence?: Site
  supporting?: Proof[]
  condition?: string
  journeyStep?: number
  note?: string
}
export type Pathway = {
  id: string
  name: string
  steps: string[]
  icon?: string
  color?: string
  inferred?: boolean
}
export type ServiceNote = { id: string; name: string; role: Role; port?: string }
export type Model = {
  index?: Map<string, Entry>
  title: string
  root: string
  items: Map<string, Item>
  links: Link[]
  files: Map<string, string>
  paths: Pathway[]
  journeys: Journey[]
  sample: boolean
  warnings: string[]
  noteKey?: string
}
// Apply user labels to a copy. Source identifiers, files, and inferred
// relationships keep their original identities across edits.
export function namedServices(base: Model, notes: ServiceNote[]): Model {
  if (!notes.length) return base
  const items = new Map(base.items)
  const aliases = new Map(notes.map((note) => [note.id, note]))
  function visit(key: string, parentRole?: Role) {
    const original = items.get(key)!
    const edit = aliases.get(key)
    const promote = edit && ['folder', 'service'].includes(original.kind)
    let next = original
    let inherited = original.kind === 'service' ? undefined : parentRole
    if (promote) {
      const originalPath = original.kind === 'folder' ? original.info : original.name
      inherited = edit.role
      next = {
        ...original,
        kind: 'service',
        name: edit.name,
        port: edit.port,
        role: edit.role,
        info: 'Mapped · ' + originalPath,
      }
    } else if (inherited) next = { ...original, role: inherited }
    items.set(key, next)
    for (const child of next.children) visit(child, inherited)
  }
  visit(base.root)
  return { ...base, items }
}
export const rootID = '@system'
export const fileID = (path: string) => 'file:' + path
export const folderID = (path: string) => 'dir:' + path
export const serviceID = (key: string) => 'svc:' + key
export const symbolID = (path: string, name: string) => 'sym:' + path + '#' + name
export const basename = (path: string) => path.split('/').at(-1)!
export const dirname = (path: string) => path.split('/').slice(0, -1).join('/')
export function ancestors(model: Model, id: string): Item[] {
  const chain: Item[] = []
  let cur = model.items.get(id)
  while (cur) {
    chain.unshift(cur)
    cur = cur.parent ? model.items.get(cur.parent) : undefined
  }
  return chain
}
export function contains(model: Model, id: string, other: string): boolean {
  let cur: Item | undefined = model.items.get(other)
  while (cur) {
    if (cur.id === id) return true
    cur = cur.parent ? model.items.get(cur.parent) : undefined
  }
  return false
}
export function related(model: Model, id: string, links: Link[] = model.links) {
  return links.filter((link) => {
    const from = contains(model, id, link.from),
      to = contains(model, id, link.to)
    return from !== to || link.from === id || link.to === id
  })
}
export function reference(model: Model, item: Item) {
  if (item.file) return item.file + (item.span ? ':' + item.span.start : '')
  if (item.kind === 'group') return item.info
  return (
    ancestors(model, item.id)
      .slice(1)
      .filter((s) => s.kind !== 'group')
      .map((s) => s.name)
      .join('/') || model.title
  )
}
export function firstLine(text: string, offset: number) {
  return 1 + text.slice(0, offset).split('\n').length - 1
}

// Summary counts use requests, never individual JOINs or helper paths.
// A method alternative without a route is explained only when its sibling
// is traced. Missing evidence inside a real route always remains partial.
export function journeyStatus(j: Journey): JourneyStatus {
  if (j.branches.some((b) => b.when)) {
    const traced = j.branches.some((b) => b.status !== 'partial')
    return traced && j.branches.every((b) => b.when && (b.status !== 'partial' || b.when.missingHandler))
      ? 'conditional'
      : 'partial'
  }
  if (!j.branches.length || j.branches.some((b) => b.status === 'partial')) return 'partial'
  return j.branches.some((b) => b.status === 'database') ? 'database' : 'response'
}
export function journeyCounts(journeys: Journey[]) {
  const counts: Record<Destination, number> & { conditional?: number } = {
    database: 0,
    response: 0,
    partial: 0,
  }
  for (const j of journeys) {
    const status = journeyStatus(j)
    counts[status] = (counts[status] ?? 0) + 1
  }
  return counts
}
