import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import {
  argsOf,
  enclosing,
  resolveSymbol,
  single,
  testFile,
  type Applications,
  type SourceFile,
  type Sources,
} from './source'
import type { HttpIndex } from './http'

export type MountCall = { caller: SourceFile; call: SyntaxNode; target: Item; refs: Proof[] }
export type SchemaUse = { file: SourceFile; expr: SyntaxNode; refs: Proof[] }
export type Entry = { file: SourceFile; app: string; def: SyntaxNode; factory?: Item; refs: Proof[] }

export function namedArgs(f: SourceFile, call: SyntaxNode) {
  const args = argsOf(call)
  const named = new Map<string, SyntaxNode>()
  for (let i = 0; i < args.length - 2; i++)
    if (args[i + 1].name === 'AssignOp') named.set(f.read(args[i]), args[i + 2])
  return named
}

// Constant prefixes and declarative settings defaults are source evidence.
// A settings default does not certify the value in a running deployment.
function prefixValue(files: Sources, f: SourceFile, expr: SyntaxNode) {
  const token = f.read(expr)
  if (!/^\w+(?:\.\w+)?$/.test(token)) return
  const [base, member] = token.split('.')
  const imp = f.bindings.get(base)
  const owner = imp ? files.get(imp.target) : f
  if (!owner || imp?.name === '*') return
  const refs: Proof[] = imp ? [f.proof(imp.line, 'Prefix import')] : []
  const name = imp?.name || base
  const vars = owner.all('AssignStatement')
  const assign = single(
    vars.filter((a) => a.parent?.name === 'Script' && owner.read(a.firstChild) === name),
  )
  if (!assign) return
  let field = assign
  if (member) {
    const ctor = assign.getChild('AssignOp')?.nextSibling
    if (ctor?.name !== 'CallExpression' || argsOf(ctor).length) return
    const cls = single(
      owner
        .all('ClassDefinition')
        .filter((c) => owner.read(c.getChild('VariableName')) === owner.read(ctor.firstChild)),
    )
    if (!cls || !argsOf(cls).some((x) => /(?:^|\.)BaseSettings$/.test(owner.read(x)))) return
    if (vars.some((v) => owner.read(v.firstChild) === name + '.' + member)) return
    const def = single(
      cls
        .getChild('Body')
        ?.getChildren('AssignStatement')
        .filter((v) => owner.read(v.firstChild) === member) || [],
    )
    if (!def) return
    field = def
    refs.push(owner.proof(assign, 'Settings instance'))
  }
  const value = owner
    .read(field.getChild('AssignOp')?.nextSibling)
    .match(/^["']((?:\/[\w/-]*)?)["']$/)?.[1]
  if (value === undefined) return
  refs.push(owner.proof(field, member ? 'Default router prefix' : 'Router prefix constant'))
  return { value: value.replace(/\/$/, ''), refs }
}
export function resolveRouterPrefixes(files: Sources, f: SourceFile) {
  if (!f.path.endsWith('.py')) return
  const facts = f.facts
  if (!facts.mounts.some((m) => m.prefix === null) && ![...facts.prefixes.values()].includes(null))
    return
  for (const call of f.all('CallExpression')) {
    const name = f.read(call.firstChild)
    const mount = name.endsWith('.include_router')
      ? single(facts.mounts.filter((m) => m.line === f.line(call) && m.prefix === null))
      : undefined
    const router = /(?:^|\.)APIRouter$/.test(name) ? f.read(call.parent?.firstChild) : ''
    if (!mount && (!router || facts.prefixes.get(router) !== null)) continue
    const expr = namedArgs(f, call).get('prefix')
    if (!expr) continue
    const resolved = prefixValue(files, f, expr)
    if (!resolved) continue
    if (mount) {
      mount.prefix = resolved.value
      mount.refs = resolved.refs
    } else {
      facts.prefixes.set(router, resolved.value)
      facts.prefixRefs ??= new Map()
      facts.prefixRefs.set(router, resolved.refs)
    }
  }
}

function registryLoop(f: SourceFile, n: SyntaxNode, receiver: string) {
  const loop = enclosing(n, 'ForStatement')
  if (!loop || !receiver) return
  const variable = loop.getChild('VariableName')
  if (f.read(variable) !== receiver) return
  return f.read(loop.getChild('in')?.nextSibling)
}

function starts(files: Sources) {
  const results = new Map<string, Proof[]>()
  for (const f of files.values()) {
    if (testFile(f.path) || !f.path.endsWith('.py') || !f.text.includes('uvicorn')) continue
    for (const n of f.all('String')) {
      const spec = f.read(n).match(/^["']([\w.]+):(\w+)["']$/)
      if (!spec) continue
      const call = enclosing(n, 'CallExpression')
      if (!call || !/(?:\buvicorn\.run\s*\(|["']uvicorn["']\s*,)/.test(f.read(call))) continue
      const path = spec[1].replaceAll('.', '/') + '.py'
      const imported =
        files.get(path) || single([...files.values()].filter((m) => m.path.endsWith('/' + path)))
      if (!imported) continue
      const key = imported.path + ':' + spec[2]
      results.set(key, [...(results.get(key) || []), f.proof(n, 'Uvicorn entry point')])
    }
  }
  return results
}

// Connect local application factories, imported registration functions, and
// catalogs consumed by a registration loop. A module exporting "mount" alone
// is never sufficient evidence that a router has been installed.
export function wirePython(files: Sources, apps: Applications, http: HttpIndex) {
  const entries: Entry[] = [],
    mounts: MountCall[] = [],
    schemas: SchemaUse[] = []
  const launches = starts(files)
  const python = [...files.values()].filter((f) => f.path.endsWith('.py') && !testFile(f.path))
  for (const f of python) {
    for (const n of f.all('CallExpression')) {
      if (!/^(?:(?:fastapi|flask)\.)?(?:FastAPI|Flask)$/.test(f.read(n.firstChild))) continue
      const stmt = n.parent
      if (stmt?.name !== 'AssignStatement') continue
      const app = f.read(stmt.getChild('VariableName'))
      if (!app) continue
      const fn = enclosing(n, 'FunctionDefinition')
      const factory = fn ? f.context(n) : undefined
      const refs = [f.proof(stmt, 'Application definition')]
      if (fn) refs.unshift(f.proof(fn, 'Application factory'))
      const launch = single(launches.get(f.path + ':' + (factory?.name || app)) || [])
      if (launch) refs.push(launch)
      entries.push({ file: f, app, def: stmt, factory, refs })
      http.application(f.path, app, refs)
    }
    for (const r of f.facts.routes) {
      const route = f.owner(r.line)
      const outer = f.symbols.find(
        (s) =>
          s.id !== route.id &&
          s.symbolType === 'function' &&
          s.span!.start < r.line &&
          s.span!.end >= r.line,
      )
      if (outer && r.router) http.expectMount(f.path, r.router)
    }
  }
  for (const f of python) {
    if (!entries.some((e) => apps.of(e.file.path) === apps.of(f.path))) continue
    for (const variable of f.facts.prefixes.keys()) http.expectMount(f.path, variable)
  }
  // Catalog constructors store callable references and optional SQL strings.
  // Require a path back to a consumer of that exact catalog.
  for (const entry of entries) {
    const { file: f, app } = entry
    const local = python.filter((g) => apps.of(g.path) === apps.of(f.path))
    const within = (n: SyntaxNode) =>
      entry.factory ? f.context(n).id === entry.factory.id : !enclosing(n, 'FunctionDefinition')
    for (const call of f.all('CallExpression')) {
      if (!within(call) || f.read(argsOf(call)[0]) !== app) continue
      const callee = f.read(call.firstChild)
      const [receiver, field] = callee.split('.')
      const collection = registryLoop(f, call, receiver)
      const register = (target: Item | undefined, extra: Proof[]) => {
        if (!target?.file || !target.span || target.symbolType !== 'function') return
        const g = files.get(target.file)!
        const fn = g.all('FunctionDefinition').find((fn) => g.line(fn) === target.span!.start)
        const param = fn?.getChild('ParamList')?.getChild('VariableName')
        if (!fn || !param) return
        const variable = g.read(param)
        const route = g.facts.routes.some(
          (r) => r.router === variable && r.line > target.span!.start && r.line <= target.span!.end,
        )
        if (!route && !g.facts.mounts.some((m) => m.parent === variable)) return
        const refs = [f.proof(call, 'Router mount'), ...extra, g.proof(fn, 'Registration function')]
        http.mounted(g.path, variable, f.path, app, refs)
        mounts.push({ caller: f, call, target, refs })
      }
      if (!collection || !field) {
        const imp = f.bindings.get(receiver)
        register(resolveSymbol(files, f, callee), imp ? [f.proof(imp.line, 'Router import')] : [])
        continue
      }
      const [instance, property] = collection.split('.')
      const catalogs = new Map<string, { refs: Proof[]; execute?: { site: Proof; field: string } }>()
      function record(
        source: SourceFile,
        node: SyntaxNode,
        refs: Proof[],
        execute?: { site: Proof; field: string },
      ) {
        const target = resolveSymbol(files, source, source.read(node.firstChild))
        if (target?.symbolType === 'function')
          catalogs.set(target.id, { refs: [...refs, source.proof(node, 'Registry source')], execute })
      }
      if (!property) {
        for (const n of f.all('CallExpression')) {
          const stmt = enclosing(n, 'AssignStatement')
          if (stmt && f.read(stmt.firstChild) === instance) record(f, n, [])
          if (collection === f.read(n)) record(f, n, [])
        }
      } else {
        // instance = Store(...), followed by self.features = catalog()
        for (const n of f.all('CallExpression')) {
          const stmt = enclosing(n, 'AssignStatement')
          if (!within(n) || !stmt || f.read(stmt.firstChild) !== instance) continue
          const cls = resolveSymbol(files, f, f.read(n.firstChild))
          if (!cls?.file || cls.symbolType !== 'class') continue
          const storage = files.get(cls.file)!
          const members = storage
            .all('CallExpression')
            .filter((c) => storage.line(c) > cls.span!.start && storage.line(c) <= cls.span!.end)
          const execute = members.flatMap((c) => {
            if (!/\.(?:executescript|execute)$/.test(storage.read(c.firstChild))) return []
            const [v, key] = storage.read(argsOf(c)[0]).split('.')
            if (!key || registryLoop(storage, c, v) !== 'self.' + property) return []
            return [{ site: storage.proof(c, 'Execute registered schema'), field: key }]
          })
          for (const candidate of members) {
            const assign = enclosing(candidate, 'AssignStatement')
            if (assign && storage.read(assign.firstChild) === 'self.' + property)
              record(storage, candidate, [f.proof(n, 'Registry owner')], single(execute))
          }
        }
      }
      for (const g of local) {
        if (!g.text.includes(field)) continue
        for (const record of g.all('CallExpression')) {
          const catalog = catalogs.get(g.context(record).id)
          if (!catalog) continue
          const named = namedArgs(g, record)
          const value = named.get(field)
          if (value) {
            const name = g.read(value)
            const imp = g.bindings.get(name.split('.')[0])
            register(resolveSymbol(files, g, name), [
              ...catalog.refs,
              g.proof(value, 'Registered callback'),
              ...(imp ? [g.proof(imp.line, 'Callback import')] : []),
            ])
          }
          if (catalog.execute) {
            const expr = named.get(catalog.execute.field)
            if (expr)
              schemas.push({
                file: g,
                expr,
                refs: [g.proof(expr, 'Registered schema'), catalog.execute.site],
              })
          }
        }
      }
    }
  }
  bindTestClients(files, http, entries)
  return { entries, mounts, schemas }
}

// A project's own pytest client can disambiguate routes from sibling examples
// and from framework tests declaring catch-all handlers in the same checkout.
function bindTestClients(files: Sources, http: HttpIndex, entries: Entry[]) {
  if (!entries.some((e) => e.factory)) return
  for (const f of files.values()) {
    if (!/(?:^|\/)tests\/conftest\.py$/.test(f.path) || !f.text.includes('test_client')) continue
    const fixture = (fn?: SyntaxNode) =>
      fn?.parent?.name === 'DecoratedStatement' &&
      fn.parent.getChildren('Decorator').some((a) => /^@pytest\.fixture\b/.test(f.read(a)))
    const bindings = f.all('CallExpression').flatMap((c) => {
      if (f.read(c.firstChild) !== 'app.test_client' || c.parent?.name !== 'ReturnStatement') return []
      const fn = enclosing(c, 'FunctionDefinition')
      if (
        !fn ||
        !fixture(fn) ||
        !fn
          .getChild('ParamList')
          ?.getChildren('VariableName')
          .some((n) => f.read(n) === 'app')
      )
        return []
      const name = f.read(fn.getChild('VariableName'))
      return name ? [{ name, call: c }] : []
    })
    if (!bindings.length) continue
    const source = single(
      f.all('CallExpression').flatMap((c) => {
        const fn = enclosing(c, 'FunctionDefinition')
        if (
          !fixture(fn) ||
          f.read(fn?.getChild('VariableName')) !== 'app' ||
          c.parent?.name !== 'AssignStatement' ||
          f.read(c.parent.firstChild) !== 'app'
        )
          return []
        const name = f.read(c.firstChild)
        const symbol = resolveSymbol(files, f, name)
        const entry = symbol && single(entries.filter((e) => e.factory?.id === symbol.id))
        if (!entry) return []
        const imp = f.bindings.get(name.split('.')[0])
        return [
          {
            entry,
            refs: [
              f.proof(c, 'Test application factory'),
              ...(imp ? [f.proof(imp.line, 'Factory import')] : []),
            ],
          },
        ]
      }),
    )
    if (!source) continue
    const dir = f.path.slice(0, -'conftest.py'.length)
    for (const client of http.clients) {
      if (!client.path.startsWith(dir) || client.req.offset === undefined) continue
      const file = files.get(client.path)
      const call = file?.all('CallExpression').find((c) => c.from === client.req.offset)
      if (!file || !call) continue
      const name = file.read(call.firstChild).split('.')[0]
      const match = single(bindings.filter((m) => m.name === name))
      const fn = enclosing(call, 'FunctionDefinition')
      if (
        !match ||
        !fn
          ?.getChild('ParamList')
          ?.getChildren('VariableName')
          .some((p) => file.read(p) === name)
      )
        continue
      if (
        file
          .all('AssignStatement')
          .some((a) => a.from > fn.from && a.to < call.from && file.read(a.firstChild) === name)
      )
        continue
      client.fixture = { path: source.entry.file.path, app: source.entry.app }
      client.support = [f.proof(match.call, 'Test client fixture'), ...source.refs]
    }
  }
}
