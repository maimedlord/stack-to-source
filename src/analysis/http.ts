import type { Item, Proof } from '../model'
import type { Facts, Http } from './parse'

const parameter = /^(?:\$\{[^}]+\}|\{[^}]+\}|:[\w]+)$/
const segments = (url: string) => url.replace(/\/$/, '').split('/')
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
export type Binding = { target: string; name: string; line: number }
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
  private prefixes = new Map<string, string | null>()
  private prefixLines = new Map<string, Proof>()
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
  mounted(file: string, variable: string, root: string, app: string, refs: Proof[]) {
    const id = routerId(file, variable)
    const parent = routerId(root, app)
    if (id === parent) return
    const list = this.parents.get(id) || []
    if (!list.some((p) => p.id === parent && p.prefix === ''))
      list.push({ id: parent, prefix: '', refs })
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
  ) {
    for (const [variable, prefix] of facts.prefixes) {
      const id = routerId(path, variable)
      this.prefixes.set(id, prefix)
      const line = facts.prefixLines.get(variable)
      if (line) this.prefixLines.set(id, { file: path, line, label: 'Router prefix' })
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
      this.parents.get(id)!.push({ id: routerId(path, mount.parent), prefix: mount.prefix, refs })
    }
    for (const route of facts.routes) {
      const bound = route.owner && !path.endsWith('.py') ? bindings.get(route.owner) : undefined
      const inline = syms.find(
        (s) =>
          s.symbolType === 'route' &&
          s.span!.start <= route.line &&
          s.span!.end >= route.line &&
          (!route.owner || s.name === route.owner),
      )
      const owner =
        inline || (route.owner ? lookup(bound?.target || path, bound?.name || route.owner) : file)
      const refs: Proof[] = bound ? [{ file: path, line: bound.line, label: 'Handler import' }] : []
      this.handlers.push({
        id: route.router ? routerId(path, route.router) : undefined,
        route,
        owner,
        file: path,
        refs,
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
      const refs = line ? [line] : []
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
      // Avoid guessing priority when a literal and a variable route both fit.
      return exact.concat(
        variants.filter((e) =>
          segments(e.url).every((s, i) => s === parts[i] || (parameter.test(s) && !!parts[i])),
        ),
      )
    }
  }
}
