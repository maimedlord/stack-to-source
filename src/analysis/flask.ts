import type { SyntaxNode } from '@lezer/common'
import type { Proof } from '../model'
import type { Schema } from './database'
import type { HttpIndex } from './http'
import { namedArgs, type Entry } from './wiring'
import {
  argsOf,
  enclosing,
  single,
  testFile,
  type Applications,
  type SourceFile,
  type Sources,
} from './source'

const literal = (f: SourceFile, node?: SyntaxNode) =>
  node ? f.read(node).match(/^["']([^'"\\]*)["']$/)?.[1] : ''
const imported = (f: SourceFile, spec: string, name: string, alias = name) =>
  f.facts.imports.some(
    (i) => i.spec === spec && i.bindings.some((b) => b.local === alias && b.name === name),
  )
function identity(f: SourceFile, token: string) {
  const [head, member, extra] = token.split('.')
  const imp = f.bindings.get(head)
  if (extra || (member && imp?.name !== '*')) return
  return (imp?.target || f.path) + '#' + (member || imp?.name || head)
}
type Blueprint = {
  name: string
  prefix?: string
  proof: Proof
  mounts: { entry: Entry; prefix: string; refs: Proof[] }[]
}
type Endpoint = { file: SourceFile; url: string; refs: Proof[] }
export function wireFlask(files: Sources, apps: Applications, http: HttpIndex, entries: Entry[]) {
  const blueprints = new Map<string, Blueprint>()
  const endpoints = new Map<string, Endpoint[]>()
  for (const f of files.values()) {
    if (!f.path.endsWith('.py') || testFile(f.path) || !imported(f, 'flask', 'Blueprint')) continue
    for (const c of f.all('CallExpression')) {
      if (
        f.read(c.firstChild) !== 'Blueprint' ||
        c.parent?.name !== 'AssignStatement' ||
        c.parent.parent?.name !== 'Script'
      )
        continue
      const name = literal(f, argsOf(c)[0])
      const token = f.read(c.parent.firstChild)
      if (!name || !/^\w+$/.test(token)) continue
      const prefix = literal(f, namedArgs(f, c).get('url_prefix'))
      blueprints.set(f.path + '#' + token, {
        name,
        prefix,
        proof: f.proof(c, 'Flask blueprint'),
        mounts: [],
      })
    }
  }
  if (!blueprints.size) return
  for (const entry of entries) {
    const f = entry.file
    for (const c of f.all('CallExpression')) {
      if (
        f.read(c.firstChild) !== entry.app + '.register_blueprint' ||
        (entry.factory ? f.context(c).id !== entry.factory.id : !!enclosing(c, 'FunctionDefinition'))
      )
        continue
      const token = f.read(argsOf(c)[0])
      const bp = blueprints.get(identity(f, token) || '')
      if (!bp) continue
      const options = namedArgs(f, c)
      const base = options.has('url_prefix') ? literal(f, options.get('url_prefix')) : bp.prefix
      if (
        base === undefined ||
        !/^(?:\/[\w/-]*)?$/.test(base) ||
        options.has('name') ||
        argsOf(c).some((n) => f.read(n) === '**')
      )
        continue
      const imp = f.bindings.get(token.split('.')[0])
      const refs = [f.proof(c, 'Router mount')]
      if (imp) refs.push(f.proof(imp.line, 'Router import'))
      refs.push(bp.proof)
      bp.mounts.push({ entry, prefix: base.replace(/\/$/, ''), refs })
    }
  }
  for (const f of files.values()) {
    if (!f.path.endsWith('.py') || testFile(f.path)) continue
    for (const route of f.facts.routes) {
      if (!route.router) continue
      const bp = blueprints.get(identity(f, route.router) || '')
      if (!bp) continue
      http.expectMount(f.path, route.router)
      const alias = f.bindings.get(route.router)
      for (const { entry, prefix, refs } of bp.mounts) {
        const proofs = alias ? [...refs, f.proof(alias.line, 'Blueprint import')] : refs
        http.mounted(f.path, route.router, entry.file.path, entry.app, proofs, prefix)
        if (route.method !== 'GET' || !route.owner || /[<{}]/.test(route.url)) continue
        const decorator = f
          .all('FunctionDefinition')
          .find((n) => f.line(n) === route.handlerLine)?.parent
        if (
          !decorator ||
          decorator.getChildren('Decorator').some((n) => /\bendpoint\s*=/.test(f.read(n)))
        )
          continue
        const key = bp.name + '.' + route.owner
        const item = {
          file: f,
          url: prefix + route.url,
          refs: [f.proof(route.line, 'Flask endpoint'), bp.proof],
        }
        endpoints.set(key, [...(endpoints.get(key) || []), item])
      }
    }
  }
  // A literal url_for with no route arguments or host overrides can be
  // tied to a single registered endpoint, even across script/template files.
  for (const f of files.values()) {
    if (!f.facts.template || !f.text.includes('url_for')) continue
    for (const call of f.all('CallExpression')) {
      if (!/^(?:window\.)?fetch$/.test(f.read(call.firstChild))) continue
      const arg = single(argsOf(call))
      if (!arg) continue
      const node = arg.name === 'BinaryExpression' ? arg.firstChild : arg
      const value = f
        .read(node)
        .match(/^(["']){{\s*url_for\(\s*['"](\w+\.\w+)['"]\s*\)\s*}}(\?[^'"]*)?\1$/)
      if (
        !value ||
        (arg.name === 'BinaryExpression' && (!value[3] || f.read(node?.nextSibling) !== '+'))
      )
        continue
      const endpoint = single(apps.local(f.path, endpoints.get(value[2]) || [], (e) => e.file.path))
      if (!endpoint) continue
      http.clients.push({
        path: f.path,
        from: f.context(call),
        req: { url: endpoint.url, method: 'GET', browser: true, line: f.line(call), offset: call.from },
        support: [...endpoint.refs],
      })
    }
  }
}

type Extension = { key: string; source: SourceFile; refs: Proof[] }
function extension(
  files: Sources,
  f: SourceFile,
  name: string,
  module: string,
  type: string,
): Extension | undefined {
  const id = identity(f, name)
  if (!id) return
  const [file, token] = id.split('#')
  const source = files.get(file)
  if (!source || !imported(source, module, type)) return
  const init = single(
    source
      .all('AssignStatement')
      .filter((a) => a.parent?.name === 'Script' && source.read(a.firstChild) === token),
  )
  const ctor = init?.getChild('CallExpression')
  if (!ctor || source.read(ctor.firstChild) !== type) return
  const options = namedArgs(source, ctor)
  if (
    options.has('disable_autonaming') ||
    options.has('model_class') ||
    argsOf(ctor).some((n) => source.read(n) === '**')
  )
    return
  const imp = f.bindings.get(name)
  return {
    source,
    key: id,
    refs: [
      source.proof(ctor, type + ' extension'),
      ...(imp ? [f.proof(imp.line, type + ' import')] : []),
    ],
  }
}

// Flask-SQLAlchemy generates a table name for a direct db.Model subclass
// with its own primary key. Exclude abstract, inherited and explicit tables.
export function flaskModels(files: Sources, f: SourceFile) {
  const schemas: Schema[] = []
  if (!f.path.endsWith('.py') || !f.text.includes('.Model')) return schemas
  for (const cls of f.all('ClassDefinition')) {
    const base = single(argsOf(cls).filter((a) => /^\w+\.Model$/.test(f.read(a))))
    if (!base) continue
    const db = f.read(base).split('.')[0]
    const adapter = extension(files, f, db, 'flask_sqlalchemy', 'SQLAlchemy')
    if (!adapter) continue
    const assignments = cls.getChild('Body')?.getChildren('AssignStatement') || []
    if (assignments.some((a) => /^__(?:abstract|tablename|table)__$/.test(f.read(a.firstChild))))
      continue
    const column = assignments.find((a) => {
      const call = a.getChild('AssignOp')?.nextSibling
      if (call?.name !== 'CallExpression' || f.read(namedArgs(f, call).get('primary_key')) !== 'True')
        return false
      const [prefix, member] = f.read(call.firstChild).split('.')
      return (
        (prefix === db && member === 'Column') ||
        (member === 'mapped_column' && imported(f, 'sqlalchemy.orm', '*', prefix)) ||
        (!member && imported(f, 'sqlalchemy.orm', 'mapped_column', prefix))
      )
    })
    const model = f.symbol(f.read(cls.getChild('VariableName')))
    if (!column || !model || model.symbolType !== 'class') continue
    const name = model.name
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
      .toLowerCase()
    schemas.push({
      file: f,
      model,
      mapper: 'Flask-SQLAlchemy',
      extension: adapter.key,
      def: {
        name,
        type: 'table',
        start: f.line(cls),
        end: f.facts.lineAt(cls.to - 1),
        detail: 'Flask-SQLAlchemy · default table name',
      },
      refs: [f.proof(column, 'Primary key for default table name'), ...adapter.refs],
    })
  }
  return schemas
}

export function flaskLookup(files: Sources, f: SourceFile, receiver: string, table: Schema) {
  if (!table.extension) return false
  return extension(files, f, receiver, 'flask_sqlalchemy', 'SQLAlchemy')?.key === table.extension
}

// Trace a WriteOnlyMapped collection only back through a typed relationship,
// the Flask-Login loader and an actual execution against the same extension.
export function flaskCollections(files: Sources, schemas: Schema[]) {
  const mappings: { field: string; table: Schema; refs: Proof[] }[] = []
  for (const user of schemas) {
    if (!user.extension || !user.model) continue
    const f = user.file
    const cls = f.all('ClassDefinition').find((n) => f.line(n) === user.def.start)
    if (!cls) continue
    for (const fn of f.all('FunctionDefinition')) {
      const decorator = fn.parent
        ?.getChildren('Decorator')
        .find((d) => /^@\w+\.user_loader\s*$/.test(f.read(d)))
      if (!decorator) continue
      const manager = extension(
        files,
        f,
        f.read(decorator).trim().slice(1).split('.')[0],
        'flask_login',
        'LoginManager',
      )
      if (!manager || manager.source.path !== user.extension.split('#')[0]) continue
      const load = single(fn.getChild('Body')?.getChildren('ReturnStatement') || [])?.getChild(
        'CallExpression',
      )
      if (!load || f.read(argsOf(load)[0]) !== user.model.name) continue
      const db = f.read(load.firstChild).match(/^(\w+)\.session\.get$/)?.[1]
      if (!db || !flaskLookup(files, f, db, user)) continue
      for (const a of cls.getChild('Body')?.getChildren('AssignStatement') || []) {
        const type = f
          .read(a.getChild('TypeDef'))
          .match(/^:\s*(\w+)\.WriteOnlyMapped\[\s*["']?(\w+)["']?\s*\]$/)
        if (!type || !imported(f, 'sqlalchemy.orm', '*', type[1])) continue
        const relation = a.getChild('AssignOp')?.nextSibling
        if (
          relation?.name !== 'CallExpression' ||
          f.read(relation.firstChild) !== type[1] + '.relationship'
        )
          continue
        const target = single(
          schemas.filter(
            (s) => s.file === f && s.extension === user.extension && s.model?.name === type[2],
          ),
        )
        if (!target) continue
        const name = literal(f, argsOf(relation)[0])
        if (argsOf(relation)[0]?.name === 'String' && name !== type[2]) continue
        mappings.push({
          field: f.read(a.firstChild),
          table: target,
          refs: [
            f.proof(a, 'Collection relationship'),
            f.proof(decorator, 'User loader'),
            f.proof(load, 'Current user model'),
            ...manager.refs,
          ],
        })
      }
    }
  }
  return (f: SourceFile, base: SyntaxNode, receiver: string) => {
    const name = f.read(base.firstChild).match(/^(\w+)\.(\w+)\.select$/)
    const db = receiver.match(/^(\w+)\.session$/)?.[1]
    if (!db || !name || !imported(f, 'flask_login', 'current_user', name[1])) return
    const fn = enclosing(base, 'FunctionDefinition')
    if (
      fn
        ?.getChild('ParamList')
        ?.getChildren('VariableName')
        .some((p) => f.read(p) === name[1]) ||
      f.all('AssignStatement').some((a) => a.from < base.from && f.read(a.firstChild) === name[1])
    )
      return
    return single(mappings.filter((m) => m.field === name[2] && flaskLookup(files, f, db, m.table)))
  }
}
