import type { MountCall } from './wiring'
import { computedResponse } from './computed'
import { methodChecks } from './method'
import { contextActions } from './context'
import { responseProof, memoryProof, reviewResponse } from './response'
import { Rewrites } from './rewrites'
import { browserClients, originOf } from './browser'
import { testFile, type Applications, type Sources } from './source'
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

export type Query = {
  owner: Item
  file: string
  query: QueryRef
  target?: Item
  candidates: Item[]
  orm?: 'SQLAlchemy' | 'SQLModel' | 'Drizzle' | 'Spring Data JPA' | 'Flask-SQLAlchemy'
  gap?: string
  refs?: Proof[]
  schemaRefs?: Proof[]
}
export type EventBinding = {
  owner: Item
  target: Item
  event: string
  file: string
  line: number
  label?: string
  importLine?: number
  refs?: Proof[]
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
  const call = at(
    link,
    (link.label === 'injected' ? 'Returns injected value in ' : 'Call in ') + caller.name,
  )
  const def = fn.file && fn.span ? proof(fn.file, fn.span.start, 'Function definition') : undefined
  return step(
    'call',
    def ? fn.id : caller.id,
    fn.name,
    caller.name +
      (link.label === 'injected' ? ' returns the value injected by ' : ' calls ') +
      fn.name +
      (link.condition ? ' when ' + link.condition : '') +
      '.',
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
  const via = client.via || []
  if (client.trigger) {
    const { title, detail, node, refs } = client.trigger
    steps.push(step('event', node, title, detail, refs[0], refs.slice(1)))
  } else if (req.inline) {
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
    let target = via[0]?.from || from.id
    const pathToRequest: Link[] = []
    for (let n = 0; n < 8 && !seen.has(target); n++) {
      seen.add(target)
      const triggers = (events.get(target) || []).filter((e) => testFile(path) || !testFile(e.file))
      if (triggers.length) {
        const event = triggers[0]
        const def = event.target.span
        steps.push(
          step(
            'event',
            event.owner.id,
            triggers.length === 1
              ? event.label || event.event
              : event.target.name + ' · ' + triggers.length + ' bindings',
            triggers.length === 1
              ? 'The ' + event.event + ' event invokes ' + event.target.name + '.'
              : 'Each cited binding can invoke ' + event.target.name + '.',
            proof(event.file, event.line, 'Event binding'),
            [
              ...(event.refs || []),
              ...triggers.slice(1, 8).map((e) => proof(e.file, e.line, e.event + ' binding')),
              ...(def ? [proof(event.target.file!, def.start, 'Event handler')] : []),
              ...(event.importLine ? [proof(event.file, event.importLine, 'Handler import')] : []),
            ],
          ),
        )
        for (const call of pathToRequest) steps.push(called(model, call))
        break
      }
      const calls = (parents.get(target) || []).filter(
        (l) => testFile(path) || !testFile(l.evidence!.file),
      )
      if (calls.length !== 1) break
      pathToRequest.unshift(calls[0])
      target = calls[0].from
    }
  }
  for (const call of via) steps.push(called(model, call))
  const more: Proof[] = [...(client.support || [])]
  if (req.methodLine) more.push(proof(path, req.methodLine, 'HTTP method'))
  if (from.span) more.push(proof(path, from.span.start, 'Request function'))
  steps.push(
    step(
      'request',
      from.id,
      from.name,
      req.dynamic
        ? client.reason || 'The URL or method depends on runtime values.'
        : (client.condition ? 'When ' + client.condition + ', ' : '') +
            from.name +
            ' sends ' +
            req.method +
            ' ' +
            req.url +
            '.',
      proof(path, req.line, 'Request site'),
      more,
    ),
  )
  return steps
}
function serverSteps(endpoint: Endpoint, hasService: boolean) {
  const steps: Hop[] = []
  const { owner, refs, route, file, url } = endpoint
  const launch = refs.find((r) => r.label === 'Uvicorn entry point')
  const entry = refs.filter((r) => ['Application definition', 'Application factory'].includes(r.label))
  if (launch && !hasService)
    steps.push(
      step(
        'service',
        fileID(launch.file),
        'Uvicorn launcher',
        'This launcher names the application. Runtime deployment is unverified.',
        launch,
        entry,
      ),
    )
  const registration = new Set([
    'Registered callback',
    'Callback import',
    'Registration function',
    'Registry source',
    'Registry owner',
  ])
  for (const ref of refs) {
    if (ref.label !== 'Router mount') continue
    const next = refs[refs.indexOf(ref) + 1]
    const related = next?.label === 'Router import' ? [next] : []
    const following = refs.slice(refs.indexOf(ref) + 1)
    for (const other of following) {
      if (other.label === 'Router mount') break
      if (registration.has(other.label)) related.push(other)
    }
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
  const rest = refs.filter(
    (r) =>
      r.label !== 'Router mount' &&
      r.label !== 'Router import' &&
      !registration.has(r.label) &&
      (!launch || hasService || (r !== launch && !entry.includes(r))),
  )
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
  if (ref.gap) gaps = gaps.concat(ref.gap)
  const verb = query.operation
  const action =
    verb === 'INSERT' || verb === 'REPLACE'
      ? verb + ' INTO'
      : verb === 'DELETE'
        ? 'DELETE FROM'
        : verb === 'SELECT'
          ? 'SELECT … FROM'
          : verb
  const label =
    verb === 'RELATED'
      ? 'Related rows in ' + query.name
      : query.name
        ? action + ' ' + query.name
        : action
  // For a session write, the model can come from a much earlier read.
  // Lead with the mutation and keep the model's origin as evidence.
  const write = ref.orm && /\.(?:add|delete)$/.test(query.executor)
  const operationLine = write ? query.executeLine : query.line
  const refs = [
    write ? proof(file, query.line, 'Model reference') : proof(file, query.executeLine, 'Database call'),
  ]
  if (query.statementLine !== query.line) refs.push(proof(file, query.statementLine, 'Statement start'))
  refs.push(...context, ...(ref.refs || []))
  const steps = hops.concat(
    step(
      'sql',
      owner.id,
      label,
      !query.name
        ? query.executor + ' requests database metadata without reading a table.'
        : verb === 'RELATED'
          ? query.executor + ' requests related rows through the cited Drizzle relation.'
          : ref.orm
            ? owner.name +
              ' uses ' +
              query.executor +
              ' for a ' +
              ref.orm +
              ' operation on ' +
              query.name +
              '.'
            : owner.name +
              ' passes the ' +
              (verb === 'JOIN' ? 'query joining ' + query.name : verb + ' statement for ' + query.name) +
              ' to ' +
              query.executor +
              '.',
      proof(file, operationLine, ref.orm ? ref.orm + ' operation' : 'SQL statement'),
      refs,
    ),
  )
  if (target) {
    steps.push(
      step(
        'table',
        target.id,
        target.name,
        ref.orm
          ? 'The model maps to this table.'
          : 'The SQL name matches this ' + target.symbolType + ' definition.',
        proof(target.file!, target.span!.start, 'Schema definition'),
        [
          proof(file, query.line, ref.orm ? 'Model reference' : 'Table reference'),
          ...(ref.schemaRefs || []),
        ],
      ),
    )
  } else if (!query.name) {
    gaps = gaps.concat('This SQL statement has no table destination.')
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
    !target && ref.candidates.length > 1
      ? ref.candidates.slice(0, 8).map((c) => proof(c.file!, c.span!.start, 'Candidate schema'))
      : undefined
  return {
    status: target && !gaps.length ? 'database' : 'partial',
    name: label,
    hops: steps,
    gaps,
    review,
  }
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
const branchLimit = 96
export function inferJourneys(
  model: Model,
  index: HttpIndex,
  proxies: Map<string, ProxyIndex>,
  queries: Query[],
  bindings: EventBinding[],
  addresses: { owner: string; file: string; line: number }[],
  apps: Applications,
  sources: Sources,
  mounts: MountCall[],
  onMatch: OnMatch,
) {
  const guard = methodChecks(sources)
  const lookup = index.index()
  const rewrites = new Rewrites(sources)
  const deployments = new Deployments(model, apps.compose)
  const calls = model.links.filter((l) => l.kind === 'calls' && l.evidence)
  const parents = group(calls, (l) => l.to)
  const children = group(calls, (l) => l.from)
  const contexts = contextActions(sources)
  for (const f of sources.values())
    for (const t of f.facts.triggers) {
      if (f.local(t.handler, t.line) || f.bindings.has(t.handler)) continue
      const action = contexts(f, t.handler, t.line)
      if (action)
        bindings.push({
          owner: f.owner(t.line),
          target: action.value,
          event: t.event,
          file: f.path,
          line: t.line,
          label: t.label,
          refs: action.refs,
        })
    }
  const events = group(
    bindings.filter((e) => !testFile(e.file) || testFile(e.target.file!)),
    (e) => e.target.id,
  )
  const statements = group(queries, (q) => q.owner.id)
  const stores = group(
    model.links.filter(
      (l) =>
        l.evidence &&
        ((l.kind === 'configured' && ['PostgreSQL', 'Redis', 'MYSQL', 'MONGODB'].includes(l.label)) ||
          (l.kind === 'uses' && l.label !== 'SQL' && model.items.get(l.to)?.kind !== 'symbol')),
    ),
    (l) => l.from,
  )
  // Mark productive calls backwards. Traversing a large, unrelated algorithm
  // must not exhaust the budget before a database call in a sibling argument.
  const productive = new Set([...statements.keys(), ...stores.keys()])
  for (const id of productive) for (const parent of parents.get(id) || []) productive.add(parent.from)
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
  for (const [clientIndex, client] of browserClients(
    sources,
    apps,
    index.clients,
    model.warnings,
    new Set(events.keys()),
    contexts,
  ).entries()) {
    if (!client.methods) {
      const journey = traceRequest(client, clientIndex)
      if (journey) journeys.push(journey)
      continue
    }
    // Run the same route, deployment and SQL checks for each possible
    // method, then group the results back under the single browser action.
    const variants = client.methods
      .map(({ method, condition, proof }) =>
        traceRequest(
          {
            ...client,
            methods: undefined,
            condition,
            reason: undefined,
            unresolvedMethodOnly: false,
            req: { ...client.req, method, dynamic: false },
            support: [...proof, ...(client.support || [])],
          },
          clientIndex,
        ),
      )
      .filter((j): j is Journey => !!j)
    if (variants.length !== client.methods.length) continue
    const method = variants.map((v) => v.method).join('/')
    const first = variants[0]
    const branches = variants.flatMap((v) => v.branches)
    branches.sort((a, b) => Number(a.status === 'partial') - Number(b.status === 'partial'))
    journeys.push({
      ...first,
      method,
      name: method + ' ' + first.url,
      matched: variants.some((v) => v.matched),
      deployment: variants.some((v) => v.deployment === 'conflict')
        ? 'conflict'
        : variants.every((v) => v.deployment === 'configured')
          ? 'configured'
          : 'unverified',
      deploymentNotes: [...new Set(variants.flatMap((v) => v.deploymentNotes))],
      branches,
    })
  }
  return journeys.sort((a, b) => Number(b.matched) - Number(a.matched))

  function traceRequest(client: Client, clientIndex: number): Journey | undefined {
    const { req, path } = client
    const target = requestTarget(req.url)
    if (!target) return
    const { method } = req
    const name = method + ' ' + target.path
    const site = client.site || { file: path, line: req.line }
    let origin = originOf(client)
    const capped = journeys.length >= journeyLimit
    const nginx: import('./nginx').ProxyMatch = proxies
      .get(apps.project(site.file))
      ?.match(target.path, target.port) || { url: target.path, refs: [] }
    const rewrite =
      origin === 'browser' && !target.port ? rewrites.match(site.file, target.path) : undefined
    const proxy = nginx.blocked || nginx.refs.length ? nginx : rewrite || nginx
    const routes = (verb: string) => {
      const candidates = apps
        .local(site.file, lookup(verb, proxy.url), (t) => t.root)
        .filter((t) => origin === 'test' || !testFile(t.file))
        .filter(
          (t) => !client.fixture || (t.root === client.fixture.path && t.app === client.fixture.app),
        )
      if (origin !== 'test' || !site.file.endsWith('.py')) return candidates
      // A route nested inside a pytest function exists for that test only.
      // Other tests often register colliding catch-all paths on separate apps.
      const inside = candidates.filter((t) => {
        if (!testFile(t.file)) return true
        const scope = sources
          .get(t.file)
          ?.symbols.find(
            (s) =>
              /^test_/.test(s.name) &&
              s.symbolType === 'function' &&
              s.span!.start < t.route.line &&
              s.span!.end >= t.route.line,
          )
        if (!scope) return true
        return t.file === site.file && scope.span!.start <= site.line && scope.span!.end >= site.line
      })
      const local = inside.filter((t) => t.file === site.file)
      return local.length ? local : inside
    }
    // The known URL is useful for review even if the method depends on
    // runtime input. Never choose a handler on the strength of a URL alone.
    const byPath =
      client.unresolvedMethodOnly && !proxy.blocked
        ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']
            .flatMap(routes)
            .slice(0, 8)
            .map((e) =>
              proof(e.file, e.route.line, 'Possible ' + e.route.method + ' route · method unverified'),
            )
        : undefined
    const {
      hops: deployment,
      notes: deploymentNotes = [],
      gaps,
      review,
      endpoint,
      missingHandler = false,
    } = req.dynamic
      ? {
          hops: [],
          gaps: [client.reason || 'The client method or path is dynamic. No handler was assumed.'],
          review: byPath,
          endpoint: undefined,
          missingHandler: false,
        }
      : deployments.resolve(model, proxy, routes(method), target.port, apps.project(site.file))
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
      return
    }
    let hops = browserSteps(client, model, events, parents).concat(deployment)
    const hasService = deployment.some((h) => h.kind === 'service')
    const hasProxy = deployment.some((h) => h.kind === 'proxy')
    const conflict =
      !!proxy.blocked ||
      (!endpoint && !!(proxy.target || review?.some((r) => r.label.includes('startup'))))
    if (endpoint?.refs.some((p) => p.label === 'Default router prefix'))
      deploymentNotes.push(
        'The route uses a declared settings default. The running prefix may be overridden.',
      )
    const verifiedDeployment =
      !!endpoint && !proxy.framework && hasService && hasProxy && !gaps.length && !deploymentNotes.length

    if (proxy.framework)
      deploymentNotes.push(proxy.framework + ' found. The active backend origin is unverified.')
    if (!hasProxy && !req.dynamic)
      deploymentNotes.push(
        'No proxy configuration was matched. The request may go directly to the application.',
      )
    if (!hasService && !req.dynamic)
      deploymentNotes.push(
        endpoint?.refs.some((p) => p.label === 'Uvicorn entry point')
          ? 'A Uvicorn launcher names this application. The running service is unverified.'
          : 'The running service and host are unverified.',
      )
    if (origin === 'client' && req.browser && hops[0]?.kind === 'event') origin = 'browser'
    if (origin !== 'browser' && hops[0]?.kind === 'event') hops = hops.slice(1)
    if (origin === 'browser' && !hops.some((h) => h.kind === 'event'))
      gaps.push('No browser event or React effect could be tied to this call site.')
    const journey: Journey = {
      origin,
      application: apps.of(site.file),
      site,
      deployment: conflict ? 'conflict' : verifiedDeployment ? 'configured' : 'unverified',
      deploymentNotes,
      id: 'request:' + path + ':' + req.line + ':' + clientIndex,
      name,
      method,
      url: target.path,
      matched: !!endpoint,
      dynamicRequest: !!req.dynamic,
      branches: [],
    }
    if (endpoint) {
      const server = serverSteps(endpoint, hasService)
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
      const rejection =
        origin === 'test' && req.expectedError
          ? proof(path, req.expectedError.line, 'Test expects HTTP ' + req.expectedError.status)
          : undefined
      journey.branches = destinations(endpoint.owner.id, hops, gaps, method, rejection)
      if (
        journey.branches.some((b) =>
          b.hops.some((h) => h.proof.some((p) => p.label.startsWith('Conditional export'))),
        )
      ) {
        journey.deploymentNotes.push(
          'The selected database module depends on the runtime environment. Each alternative is shown separately.',
        )
      }
    } else {
      journey.branches.push({ status: 'partial', name: 'Unresolved route', hops, gaps, review })
    }
    if (client.condition) {
      const unmatched = missingHandler && !conflict && gaps.length === 1
      for (const branch of journey.branches) {
        branch.when = {
          method,
          condition: client.condition,
          missingHandler: unmatched,
          deployment: journey.deployment,
          notes: deploymentNotes,
        }
        branch.name = method + ' · ' + (unmatched ? 'No matching handler' : branch.name)
        if (unmatched)
          branch.gaps = [
            'No matching ' + method + ' handler was found in the analyzed source for ' + proxy.url + '.',
          ]
      }
    }
    return journey
  }

  // Keep each call chain independent. Never imply that sibling functions
  // invoke each other, even if the source happens to mention them in order.
  function destinations(root: string, base: Hop[], notes: string[], method: string, rejection?: Proof) {
    let excluded: Proof | undefined, uncertain: Proof | undefined
    function allowed(site: { file: string; line: number }) {
      const check = guard(method, site)
      if (!check.blocked && check.unknown) {
        uncertain ||= check.unknown
        return
      }
      if (!check.blocked) return check.refs
      excluded ||= check.blocked
    }
    const branches: JourneyBranch[] = []
    const resources: JourneyBranch[] = []
    const seen = new Set<string>()
    let visits = 0,
      cut = false
    let furthest = base
    let memory: Hop[] | undefined
    const alternatives = new Map<string, { name: string; hops: Hop[] }>()
    const reached = new Set<string>()
    type Path = {
      node: string
      prefix: Hop[]
      ancestors: string[]
      context: Bindings
      conditions?: string[]
    }
    const queue: Path[] = [{ node: root, prefix: base, ancestors: [], context: new Map() }]
    const expanded = new Set<string>()
    const hasTargets = productive.has(root)
    function visit({ node, prefix, ancestors, context, conditions = [] }: Path) {
      if (ancestors.includes(node)) return
      const key = node + '|' + JSON.stringify([...context]) + JSON.stringify(conditions)
      if (expanded.has(key)) return
      expanded.add(key)
      if (
        ancestors.length >= (hasTargets ? 22 : 8) ||
        ++visits > (hasTargets ? 1200 : 130) ||
        branches.length + resources.length >= branchLimit
      ) {
        cut = hasTargets
        return
      }
      const next = ancestors.concat(node)
      if (prefix.length > furthest.length) furthest = prefix
      if (!hasTargets && !memory) {
        const refs = memoryProof(model.items.get(node)!, sources)
        if (refs)
          memory = prefix.concat(
            step(
              'response',
              node,
              'In-memory state',
              'This method updates a dictionary held on the instance.',
              refs[0],
              refs.slice(1),
            ),
          )
      }
      const reachable = (link: Link): Link[] => {
        const refs = allowed(link.evidence!)
        if (!refs) return []
        return refs.length ? [{ ...link, supporting: [...(link.supporting || []), ...refs] }] : [link]
      }
      const links = (children.get(node) || []).flatMap(reachable)
      const direct = (stores.get(node) || []).flatMap(reachable)
      const local = connections.local(node, links, context)
      for (const ref of statements.get(node) || []) {
        const exec = allowed({ file: ref.file, line: ref.query.executeLine })
        const statement = allowed({ file: ref.file, line: ref.query.statementLine })
        if (!exec || !statement) continue
        if (branches.length + resources.length >= branchLimit) {
          cut = true
          break
        }
        if (rejection && /^(?:UPDATE|DELETE|INSERT|REPLACE|SAVE|CREATE)\b/.test(ref.query.operation)) {
          branches.push({
            status: 'partial',
            name: 'Unverified write',
            hops: prefix,
            review: [rejection, proof(ref.file, ref.query.executeLine, 'Potential database write')],
            gaps: notes.concat(
              rejection.label +
                '. The handler contains a write, but this test does not establish that the write is reached.',
            ),
          })
          continue
        }
        const branch = databaseBranch(ref, prefix, notes, [
          ...exec,
          ...statement,
          ...connections.forQuery(local, ref.query.executor, ref.query.executeLine),
        ])
        if (conditions.length) {
          const labels = conditions.map((key) => alternatives.get(key)!.name)
          branch.name += ' · ' + labels.join(' · ')
          for (const key of conditions) reached.add(key)
        }
        branches.push(branch)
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
          status: 'partial',
          name: link.label,
          hops: prefix.concat(store),
          gaps: notes.concat('The evidence ends at the configured data store.'),
        })
      }
      for (const link of links) {
        let choices = conditions
        if (link.condition) {
          const key = JSON.stringify([conditions, node, link.to, link.condition])
          alternatives.set(key, { name: link.condition, hops: prefix.concat(called(model, link)) })
          choices = conditions.concat(key)
        }
        if (hasTargets && !productive.has(link.to)) continue
        if (cut || queue.length > 3600) {
          cut = hasTargets
          break
        }
        if (branches.length + resources.length >= branchLimit) {
          cut = true
          break
        }
        queue.push({
          node: link.to,
          prefix: prefix.concat(called(model, link)),
          ancestors: next,
          context: connections.forward(local, link),
          conditions: choices,
        })
      }
    }
    for (let i = 0; i < queue.length && !cut; i++) visit(queue[i])
    for (const [key, option] of alternatives) {
      if (reached.has(key)) continue
      if (branches.length >= branchLimit) {
        cut = true
        break
      }
      branches.push({
        status: 'partial',
        name: option.name,
        hops: option.hops,
        gaps: notes.concat('No database operation was verified for this conditional module.'),
      })
    }
    // Keep an independent cache operation visible even when a SQL branch exists.
    branches.push(...resources.filter((r) => !branches.length || r.name.includes('.')))
    if (uncertain)
      branches.push({
        status: 'partial',
        name: 'Unresolved method guard',
        hops: base,
        review: [uncertain],
        gaps: notes.concat(
          'An HTTP method guard depends on a runtime value. The guarded operation is unverified.',
        ),
      })
    if (!branches.length && memory)
      branches.push({
        name: 'In-memory state',
        status: notes.length ? 'partial' : 'response',
        gaps: notes,
        hops: memory,
      })
    if (!branches.length && !hasTargets) {
      const terminal = responseProof(model, sources, children, model.items.get(root)!, mounts)
      if (terminal)
        branches.push({
          name: terminal.label,
          status: notes.length ? 'partial' : 'response',
          gaps: notes,
          hops: base.concat(
            step(
              'response',
              root,
              terminal.label,
              'The handler returns a response from the cited data or file metadata.' +
                (terminal.usesDefault
                  ? ' This path uses a callback supplied by the application factory’s default. A different caller may override it.'
                  : ''),
              terminal.refs[0],
              terminal.refs.slice(1),
            ),
          ),
        })
    }
    if (!branches.length && !hasTargets) {
      const computation = computedResponse(model, sources, children, model.items.get(root)!)
      if (computation) {
        const { trail, refs, detail } = computation
        branches.push({
          name: 'Computed response',
          status: notes.length ? 'partial' : 'response',
          gaps: notes,
          hops: base.concat(
            trail.map((l) => called(model, l)),
            step(
              'response',
              trail.at(-1)?.to ?? root,
              'Computed response',
              detail,
              refs[0],
              refs.slice(1),
            ),
          ),
        })
      }
    }
    if (!branches.length) {
      const handler = model.items.get(root)!
      const review = reviewResponse(sources, handler, children.get(root) || [], model)
      branches.push({
        status: 'partial',
        name: 'Handler',
        hops: furthest,
        gaps: notes.concat(
          ...(excluded ? ['An HTTP method guard excludes a candidate path for ' + method + '.'] : []),
          'No supported database operation was resolved from ' +
            handler.name +
            '. ' +
            (review?.via
              ? 'The handler returns a result from ' +
                review.via +
                ' that could not be verified as a standalone response.'
              : 'A standalone response could not be verified.'),
        ),
        review: excluded ? [excluded, ...(review?.refs || [])] : review?.refs,
      })
    }
    if (cut)
      for (const b of branches)
        b.gaps = b.gaps.concat('Traversal reached a safety limit. More paths may exist.')
    for (const b of branches) if (b.gaps.length) b.status = 'partial'
    return branches
  }
}
