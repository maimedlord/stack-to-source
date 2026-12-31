import {
  basename,
  fileID,
  type Hop,
  type Item,
  type Model,
  type Proof,
  type Journey,
  type JourneyBranch,
  type Link,
} from '../model'
import { type Client, type Endpoint, type HttpIndex, requestTarget } from './http'
import type { QueryRef } from './sql'
import { type ProxyIndex } from './nginx'
import { Deployments } from './deployment'
import { Connections, type Bindings } from './connections'

export type Query = { owner: Item; file: string; query: QueryRef; target?: Item; candidates: Item[] }
export type EventBinding = {
  owner: Item
  target: Item
  event: string
  file: string
  line: number
  label?: string
  importLine?: number
}
type OnMatch = (client: Client, endpoint: Endpoint, label: string, refs: Proof[]) => void
const proof = (file: string, line: number, label: string): Proof => ({ file, line, label })
const at = (l: Link, label: string): Proof => ({ ...l.evidence!, label })
function group<T>(items: T[], key: (item: T) => string) {
  const result = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    if (!result.has(id)) result.set(id, [])
    result.get(id)!.push(item)
  }
  return result
}
function step(
  kind: Hop['kind'],
  node: string,
  title: string,
  detail: string,
  first: Proof,
  more: Proof[] = [],
): Hop {
  const used = new Set([first.file + '\0' + first.line])
  const refs: Hop['proof'] = [first]
  for (const ref of more) {
    const k = ref.file + '\0' + ref.line
    if (!used.has(k)) {
      used.add(k)
      refs.push(ref)
    }
  }
  return { kind, node, title, detail, proof: refs }
}
function called(model: Model, link: Link) {
  const fn = model.items.get(link.to)!
  const caller = model.items.get(link.from)!
  const call = at(link, 'Call in ' + caller.name)
  const def = fn.file && fn.span ? proof(fn.file, fn.span.start, 'Function definition') : undefined
  return step(
    'call',
    def ? fn.id : caller.id,
    fn.name,
    caller.name + ' calls ' + fn.name + '.',
    def || call,
    [call, ...(link.supporting || [])],
  )
}
function browserSteps(
  client: Client,
  model: Model,
  events: Map<string, EventBinding[]>,
  parents: Map<string, Link[]>,
) {
  const { from, req, path } = client
  const steps: Hop[] = []
  // Only attribute a trigger if a unique, statically bound handler reaches
  // the request. A generic client function can be shared by many controls.
  if (req.inline) {
    const event = req.inline
    steps.push(
      step(
        'event',
        from.id,
        event.label || event.event,
        'The ' + event.event + ' callback contains this request.',
        proof(path, event.line, 'Event binding'),
      ),
    )
  } else if (req.browser) {
    const seen = new Set<string>()
    let target = from.id
    const pathToRequest: Link[] = []
    for (let n = 0; n < 8 && !seen.has(target); n++) {
      seen.add(target)
      const triggers = events.get(target) || []
      if (triggers.length === 1) {
        const event = triggers[0]
        const def = event.target.span
        steps.push(
          step(
            'event',
            event.owner.id,
            event.label || event.event,
            'The ' + event.event + ' event invokes ' + event.target.name + '.',
            proof(event.file, event.line, 'Event binding'),
            [
              ...(def ? [proof(event.target.file!, def.start, 'Event handler')] : []),
              ...(event.importLine ? [proof(event.file, event.importLine, 'Handler import')] : []),
            ],
          ),
        )
        for (const call of pathToRequest) steps.push(called(model, call))
        break
      }
      const calls = parents.get(target) || []
      if (triggers.length || calls.length !== 1) break
      pathToRequest.unshift(calls[0])
      target = calls[0].from
    }
  }
  const more: Proof[] = []
  if (req.methodLine) more.push(proof(path, req.methodLine, 'HTTP method'))
  if (from.span) more.push(proof(path, from.span.start, 'Request function'))
  steps.push(
    step(
      'request',
      from.id,
      from.name,
      req.dynamic
        ? 'The URL or method depends on runtime values.'
        : from.name + ' sends ' + req.method + ' ' + req.url + '.',
      proof(path, req.line, 'Request site'),
      more,
    ),
  )
  return steps
}
function serverSteps(endpoint: Endpoint) {
  const steps: Hop[] = []
  const { owner, refs, route, file, url } = endpoint
  for (const ref of refs) {
    if (ref.label !== 'Router mount') continue
    const next = refs[refs.indexOf(ref) + 1]
    const related = next?.label === 'Router import' ? [next] : []
    steps.push(
      step(
        'mount',
        fileID(ref.file),
        basename(ref.file),
        'Registers the router for ' + url + '.',
        ref,
        related,
      ),
    )
  }
  const rest = refs.filter((r) => r.label !== 'Router mount' && r.label !== 'Router import')
  if (owner.span)
    rest.push(proof(owner.file!, route.handlerLine || owner.span.start, 'Handler definition'))
  steps.push(
    step(
      'handler',
      owner.id,
      owner.name,
      route.method + ' ' + url + ' resolves to this handler.',
      proof(file, route.line, 'Route registration'),
      rest,
    ),
  )
  return steps
}
function databaseBranch(ref: Query, hops: Hop[], gaps: string[], context: Proof[]): JourneyBranch {
  const { target, owner, query, file } = ref
  const verb = query.operation
  const action =
    verb === 'INSERT' || verb === 'REPLACE'
      ? verb + ' INTO'
      : verb === 'DELETE'
        ? 'DELETE FROM'
        : verb === 'SELECT'
          ? 'SELECT … FROM'
          : verb
  const label = action + ' ' + query.name
  const refs = [proof(file, query.executeLine, 'Database call')]
  if (query.statementLine !== query.line) refs.push(proof(file, query.statementLine, 'Statement start'))
  refs.push(...context)
  const steps = hops.concat(
    step(
      'sql',
      owner.id,
      label,
      owner.name +
        ' passes the ' +
        (verb === 'JOIN' ? 'query joining ' + query.name : verb + ' statement for ' + query.name) +
        ' to ' +
        query.executor +
        '.',
      proof(file, query.line, 'SQL statement'),
      refs,
    ),
  )
  if (target) {
    steps.push(
      step(
        'table',
        target.id,
        target.name,
        'The SQL name matches this ' + target.symbolType + ' definition.',
        proof(target.file!, target.span!.start, 'Schema definition'),
        [proof(file, query.line, 'Table reference')],
      ),
    )
  } else {
    gaps = gaps.concat(
      ref.candidates.length > 1
        ? 'Several schema definitions match ' + query.name + '. No table was chosen.'
        : 'No schema definition for ' +
            query.name +
            '. Include the SQL schema to locate its declaration.',
    )
  }
  const review =
    ref.candidates.length > 1
      ? ref.candidates.slice(0, 8).map((c) => proof(c.file!, c.span!.start, 'Candidate schema'))
      : undefined
  return { name: label, hops: steps, gaps, review }
}
function configRefs(model: Model, link: Link): Proof[] {
  const to = model.items.get(link.to)!
  if (!to.file) return []
  const line = model.files
    .get(to.file)
    ?.split('\n')
    .findIndex((s) => /^\s*port(?:\s+|\s*=\s*)\d+/.test(s))
  return line !== undefined && line >= 0 ? [proof(to.file, line + 1, 'Configured port')] : []
}
const journeyLimit = 250
const branchLimit = 48
export function inferJourneys(
  model: Model,
  index: HttpIndex,
  proxies: ProxyIndex,
  queries: Query[],
  bindings: EventBinding[],
  addresses: { owner: string; file: string; line: number }[],
  onMatch: OnMatch,
) {
  const lookup = index.index()
  const deployments = new Deployments(model)
  const calls = model.links.filter((l) => l.kind === 'calls' && l.evidence)
  const parents = group(calls, (l) => l.to)
  const children = group(calls, (l) => l.from)
  const events = group(bindings, (e) => e.target.id)
  const statements = group(queries, (q) => q.owner.id)
  const stores = group(
    model.links.filter(
      (l) =>
        l.evidence &&
        ((l.kind === 'configured' && ['PostgreSQL', 'Redis', 'MYSQL', 'MONGODB'].includes(l.label)) ||
          (l.kind === 'uses' && l.label !== 'SQL')),
    ),
    (l) => l.from,
  )
  const connections = new Connections(model)
  for (const { owner, file, line } of addresses) {
    const configured = stores
      .get(owner)
      ?.find(
        (l) =>
          l.evidence?.file === file &&
          l.evidence.line === line &&
          ['PostgreSQL', 'MYSQL'].includes(l.label),
      )
    connections.record(owner, { file, line }, configured ? configRefs(model, configured) : [])
  }
  const journeys: Journey[] = []
  let truncated = false
  for (const [clientIndex, client] of index.clients.entries()) {
    const { req, path } = client
    const target = requestTarget(req.url)
    if (!target) continue
    const { method } = req
    const name = method + ' ' + target.path
    const capped = journeys.length >= journeyLimit
    const proxy = proxies.match(target.path, target.port)
    const {
      hops: deployment,
      gaps,
      review,
      endpoint,
    } = req.dynamic
      ? {
          hops: [],
          gaps: ['The client method or path is dynamic. No handler was assumed.'],
          review: undefined,
          endpoint: undefined,
        }
      : deployments.resolve(model, proxy, lookup(method, proxy.url), target.port)
    if (capped) {
      if (!truncated) {
        model.warnings.push(
          'Showing the first ' +
            journeyLimit +
            ' local requests. Open a smaller folder to inspect more.',
        )
        truncated = true
      }
      if (endpoint) onMatch(client, endpoint, name, [])
      continue
    }
    let hops = browserSteps(client, model, events, parents).concat(deployment)
    const journey: Journey = {
      id: 'request:' + path + ':' + req.line + ':' + clientIndex,
      name,
      method,
      url: target.path,
      matched: !!endpoint,
      branches: [],
    }
    journeys.push(journey)
    if (endpoint) {
      const server = serverSteps(endpoint)
      hops = hops.concat(server)
      onMatch(
        client,
        endpoint,
        name,
        hops
          .filter((h) => h.kind !== 'event')
          .flatMap((h) => h.proof)
          .filter((p) => !(p.file === path && p.line === req.line)),
      )
      journey.branches = destinations(endpoint.owner.id, hops, gaps)
    } else {
      journey.branches.push({ name: 'Unresolved route', hops, gaps, review })
    }
  }
  return journeys.sort((a, b) => Number(b.matched) - Number(a.matched))

  // Keep each call chain independent. Never imply that sibling functions
  // invoke each other, even if the source happens to mention them in order.
  function destinations(root: string, base: Hop[], notes: string[]) {
    const branches: JourneyBranch[] = []
    const resources: JourneyBranch[] = []
    const seen = new Set<string>()
    let visits = 0,
      cut = false
    let furthest = base
    function visit(node: string, prefix: Hop[], ancestors: string[], context: Bindings) {
      if (ancestors.includes(node)) return
      if (
        ancestors.length >= 14 ||
        ++visits > 650 ||
        branches.length + resources.length >= branchLimit
      ) {
        cut = true
        return
      }
      const next = ancestors.concat(node)
      if (prefix.length > furthest.length) furthest = prefix
      const links = children.get(node) || []
      const direct = stores.get(node) || []
      const local = connections.local(node, links, context)
      for (const ref of statements.get(node) || []) {
        if (branches.length + resources.length >= branchLimit) {
          cut = true
          break
        }
        branches.push(
          databaseBranch(
            ref,
            prefix,
            notes,
            connections.forQuery(local, ref.query.executor, ref.query.executeLine),
          ),
        )
      }
      for (const link of direct) {
        if (branches.length + resources.length >= branchLimit) {
          cut = true
          break
        }
        const dest = model.items.get(link.to)!
        const k = node + '\0' + link.to + '\0' + link.evidence!.line
        if (seen.has(k)) continue
        seen.add(k)
        const refs = configRefs(model, link)
        const store = step(
          'store',
          link.to,
          link.label,
          'This client is configured through ' + dest.name + '.',
          at(link, 'Client reference'),
          [...(link.supporting || []), ...refs],
        )
        resources.push({
          name: link.label,
          hops: prefix.concat(store),
          gaps: notes.concat('The evidence ends at the configured data store.'),
        })
      }
      for (const link of links) {
        if (cut && visits > 650) break
        if (branches.length + resources.length >= branchLimit) {
          cut = true
          break
        }
        visit(link.to, prefix.concat(called(model, link)), next, connections.forward(local, link))
      }
    }
    visit(root, base, [], new Map())
    // Keep an independent cache operation visible even when a SQL branch exists.
    branches.push(...resources.filter((r) => !branches.length || r.name.includes('.')))
    if (!branches.length)
      branches.push({
        name: 'Handler',
        hops: furthest,
        gaps: notes.concat('No supported database operation was resolved from this handler.'),
      })
    if (cut)
      for (const b of branches)
        b.gaps = b.gaps.concat('Traversal reached a safety limit. More paths may exist.')
    return branches
  }
}
