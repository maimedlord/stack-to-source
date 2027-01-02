import { shadowed } from './jsScope'
import { wireFlask } from './flask'
import { templateEvents } from './templates'
import { catalogLinks } from './catalog'
import { goLinks } from './go'
import { rustLinks } from './rust'
import { javaLinks } from './java'
import { generatedClients } from './generated'
import { drizzleMappings } from './drizzle'
import { commonModules } from './common'
import { Applications, SourceFile, testFile, normalize, type Sources } from './source'
import { resolveRouterPrefixes, wirePython } from './wiring'
import { pythonCalls } from './python'
import { collectSchemas, mappedQueries, localConnection, type Schema } from './database'
import { composeProjects, composeID, serviceKey } from './compose'
import {
  type Model,
  type Input,
  type Item,
  type Role,
  type Link,
  type Pathway,
  type Proof,
  fileID,
  folderID,
  symbolID,
  rootID,
  serviceID,
  basename,
  dirname,
  ancestors,
} from '../model'
import { type Facts, analyzeFile } from './parse'
import { language } from './filter'
import { HttpIndex } from './http'
import { ProxyIndex } from './nginx'
import { starts } from './systemd'
import { inferJourneys, type Query, type EventBinding } from './journeys'

export type Linker = (
  from: Item,
  to: Item | undefined,
  kind: Link['kind'],
  label: string,
  path: string,
  line: number,
  note?: string,
  supporting?: Proof[],
) => void
export type BuildRequest = {
  title: string
  repositoryId?: string
  inputs: Input[]
  skipJourneys?: boolean
  journeyLimit?: number
  paths?: Pathway[]
  sample?: boolean
  warnings?: string[]
  noteKey?: string
}
const named: Record<string, Role> = {
  web: 'web',
  website: 'web',
  frontend: 'web',
  client: 'web',
  ui: 'web',
  www: 'web',
  api: 'api',
  backend: 'api',
  server: 'api',
  gateway: 'gateway',
  proxy: 'gateway',
  nginx: 'gateway',
  postgres: 'postgres',
  postgresql: 'postgres',
  redis: 'redis',
  queue: 'queue',
  rabbitmq: 'queue',
  'rabbitmq-server': 'queue',
  kafka: 'queue',
  activemq: 'queue',
  worker: 'worker',
  workers: 'worker',
}
const labels: Partial<Record<Role, string>> = {
  web: 'Web client',
  api: 'API server',
  gateway: 'Nginx',
  postgres: 'PostgreSQL',
  redis: 'Redis',
}
const details: Partial<Record<Role, string>> = {
  web: 'React · TypeScript',
  api: 'FastAPI · Python',
  gateway: 'Reverse proxy',
  postgres: 'SQL database',
  redis: 'Session cache',
}
const defaultPorts: Partial<Record<Role, string>> = {
  web: '5173',
  api: '8000',
  gateway: '80',
  postgres: '5432',
  redis: '6379',
}
const roleOf = (name: string): Role =>
  Object.hasOwn(named, name.toLowerCase()) ? named[name.toLowerCase()] : 'normal'
