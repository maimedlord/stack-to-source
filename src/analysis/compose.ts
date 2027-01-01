import { isMap, isNode, isScalar, isSeq, LineCounter, parseDocument } from 'yaml'
import { basename, dirname, type Input, type Role } from '../model'
import { normalize } from './source'

export type ComposeInfo = {
  name: string
  path: string
  role: Role
  port?: string
  dir?: string
  contextLine?: number
  ports: { published?: string; target: string; line: number }[]
  dependencies: { name: string; line: number }[]
  line: number
  end: number
  image?: string
}
function composeInfo(input: Input, warnings: string[], roleOf: (name: string) => Role): ComposeInfo[] {
  if (!/^(?:docker-)?compose(?:\.[\w-]+)?\.ya?ml$/i.test(basename(input.path))) return []
  try {
    const lineCounter = new LineCounter()
    const doc = parseDocument(input.text, {
      lineCounter,
      schema: 'core',
      prettyErrors: false,
      logLevel: 'silent',
    })
    if (doc.errors.length) throw Error()
    const services = doc.toJS({ maxAliasCount: 40 })?.services
    if (!services || typeof services !== 'object' || Array.isArray(services)) return []
    const map = doc.get('services', true)
    if (!isMap(map)) return []
    const positions = new Map(
      map.items.map((pair) => [String(isScalar(pair.key) ? pair.key.value : ''), pair]),
    )
    return Object.entries(services)
      .slice(0, 300)
      .flatMap(([name, raw]) => {
        if (typeof raw !== 'object' || !raw || !/^[\w.-]+$/.test(name)) return []
        const s = raw as {
          build?: string | { context?: string }
          image?: string
          depends_on?: string[] | object
          ports?: (
            string | number | { target?: number; published?: string | number; protocol?: string }
          )[]
        }
        const build = typeof s.build === 'string' ? s.build : s.build?.context
        const dir =
          build && typeof build === 'string' && !build.startsWith('/')
            ? normalize(dirname(input.path) + '/' + build)
            : undefined
        const deps = Array.isArray(s.depends_on) ? s.depends_on : Object.keys(s.depends_on || {})
        const image =
          typeof s.image === 'string' && !s.image.includes('$')
            ? s.image.split('/').at(-1)!.split(/[:@]/)[0]
            : undefined
        const pair = positions.get(name)
        if (!pair || !isScalar(pair.key) || !pair.key.range) return []
        const line = lineCounter.linePos(pair.key.range[0]).line
        const end =
          isNode(pair.value) && pair.value.range
            ? lineCounter.linePos(Math.max(pair.key.range[0], pair.value.range[1] - 1)).line
            : line
        const keyLine = (node: unknown) =>
          isNode(node) && node.range ? lineCounter.linePos(node.range[0]).line : line
        const depNode = isMap(pair.value) ? pair.value.get('depends_on', true) : undefined
        const dependencies = deps.flatMap((dep, index) => {
          if (typeof dep !== 'string') return []
          const node = isSeq(depNode)
            ? depNode.items[index]
            : isMap(depNode)
              ? depNode.items.find((i) => isScalar(i.key) && i.key.value === dep)?.key
              : depNode
          return [{ name: dep, line: keyLine(node) }]
        })
        const portsNode = isMap(pair.value) ? pair.value.get('ports', true) : undefined
        const buildNode = isMap(pair.value) ? pair.value.get('build', true) : undefined
        const contextLine = keyLine(isMap(buildNode) ? buildNode.get('context', true) : buildNode)
        const ports = (Array.isArray(s.ports) ? s.ports : []).flatMap((raw, i) => {
          if (raw === null || (typeof raw === 'object' && raw.protocol && raw.protocol !== 'tcp'))
            return []
          const token =
            typeof raw === 'object'
              ? (raw.published ? raw.published + ':' : '') + raw.target
              : String(raw)
          const value = token.match(
            /^(?:(?:127\.0\.0\.1|0\.0\.0\.0|\[::1\]):)?(?:(\d{1,5}):)?(\d{1,5})(?:\/tcp)?$/,
          )
          return value
            ? [
                {
                  published: value[1] || undefined,
                  target: value[2],
                  line: keyLine(isSeq(portsNode) ? portsNode.items[i] : portsNode),
                },
              ]
            : []
        })
        const port = ports[0]?.target
        const role = roleOf(image || '') !== 'normal' ? roleOf(image!) : roleOf(name)
        return [
          {
            name,
            path: input.path,
            role,
            dir,
            ports,
            contextLine,
            dependencies,
            port,
            image,
            line,
            end,
          },
        ]
      })
  } catch {
    warnings.push('Could not read services in ' + input.path + '. The source is still available.')
    return []
  }
}
export const composeID = (c: ComposeInfo) => 'compose:' + c.path + '#' + c.name

const primary = (c: ComposeInfo) => /^(?:docker-)?compose\.ya?ml$/i.test(basename(c.path))

// Secondary files can add metadata (ports, dependencies, restart policy).
// Keep every definition. A deployment-only fragment without an image cannot
// replace the source of a concrete image in the primary Compose file.
export function composeProjects(inputs: Input[], warnings: string[], roleOf: (name: string) => Role) {
  const config = inputs.flatMap((input) => composeInfo(input, warnings, roleOf))
  const groups = new Map<string, ComposeInfo[]>()
  for (const c of config) {
    const key = serviceKey(dirname(c.path), c.name)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(c)
  }
  const services = [...groups.values()].map((definitions) => {
    const sorted = [...definitions].sort(
      (a, b) => Number(!!b.image) - Number(!!a.image) || Number(primary(b)) - Number(primary(a)),
    )
    const first = sorted[0]
    const images = new Set(sorted.flatMap((s) => (s.image ? [s.image] : [])))
    const ports = new Set(sorted.flatMap((s) => (s.port ? [s.port] : [])))
    const image = images.size === 1 ? first.image : undefined
    const role = images.size > 1 ? roleOf(first.name) : first.role
    const port = ports.size === 1 ? [...ports][0] : undefined
    const detail =
      images.size > 1 ? 'Compose image varies' : image ? 'Compose · ' + image : 'Compose service'
    return { first, role, port, detail, definitions }
  })
  const roots = new Set(config.map((c) => dirname(c.path)))
  const project = (file: string) => {
    for (let dir = dirname(file); dir; dir = dirname(dir)) if (roots.has(dir)) return dir
    return ''
  }
  return { config, services, project, roots }
}

export type ComposeProjects = ReturnType<typeof composeProjects>
export const serviceKey = (project: string, name: string) =>
  (project ? project + '/' : '') + name.toLowerCase()
