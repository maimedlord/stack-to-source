import type { Item } from '../model'
import type { Facts, Http } from './parse'

function pattern(path: string) {
  return path
    .replace(/\/$/, '')
    .split('/')
    .map((segment) => (/^(?:\$\{[^}]+\}|\{[^}]+\}|:\w+)$/.test(segment) ? ':param' : segment))
    .join('/')
}

// Accept an absolute loopback URL, but never silently match a third party
// request to a repository handler just because its pathname is similar.
function requestPath(url: string) {
  const local = url.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?(?=\/)/i, '')
  if (!local.startsWith('/') || local.startsWith('//')) return
  return local.split(/[?#]/, 1)[0]
}

type Binding = { target: string; name: string }
type Parent = { id: string; prefix: string | null }
type Handler = { id?: string; route: Http; owner: Item }
type Client = { path: string; req: Http; from: Item }
const routerId = (path: string, name: string) => path + '\0' + name

// Each APIRouter may be included by several apps in different source files.
// Resolve the graph only once all imports and all mount sites are known.
export class HttpIndex {
  private prefixes = new Map<string, string | null>()
  private parents = new Map<string, Parent[]>()
  private handlers: Handler[] = []
  readonly clients: Client[] = []

  addFile(path: string, facts: Facts, syms: Item[], file: Item, bindings: Map<string, Binding>) {
    for (const [variable, prefix] of facts.prefixes) this.prefixes.set(routerId(path, variable), prefix)
    for (const mount of facts.mounts) {
      const parts = mount.child.split('.')
      const first = parts[0]
      const imported = bindings.get(first)
      const variable = imported && parts.length === 1 ? imported.name : parts.at(-1)!
      const id = routerId(imported?.target || path, variable)
      if (!this.parents.has(id)) this.parents.set(id, [])
      this.parents.get(id)!.push({ id: routerId(path, mount.parent), prefix: mount.prefix })
    }
    for (const route of facts.routes) {
      const owner =
        syms.find((s) => s.symbolType === 'route' && s.span?.start === route.line) ||
        (route.owner && syms.find((s) => s.name === route.owner)) ||
        file
      this.handlers.push({ id: route.router ? routerId(path, route.router) : undefined, route, owner })
    }
  }

  match(onMatch: (client: Client, to: Item, label: string) => void) {
    const resolved = new Map<string, string[]>()
    const visiting = new Set<string>()
    const expand = (id: string): string[] => {
      if (visiting.has(id) || visiting.size >= 16) return []
      const cached = resolved.get(id)
      if (cached) return cached
      const own = this.prefixes.get(id)
      if (own === null) return []
      const parents = this.parents.get(id)
      if (!parents) return [own || '']
      visiting.add(id)
      const paths = new Set<string>()
      for (const mount of parents) {
        if (mount.prefix === null) continue
        for (const above of expand(mount.id)) {
          paths.add(above + mount.prefix + (own || ''))
          if (paths.size >= 32) break
        }
        if (paths.size >= 32) break
      }
      visiting.delete(id)
      const result = Array.from(paths)
      resolved.set(id, result)
      return result
    }
    const routes = new Map<string, Set<Item>>()
    for (const { id, route, owner } of this.handlers) {
      const alternatives = id ? expand(id) : ['']
      const labels: string[] = []
      for (const prefix of alternatives) {
        const url = prefix + route.url
        const key = route.method + ' ' + pattern(url)
        if (!routes.has(key)) routes.set(key, new Set())
        routes.get(key)!.add(owner)
        labels.push(route.method + ' ' + url)
      }
      if (id && labels.length && owner.symbolType === 'route') owner.info = labels.join(' · ')
    }
    for (const client of this.clients) {
      const req = client.req
      const url = requestPath(req.url)
      if (!url) continue
      const targets = routes.get(req.method + ' ' + pattern(url))
      if (targets?.size === 1) onMatch(client, [...targets][0], req.method + ' ' + url)
    }
  }
}