const rank: Role[] = [
  'gateway',
  'web',
  'api',
  'postgres',
  'redis',
  'queue',
  'worker',
  'config',
  'normal',
]
const cmp = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
function absoluteImport(path: string, spec: string, py: boolean) {
  if (!py) {
    if (spec.startsWith('.')) return normalize(dirname(path) + '/' + spec)
    return spec.replace(/^[@~]\//, 'src/')
  }
  const depth = spec.match(/^\.+/)?.[0].length || 0
  const mod = spec.slice(depth).replaceAll('.', '/')
  return depth ? normalize(dirname(path) + '/' + '../'.repeat(depth - 1) + mod) : mod
}

function configService(input: Input) {
  const name = basename(input.path).toLowerCase()
  if (name === 'nginx.conf' || (input.external && /\bproxy_pass\s/.test(input.text))) return 'nginx'
  if (name === 'redis.conf') return 'redis'
  if (name === 'rabbitmq.conf') return 'rabbitmq'
  if (/^(postgresql|pg_hba)\.conf$/.test(name)) return 'postgres'
  if (/\.service$/.test(name)) return name.slice(0, -8)
  if (input.external) return name.replace(/\.[^.]+$/, '') || 'config'
}
function portFrom(input: Input) {
  const bind = input.path.endsWith('.service')
    ? starts(input.path, input.text).find((s) => s.port)?.port
    : undefined
  if (bind) return bind
  return input.text.match(
    /^\s*(?:listen\s+(?:[\w.]+:)?|port\s*(?:=\s*)?|ExecStart=.*?--port[ =])(\d{2,5})\b/im,
  )?.[1]
}
export function buildModel(request: BuildRequest): Model {
  const { title, sample = false } = request
  const warnings = [...(request.warnings || [])]
  const inputs = [...request.inputs].sort((a, b) => cmp.compare(a.path, b.path))
  const items = new Map<string, Item>(),
    files = new Map<string, string>(),
    links: Link[] = []
  const model: Model = {
    title,
    root: rootID,
    items,
    files,
    links,
    sample,
    paths: request.paths || [],
    journeys: [],
    warnings,
    noteKey: request.noteKey,
  }
  const add = (item: Item) => {
    const prev = items.get(item.id)
    if (prev) return prev
    items.set(item.id, item)
    if (item.parent) items.get(item.parent)!.children.push(item.id)
    return item
  }
  const root = add({
    id: rootID,
    name: title,
    kind: 'system',
    role: 'normal',
    parent: null,
    children: [],
    info: 'System overview',
    count: 0,
  })
  const services = new Map<string, Item>()
  const byDir = new Map<string, Item>()
  function service(key: string, role: Role, port?: string, desc?: string, project = '') {
    const id = serviceID(serviceKey(project, key))
    const item = add({
      id,
      kind: 'service',
      parent: root.id,
      role,
      name: sample ? labels[role] || key : project ? project + ' · ' + key : key,
      children: [],
      info: sample ? details[role] || key : desc || key,
      port: sample ? defaultPorts[role] : port,
      count: 0,
    })
    if (port && !item.port) item.port = port
    services.set(serviceKey(project, key), item)
    return item
  }
  const projects = composeProjects(inputs, warnings, roleOf)
  const { config, project } = projects
  const contexts = new Map<string, Set<Item>>()
  for (const { first, role, port, detail, definitions } of projects.services) {
    const srv = service(first.name, role, port, detail, dirname(first.path))
    srv.file = first.path
    srv.span = { start: first.line, end: first.end }
    srv.lang = 'YAML'
    for (const c of definitions) {
      if (c.dir) {
        if (!contexts.has(c.dir)) contexts.set(c.dir, new Set())
        contexts.get(c.dir)!.add(srv)
      }
      // A service without a build context still has a real definition to zoom into.
      // The alias keeps its parent file's path and original line numbers.
      const section = add({
        id: composeID(c),
        name: basename(c.path),
        parent: srv.id,
        kind: 'file',
        role: srv.role,
        children: [],
        count: 1,
        info: 'Compose service · ' + c.name,
        lang: 'YAML',
        file: c.path,
        span: { start: c.line, end: c.end },
      })
      if (section.parent === srv.id) srv.count++
    }
  }
  for (const [dir, matches] of contexts) if (matches.size === 1) byDir.set(dir, [...matches][0])
  const analysis = new Map<string, Facts>()
  const symbols = new Map<string, Item[]>()
  const tables = new Map<string, Item[]>()
  const http = new HttpIndex()
  const proxies = new Map<string, ProxyIndex>()
  const addresses: { owner: string; file: string; line: number }[] = []
  const queries: Query[] = []
  const events: EventBinding[] = []
  const dirs = [...byDir].sort(([a], [b]) => b.length - a.length)
  for (const input of inputs) {
    const { path } = input
    if (!path || files.has(path)) continue
    const text = input.text.replaceAll('\r\n', '\n')
    files.set(path, text)
    if (
      input.external ||
      /\.(?:conf|nginx)$/i.test(path) ||
      /nginx|sites-enabled|sites-available/i.test(path)
    ) {
      const scope = project(path)
      if (!proxies.has(scope)) proxies.set(scope, new ProxyIndex())
      proxies.get(scope)!.add(path, text)
    }
    const parts = path.split('/'),
      name = parts.pop()!,
      top = parts[0]
    const role = roleOf(top || '')
    const key = config.some((c) => c.path === input.path) ? undefined : configService(input)
    const mapping = dirs.find(
      ([dir, item]) => path.startsWith(dir + '/') && project(path) === dirname(item.file!),
    )
    let parent = root,
      prefix = ''
    if (mapping) {
      parent = mapping[1]
      prefix = mapping[0]
      parts.splice(0, prefix.split('/').length)
    } else if (
      top &&
      !project(path) &&
      (role !== 'normal' || services.has(top.toLowerCase())) &&
      !input.external
    ) {
      parent = services.get(top.toLowerCase()) || service(top, role)
      prefix = parts.shift()!
    } else if (
      key &&
      (!top ||
        input.external ||
        ['config', 'conf', 'infra', 'deploy', 'systemd', 'etc'].includes(top.toLowerCase()))
    ) {
      const r = roleOf(key)
      parent =
        services.get(serviceKey(project(path), key)) ||
        service(
          key,
          r === 'normal' ? 'config' : r,
          portFrom(input),
          name.endsWith('.service') ? 'systemd unit' : 'Service configuration',
          project(path),
        )
      parts.splice(0)
    }
    if (parent !== root && !parent.port) parent.port = portFrom(input)
    for (const segment of parts) {
      prefix = prefix ? prefix + '/' + segment : segment
      parent = add({
        id: folderID(prefix),
        parent: parent.id,
        name: segment,
        role: parent.role,
        kind: 'folder',
        count: 0,
        children: [],
        info: prefix,
      })
    }
    const lang = language(path)
    const file = add({
      id: fileID(path),
      name,
      parent: parent.id,
      kind: 'file',
      role: parent.role,
      children: [],
      count: 1,
      info: lang,
      lang,
      file: path,
    })
    for (let p = parent; p; p = items.get(p.parent!)!) p.count++
    try {
      const facts = analyzeFile(path, text)
      analysis.set(path, facts)
      const syms: Item[] = []
      symbols.set(path, syms)
      for (const d of facts.defs) {
        const base = symbolID(path, d.name)
        const id = items.has(base) ? base + ':' + d.start : base
        const item = add({
          id,
          name: d.name,
          kind: 'symbol',
          parent: file.id,
          role: file.role,
          children: [],
          count: 0,
          lang,
          file: path,
          span: { start: d.start, end: d.end },
          symbolType: d.type,
          info: d.detail,
        })
        syms.push(item)
        if (d.type === 'table' || d.type === 'view') {
          for (const key of new Set([d.name, d.qualified || d.name])) {
            const name = key.toLowerCase()
            if (!tables.has(name)) tables.set(name, [])
            tables.get(name)!.push(item)
          }
        }
      }
    } catch {
      warnings.push('Could not extract symbols from ' + path)
    }
  }
  const sortRank = (item: Item) =>
    item.kind === 'service' ? rank.indexOf(item.role) : item.kind === 'folder' ? 20 : 30
  for (const item of items.values()) {
    if (item.kind === 'file') continue
    item.children.sort((a, b) => {
      const x = items.get(a)!,
        y = items.get(b)!
      if (sample && a.startsWith('dir:web/') && b.startsWith('dir:web/'))
        return cmp.compare(y.name, x.name)
      return sortRank(x) - sortRank(y) || cmp.compare(x.name, y.name)
    })
  }
  // Wide directories otherwise collapse into thousands of sub-pixel rows.
  // Ranges are explicitly visual groups. File ids retain their real paths.
  for (const item of [...items.values()]) {
    if (item.kind === 'file' || item.children.length <= 52) continue
    const original = item.children
    const keep = original.filter((id) => items.get(id)!.kind === 'service')
    const groupable =
      keep.length > 20 ? original : original.filter((id) => items.get(id)!.kind !== 'service')
    item.children = keep.length > 20 ? [] : keep
    const span = groupable.length > 1800 ? 64 : groupable.length > 480 ? 40 : 24
    const allFiles = groupable.every((id) => items.get(id)!.kind === 'file')
    for (let i = 0; i < groupable.length; i += span) {
      const batch = groupable.slice(i, i + span)
      const first = items.get(batch[0])!,
        last = items.get(batch[batch.length - 1])!
      const group = add({
        id: 'range:' + item.id + ':' + i,
        parent: item.id,
        kind: 'group',
        role: item.role,
        name: (allFiles ? 'Files ' : 'Items ') + (i + 1) + '–' + (i + batch.length),
        children: batch,
        info: 'Visual range · ' + first.name + ' → ' + last.name,
        count: batch.reduce((n, id) => n + items.get(id)!.count, 0),
      })
      for (const id of batch) items.get(id)!.parent = group.id
    }
  }
  const sources: Sources = new Map()
  for (const [path, facts] of analysis)
    sources.set(path, new SourceFile(model, path, facts, symbols.get(path)!))
  const apps = new Applications(sources, projects)
  const seen = new Set<string>()
  function link(
    from: Item,
    to: Item | undefined,
    kind: Link['kind'],
    label: string,
    path: string,
    line: number,
    note?: string,
    supporting?: Proof[],
    condition?: string,
  ) {
    if (!to || from.id === to.id) return
    const id = [from.id, to.id, kind, label, path, line, condition].join('\t')
    if (seen.has(id)) return
    seen.add(id)
    links.push({
      from: from.id,
      to: to.id,
      kind,
      label,
      evidence: { file: path, line },
      note,
      supporting,
      condition,
    })
  }
  for (const c of config) {
    const node = items.get(composeID(c))!
    for (const dep of c.dependencies)
      link(
        node,
        services.get(serviceKey(dirname(c.path), dep.name)),
        'configured',
        'depends_on',
        c.path,
        dep.line,
        'Compose dependency',
        dep.line === c.line ? undefined : [{ file: c.path, line: c.line, label: 'Dependent service' }],
      )
  }
  // Opening a Python package directly removes its folder name from the
  // selected paths. Only restore an absolute import of that exact package.
  const rootPackage =
    files.has('__init__.py') &&
    /^[A-Za-z_]\w*$/.test(title) &&
    !files.has(title + '/__init__.py') &&
    !files.has(title + '.py')
      ? title
      : undefined
  function resolve(base: string, python: boolean) {
    const names = python
      ? base
        ? [base, base + '.py', base + '/__init__.py']
        : ['__init__.py']
      : [
          base,
          ...['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'json', 'mts', 'cts'].flatMap(
            (e) => [base + '.' + e, base + '/index.' + e],
          ),
        ]
    if (!python && base.endsWith('.js'))
      names.push(base.slice(0, -3) + '.ts', base.slice(0, -3) + '.tsx')
    return names.find((k) => files.has(k))
  }
  const common = commonModules(sources, (path, spec) =>
    resolve(absoluteImport(path, spec, false), false),
  )
  const findSymbol = (path: string, name: string) => {
    const matches = symbols.get(path)?.filter((s) => s.name === name)
    return matches?.length === 1 ? matches[0] : undefined
  }
  const inScope = (path: string) =>
    [...services.values()].filter((s) => (s.file ? project(s.file) : '') === project(path))
  const serviceFor = (key: string, port: string, path: string) => {
    const known = services.get(serviceKey(project(path), key))
    if (known) return known
    if (!port || !['localhost', '127.0.0.1', '0.0.0.0', '::1'].includes(key)) return
    const matches = inScope(path).filter((s) => s.port === port)
    if (matches.length === 1) return matches[0]
  }
  const serviceByRole = (role: Role, path: string) => {
    const matches = inScope(path).filter((s) => s.role === role)
    return matches.length === 1 ? matches[0] : undefined
  }
  for (const [path, facts] of analysis) {
    const file = items.get(fileID(path))!,
      python = file.lang === 'Python'
    const top = ancestors(model, file.id)[1]
    const source = sources.get(path)!
    const owner = (line: number) => source.owner(line)
    if (file.lang === 'systemd') {
      const lines = files.get(path)!.split('\n')
      const commands = new Map(
        starts(path, files.get(path)!).map((start) => [start.refs[0].line, start]),
      )
      lines.forEach((line, i) => {
        const m = line.match(/^\s*(Requires|Wants|After|Before|BindsTo|PartOf)\s*=\s*(.+)/i)
        if (m)
          for (const unit of m[2].trim().split(/\s+/)) {
            const name = unit.replace(/\.service$/, '').toLowerCase()
            const other = services.get(serviceKey(project(path), name))
            if (other && other !== top)
              link(file, other, 'configured', m[1], path, i + 1, 'systemd unit relationship')
          }
        const start = commands.get(i + 1)
        if (!start) return
        const { command, cwd: working } = start
        const args = command.trim().split(/\s+/)
        // A service's deployed absolute path may contain the checkout under
        // a different prefix. Prefer explicit working-directory suffixes.
        const appDir = command.match(/(?:--chdir|--app-dir)(?:\s+|=)["']?([^'"\s]+)/)?.[1]
        const base = appDir?.startsWith('/') ? appDir : [working, appDir].filter(Boolean).join('/')
        const locateEntry = (spec: string, python: boolean) => {
          const dir = spec.startsWith('/') ? '' : base
          const segments = normalize(dir + '/' + spec).split('/')
          while (segments.length) {
            const name = segments.join('/')
            const match = python ? resolve(name, true) : files.has(name) ? name : undefined
            if (match) return match
            // Only trim deployment directories, never truncate a module name.
            if (python && segments.length <= spec.split('/').length) break
            segments.shift()
          }
        }
        for (let n = 0; n < args.length; n++) {
          const token = args[n].replace(/^["']|["']$/g, '')
          let target: string | undefined
          if (/^[\w.]+:\w+$/.test(token) || args[n - 1] === '-m') {
            target = locateEntry(token.split(':')[0].replaceAll('.', '/'), true)
          } else if (/\.(?:py|c?js|mjs|ts|sh)$/.test(token)) {
            target = locateEntry(token, false)
          }
          if (target) {
            link(
              file,
              items.get(fileID(target)),
              'configured',
              'ExecStart',
              path,
              i + 1,
              'Entry point named by the service unit',
              start.refs.slice(1),
            )
            break
          }
        }
      })
    }
    // Absolute imports can be rooted in a subproject (e.g. backend/app,
    // frontend/src). Search from the nearest container out, not by basename.
    const localRoots: string[] = []
    let scope = dirname(path)
    while (scope) {
      localRoots.push(scope + '/')
      scope = dirname(scope)
    }
    localRoots.push('')
    const bindings = source.bindings
    for (const imp of facts.imports) {
      const base = absoluteImport(path, imp.spec, python)
      if (!base && !python) continue
      const local = imp.spec.startsWith('.')
      const alias = /^[@~]\//.test(imp.spec)
      const bases = local
        ? [base]
        : python
          ? localRoots.flatMap((r) => [r + base, r + 'src/' + base])
          : alias
            ? localRoots.flatMap((r) => [r + base, r + base.slice(4)])
            : [base]
      if (
        python &&
        !local &&
        rootPackage &&
        (base === rootPackage || base.startsWith(rootPackage + '/'))
      )
        bases.push(base.slice(rootPackage.length + 1))
      const locate = (extra = '') => {
        for (const b of bases) {
          const found = resolve(b + (extra && b ? '/' : '') + extra, python)
          if (found) return found
        }
      }
      const target = locate()
      if (target) link(file, items.get(fileID(target)), 'imports', 'imports', path, imp.line)
      for (const b of imp.bindings) {
        if (imp.reexport) {
          if (target) source.reexports.set(b.local, { target, name: b.name, line: imp.line })
          continue
        }
        const child = python && b.name !== '*' ? locate(b.name) : undefined
        if (child) {
          link(file, items.get(fileID(child)), 'imports', 'imports', path, imp.line)
          source.bindImport(b.local, { target: child, name: '*', line: imp.line })
        } else if (target)
          source.bindImport(b.local, { target, name: b.name, line: imp.line, common: imp.common })
      }
    }
    for (const trig of facts.triggers) {
      const bound = bindings.get(trig.handler)
      const target = bound ? findSymbol(bound.target, bound.name) : source.local(trig.handler, trig.line)
      if (target)
        events.push({
          owner: owner(trig.line),
          target,
          event: trig.event,
          label: trig.label,
          file: path,
          line: trig.line,
          importLine: bound?.line,
        })
    }
    if (!python)
      for (const ref of facts.calls) {
        const [first, method] = ref.name.split('.'),
          bound = bindings.get(first)
        const member =
          method && bound && bound.name !== '*' && sources.get(bound.target)?.facts.objectMethods
            ? sources.get(bound.target)?.symbol(bound.name + '.' + method)
            : undefined
        if (
          (bound?.common || member) &&
          source
            .all('CallExpression')
            .some(
              (n) =>
                source.line(n) === ref.line &&
                source.read(n.firstChild) === ref.name &&
                shadowed(source, n, first),
            )
        )
          continue
        if (member && bound) {
          link(owner(ref.line), member, 'calls', 'calls', path, ref.line, undefined, [
            source.proof(bound.line, 'Object import'),
          ])
          continue
        }
        if (bound?.common) {
          if (ref.name.split('.').length > 2 || (method && bound.name !== 'default')) continue
          const matches = common(bound.target, method || bound.name)
          for (const match of matches)
            link(
              owner(ref.line),
              match.item,
              'calls',
              'calls',
              path,
              ref.line,
              match.condition ? 'Conditional module · ' + match.condition : undefined,
              [source.proof(bound.line, 'CommonJS import'), ...match.refs],
              match.condition,
            )
          continue
        }
        const target = bound?.target || path
        if (method && !bound && !['this', 'self'].includes(first)) continue
        const local = method || (!bound || bound.name === 'default' ? first : bound.name)
        const to =
          (!bound ? source.local(local, ref.line) : findSymbol(target, local)) ||
          (bound?.name === 'default' ? items.get(fileID(target)) : undefined)
        link(
          owner(ref.line),
          to,
          ref.render ? 'renders' : 'calls',
          ref.render ? 'renders' : 'calls',
          path,
          ref.line,
          undefined,
          bound ? [{ file: path, line: bound.line, label: 'Imported binding' }] : undefined,
        )
      }
    for (const req of facts.requests) http.clients.push({ path, req, from: owner(req.line) })
    for (const e of facts.endpoints) {
      const proxy = e.kind === 'proxy' || e.kind === 'upstream'
      const role = e.kind.startsWith('postgres')
        ? 'postgres'
        : e.kind.startsWith('redis')
          ? 'redis'
          : undefined
      if (role === 'postgres' || e.kind === 'mysql')
        addresses.push({ owner: owner(e.line).id, file: path, line: e.line })
      const service =
        serviceFor(e.host, e.port, path) ||
        (role && ['127.0.0.1', 'localhost'].includes(e.host) ? serviceByRole(role, path) : undefined)
      if (!service || service === top || (role && e.port && service.port && service.port !== e.port))
        continue
      const target =
        service.children
          .map((k) => items.get(k)!)
          .find((c) => c.name === 'redis.conf' || c.name === 'postgresql.conf') || service
      link(
        owner(e.line),
        target,
        proxy ? 'proxy' : 'configured',
        proxy
          ? 'Proxy'
          : role === 'postgres'
            ? 'PostgreSQL'
            : role === 'redis'
              ? 'Redis'
              : e.kind.toUpperCase(),
        path,
        e.line,
        (proxy ? 'Configured upstream ' : 'Configured address ') + e.host + (e.port ? ':' + e.port : ''),
      )
      if (!proxy && role) {
        const binding = files
          .get(path)!
          .split('\n')
          [e.line - 1]?.match(/^\s*(?:(?:const|let|var)\s+)?([$\w]+)\s*=/)?.[1]
        if (binding)
          for (const call of facts.calls) {
            if (call.line > e.line && call.name.startsWith(binding + '.'))
              link(
                owner(call.line),
                target,
                'uses',
                call.name,
                path,
                call.line,
                'Client configured on line ' + e.line,
                [{ file: path, line: e.line, label: 'Client configuration' }],
              )
          }
      }
    }
  }
  for (const f of sources.values()) {
    resolveRouterPrefixes(sources, f)
    http.addFile(f.path, f.facts, f.symbols, f.file, f.bindings, findSymbol, common)
  }
  templateEvents(sources, events, link)
  for (const client of generatedClients(sources)) {
    http.clients.push(client)
    for (const call of client.via || []) {
      const site = call.evidence!
      link(
        items.get(call.from)!,
        items.get(call.to),
        'calls',
        'calls',
        site.file,
        site.line,
        undefined,
        call.supporting,
      )
    }
  }
  const wiring = wirePython(sources, apps, http)
  wireFlask(sources, apps, http, wiring.entries)
  const python = pythonCalls(sources, wiring.mounts)
  for (const { from, target, file, node, refs, injected } of python.edges)
    link(
      from,
      target,
      'calls',
      injected ? 'injected' : 'calls',
      file.path,
      file.line(node),
      undefined,
      refs.length ? refs : undefined,
    )
  catalogLinks(sources, link)
  goLinks(sources, link)
  const rust = rustLinks(sources, link)
  const java = javaLinks(sources, apps, link)
  const drizzle = drizzleMappings(sources)
  const embedded = collectSchemas(sources, wiring.schemas).concat(drizzle.schemas, java.schemas, rust)
  const schemaItems = new Map<Schema, Item>()
  const sourceRefs = new Map<string, Proof[]>()
  const sourceSchema = new Map<Item, Schema>()
  for (const schema of embedded) {
    const { file: f, def: d } = schema
    const base = symbolID(f.path, d.name)
    const id = items.has(base) ? base + ':table:' + d.start : base
    const item = add({
      id,
      name: d.name,
      kind: 'symbol',
      parent: f.file.id,
      role: f.file.role,
      children: [],
      count: 0,
      lang: f.file.lang,
      file: f.path,
      span: { start: d.start, end: d.end },
      symbolType: d.type,
      info: d.detail,
    })
    schemaItems.set(schema, item)
    sourceRefs.set(id, schema.refs)
    sourceSchema.set(item, schema)
    for (const key of new Set([d.name, d.qualified || d.name])) {
      const name = key.toLowerCase()
      if (!tables.has(name)) tables.set(name, [])
      tables.get(name)!.push(item)
    }
  }
  function database(
    f: SourceFile,
    query: Query['query'],
    mapped?: Schema,
    refs: Proof[] = [],
    gap?: string,
  ) {
    const from = f.owner(query.executeLine)
    const candidates = mapped
      ? [schemaItems.get(mapped)!]
      : apps
          .local(f.path, tables.get(query.name.toLowerCase()) || [], (s) => s.file!)
          .filter((s) => testFile(f.path) || !testFile(s.file!))
    const sameConnection =
      candidates.length > 1
        ? localConnection(
            f,
            query,
            candidates.flatMap((c) => sourceSchema.get(c) || []),
          )
        : undefined
    const target = sameConnection
      ? schemaItems.get(sameConnection.table)
      : candidates.length === 1
        ? candidates[0]
        : undefined
    if (sameConnection) refs = [...refs, sameConnection.ref]
    const dep = python.dependencies.get(from.id)?.get(query.executor.split('.')[0]) || []
    queries.push({
      owner: from,
      file: f.path,
      query,
      target,
      candidates,
      orm: mapped ? mapped.mapper || 'SQLAlchemy' : undefined,
      gap,
      refs: [...refs, ...dep],
      schemaRefs: target ? sourceRefs.get(target.id) : undefined,
    })
    link(
      from,
      target,
      'uses',
      'SQL',
      f.path,
      query.line,
      mapped ? 'Mapped ' + (mapped.mapper || 'SQLAlchemy') + ' model' : 'Table name matched in SQL',
      [
        ...(query.line !== query.executeLine ? [f.proof(query.executeLine, 'Database call')] : []),
        ...refs,
        ...dep,
      ],
    )
  }
  for (const f of sources.values())
    for (const query of f.facts.sql) database(f, query, undefined, query.refs)
  for (const q of mappedQueries(sources, embedded).concat(drizzle.queries, java.queries))
    database(q.file, q.query, q.table, q.refs, q.gap)
  model.journeys = request.skipJourneys
    ? []
    : inferJourneys(
        model,
        http,
        proxies,
        queries,
        events,
        addresses,
        apps,
        sources,
        wiring.mounts,
        (client, endpoint, label, refs) => {
          link(
            client.from,
            endpoint.owner,
            'request',
            label,
            client.path,
            client.req.line,
            'Matched HTTP method and path',
            refs,
          )
        },
        request.journeyLimit,
      )
  if (!sample && !request.paths) model.paths = traceRequests(model)
  return model
}

// Keep the compact Pathway format for existing consumers. Each path
// represents a single branch. All branches and line references live on Journey.
export function traceRequests(model: Model): Pathway[] {
  const traces: Pathway[] = []
  const names = new Set<string>()
  for (const journey of model.journeys) {
    const key = (journey.application ? journey.application + ' · ' : '') + journey.name
    if (!journey.matched || names.has(key)) continue
    const hops = journey.branches[0].hops
    const deployed = hops.some((h) => h.kind === 'service')
    const steps = [...new Set(hops.filter((h) => deployed || h.kind !== 'mount').map((h) => h.node))]
    names.add(key)
    traces.push({
      id: 'route:' + key,
      name: key,
      steps,
      inferred: true,
      color: '#8bcaf2',
    })
    if (traces.length >= 20) break
  }
  return traces
}
