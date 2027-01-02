import type { Item, Proof } from '../model'
import type { Facts, Http } from './parse'

const parameter = /^(?:\$\{[^}]+\}|\{[^}]+\}|:[\w]+|<(?:[\w]+:)?\w+>)$/
const segments = (url: string) => url.replace(/\/$/, '').split('/')
function accepts(segment: string, value: string) {
  if (segment === value) return true
  if (!value || !parameter.test(segment)) return false
  const converter = segment.match(/^<(\w+):/)?.[1]
  if (!converter || converter === 'string' || converter === 'path') return true
  if (converter === 'int') return /^\d+$/.test(value)
  if (converter === 'float') return /^\d+\.\d+$/.test(value)
  if (converter === 'uuid') return /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)
  return false
}
function pattern(path: string) {
  return segments(path)
    .map((segment) => (parameter.test(segment) ? ':param' : segment))
    .join('/')
}

// A matching path on a third-party host is never evidence for a local route.
export function requestTarget(url: string) {
  const host = url.match(/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?(?=\/)/i)
  const path = url.slice(host?.[0].length || 0).split(/[?#]/, 1)[0]
  if (!path.startsWith('/') || path.startsWith('//')) return
  return { path, port: host ? host[1] || (/^https:/i.test(url) ? '443' : '80') : undefined }
}
export type Binding = { target: string; name: string; line: number; common?: boolean }
type Parent = { id: string; prefix: string | null; refs: Proof[] }
type Handler = { id?: string; file: string; route: Http; owner?: Item; refs: Proof[] }
export type Client = {
  path: string
  req: Http
  from: Item
  // Expanded wrapper calls retain both the invocation and the transport.
  via?: import('../model').Link[]
  trigger?: { title: string; detail: string; refs: Proof[]; node: string }
  support?: Proof[]
  site?: import('../model').Site
  reason?: string
  unresolvedMethodOnly?: boolean
  methods?: import('./expressions').MethodChoice[]
  condition?: string
  fixture?: { path: string; app: string }
}
export type Endpoint = {
  owner: Item
  route: Http
  url: string
  file: string
  root: string
  app?: string
  // Ordered from the outer application to the route declaration.
  refs: Proof[]
}
type MountPath = { prefix: string; root: string; app?: string; refs: Proof[] }
const routerId = (path: string, name: string) => path + '\0' + name

export class HttpIndex {
  private orderedRouters = new Set<string>()
  private prefixes = new Map<string, string | null>()
  private prefixLines = new Map<string, Proof[]>()
  private parents = new Map<string, Parent[]>()
  private handlers: Handler[] = []
  private entry = new Map<string, Proof[]>()
  private needsMount = new Set<string>()
  application(file: string, app: string, refs: Proof[]) {
    this.entry.set(routerId(file, app), refs)
  }
  expectMount(file: string, variable: string) {
    this.needsMount.add(routerId(file, variable))
  }
  mounted(file: string, variable: string, root: string, app: string, refs: Proof[], prefix = '') {
    const id = routerId(file, variable)
    const parent = routerId(root, app)
    if (id === parent) return
    const list = this.parents.get(id) || []
    if (!list.some((p) => p.id === parent && p.prefix === prefix))
      list.push({ id: parent, prefix, refs })
    this.parents.set(id, list)
  }
  readonly clients: Client[] = []

  addFile(
    path: string,
    facts: Facts,
    syms: Item[],
    file: Item,
    bindings: Map<string, Binding>,
    lookup: (path: string, name: string) => Item | undefined,
    common: (path: string, name: string) => { item: Item; refs: Proof[]; condition?: string }[],
  ) {
    for (const [variable, prefix] of facts.prefixes) {
      const id = routerId(path, variable)
      this.prefixes.set(id, prefix)
      if (
        facts.imports.some(
          (i) =>
            i.spec === 'fastapi' &&
            i.bindings.some(
              (b) =>
                (b.local === 'APIRouter' && b.name === 'APIRouter') ||
                (b.name === '*' && b.local === 'fastapi'),
            ),
        )
      )
        this.orderedRouters.add(id)
      const line = facts.prefixLines.get(variable)
      if (line)
        this.prefixLines.set(id, [
          { file: path, line, label: 'Router prefix' },
          ...(facts.prefixRefs?.get(variable) || []),
        ])
    }
    for (const mount of facts.mounts) {
      const parts = mount.child.split('.')
      const imported = bindings.get(parts[0])
      const variable =
        imported && parts.length === 1
          ? imported.name === 'default'
            ? 'router'
            : imported.name
          : parts.at(-1)!
      const id = routerId(imported?.target || path, variable)
      if (!this.parents.has(id)) this.parents.set(id, [])
      const refs: Proof[] = [{ file: path, line: mount.line, label: 'Router mount' }]
      if (imported) refs.push({ file: path, line: imported.line, label: 'Router import' })
      refs.push(...(mount.refs || []))
      this.parents.get(id)!.push({ id: routerId(path, mount.parent), prefix: mount.prefix, refs })
    }
    for (const route of facts.routes) {
      const [local, member] = route.owner?.split('.') || []
      const bound = local && !path.endsWith('.py') ? bindings.get(local) : undefined
      const candidates = bound?.common ? common(bound.target, member || bound.name) : []
      const exported = candidates.length === 1 && !candidates[0].condition ? candidates[0] : undefined
      const inline = syms.find(
        (s) =>
          s.symbolType === 'route' &&
          s.span!.start <= route.line &&
          s.span!.end >= route.line &&
          (!route.owner || s.name === route.owner),
      )
      const owner =
        inline ||
        (bound?.common
          ? exported?.item
          : route.owner
            ? lookup(
                bound?.target || path,
                member && bound?.name === '*' ? member : bound?.name || route.owner,
              )
            : file)
      const refs: Proof[] = bound
        ? [{ file: path, line: bound.line, label: 'Handler import' }, ...(exported?.refs || [])]
        : []
      this.handlers.push({
        id: route.router ? routerId(path, route.router) : undefined,
        route,
        owner,
        file: path,
        refs: [...refs, ...(route.refs || [])],
      })
    }
  }

  // Retain mount sites and application identities even when two apps expose
  // the same HTTP string. The deployment can disambiguate them later.
  index() {
    const resolved = new Map<string, MountPath[]>()
    const visiting = new Set<string>()
    const expand = (id: string): MountPath[] => {
      if (visiting.has(id) || visiting.size >= 16) return []
      const cached = resolved.get(id)
      if (cached) return cached
      const own = this.prefixes.get(id)
      if (own === null) return []
      const line = this.prefixLines.get(id)
      const refs = line || []
      const parents = this.parents.get(id)
      const [root, app] = id.split('\0')
      if (!parents && this.needsMount.has(id) && !this.entry.has(id)) return []
      if (!parents)
        return [{ prefix: own || '', root, app, refs: [...(this.entry.get(id) || []), ...refs] }]
      visiting.add(id)
      const result: MountPath[] = []
      for (const mount of parents) {
        if (mount.prefix === null) continue
        for (const above of expand(mount.id)) {
          result.push({
            prefix: above.prefix + mount.prefix + (own || ''),
            root: above.root,
            app: above.app,
            refs: [...above.refs, ...mount.refs, ...refs],
          })
          if (result.length >= 32) break
        }
        if (result.length >= 32) break
      }
      visiting.delete(id)
      resolved.set(id, result)
      return result
    }
    const routes = new Map<string, Endpoint[]>()
    const params = new Map<string, Endpoint[]>()
    for (const { id, route, owner, file, refs } of this.handlers) {
      if (!owner) continue
      const alternatives: MountPath[] = id ? expand(id) : [{ prefix: '', root: file, refs: [] }]
      const labels: string[] = []
      for (const mount of alternatives) {
        const url = mount.prefix + route.url
        const target: Endpoint = {
          owner,
          route,
          url,
          file,
          root: mount.root,
          app: mount.app,
          refs: [...mount.refs, ...refs],
        }
        const key = route.method + ' ' + pattern(url)
        if (!routes.has(key)) routes.set(key, [])
        routes.get(key)!.push(target)
        if (key.includes(':param')) {
          const group = route.method + '/' + segments(url).length
          if (!params.has(group)) params.set(group, [])
          params.get(group)!.push(target)
        }
        labels.push(route.method + ' ' + url)
      }
      if (id && labels.length && owner.symbolType === 'route')
        owner.info = [...new Set(labels)].join(' · ')
    }
    return (method: string, url: string) => {
      const key = method + ' ' + pattern(url)
      const exact = routes.get(key) || []
      if (key.includes(':param')) return exact
      const parts = segments(url)
      const variants = params.get(method + '/' + parts.length) || []
      const matching = variants.filter((e) => segments(e.url).every((s, i) => accepts(s, parts[i])))
      // FastAPI checks path operations in registration order. Only compare
      // declarations on the very same router, mounted at the same prefix.
      const literal = exact[0]
      if (
        exact.length === 1 &&
        matching.length &&
        literal.route.router &&
        this.orderedRouters.has(routerId(literal.file, literal.route.router)) &&
        matching.every(
          (e) =>
            e.file === literal.file &&
            e.route.router === literal.route.router &&
            e.root === literal.root &&
            e.app === literal.app &&
            e.route.line > literal.route.line &&
            e.url.slice(0, -e.route.url.length) === literal.url.slice(0, -literal.route.url.length),
        )
      ) {
        return [
          {
            ...literal,
            refs: [
              ...literal.refs,
              ...matching.slice(0, 4).map((e) => ({
                file: e.file,
                line: e.route.line,
                label: 'Parameterized route registered later',
              })),
            ],
          },
        ]
      }
      return exact.concat(matching)
    }
  }
}
