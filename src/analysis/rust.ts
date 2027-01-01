import type { SyntaxNode } from '@lezer/common'
import { basename, dirname, type Proof } from '../model'
import type { Facts, Define } from './parse'
import type { Linker } from './build'
import { argsOf, enclosing, normalize, single, type Sources, type SourceFile } from './source'
import { queriesIn, schemaIn } from './sql'

type Read = (n?: SyntaxNode | null) => string
const compact = (s: string) => s.replace(/\s+/g, '')
const method = (n: SyntaxNode, read: Read) =>
  n.firstChild?.name === 'FieldExpression' ? read(n.firstChild.lastChild) : ''
function collect(facts: Facts, names: string[]) {
  const out: SyntaxNode[] = []
  facts.tree?.iterate({
    enter(r) {
      if (names.includes(r.name)) out.push(r.node)
    },
  })
  return out
}
function uses(root: SyntaxNode, read: Read, library: string, symbol: string) {
  return root.getChildren('UseDeclaration').find((d) => {
    const name = compact(
      read(d)
        .replace(/^(?:pub\s+)?use\s+/, '')
        .replace(/;$/, ''),
    )
    return (
      name === library + '::' + symbol ||
      (name.startsWith(library + '::{') &&
        name
          .slice(library.length + 3, -1)
          .split(',')
          .includes(symbol))
    )
  })
}

export function rustDeclarations(path: string, text: string, facts: Facts, define: Define) {
  const read: Read = (n) => (n ? text.slice(n.from, n.to) : '')
  const root = facts.tree!.topNode,
    line = (n: SyntaxNode) => facts.lineAt(n.from),
    end = (n: SyntaxNode) => facts.lineAt(n.to - 1)
  const proof = (n: SyntaxNode, label: string): Proof => ({ file: path, line: line(n), label })
  const imports = (lib: string, name: string) => uses(root, read, lib, name)
  const actix = imports('actix_web', 'App')
  const hyper = imports('hyper', 'Method')
  const calls = actix || hyper ? collect(facts, ['CallExpression']) : []
  const entry = (n: SyntaxNode) =>
    read(enclosing(n, 'FunctionItem')?.getChild('BoundIdentifier')) === 'main'
  facts.tree!.iterate({
    enter(ref) {
      if (
        !['FunctionItem', 'StructItem', 'EnumItem', 'TraitItem', 'TypeItem', 'MatchExpression'].includes(
          ref.name,
        )
      )
        return
      const n = ref.node
      if (n.name === 'MatchExpression') {
        if (!hyper || !imports('hyper::service', 'service_fn')) return
        const fn = enclosing(n, 'FunctionItem')
        const name = read(fn?.getChild('BoundIdentifier'))
        const value = compact(read(n.getChild('TupleExpression')))
        const receiver = value.match(/^\((\w+)\.method\(\),\1\.uri\(\)\.path\(\)\)$/)?.[1]
        if (
          !receiver ||
          !fn ||
          !fn
            .getChild('ParamList')
            ?.getChildren('Parameter')
            .some(
              (p) =>
                read(p.getChild('BoundIdentifier')) === receiver &&
                /^Request</.test(compact(read(p.getChild('GenericType')))),
            )
        )
          return
        const register = single(
          calls.filter((c) => {
            if (read(c.firstChild) !== name || !entry(c)) return false
            const closure = enclosing(c, 'ClosureExpression')
            return (
              closure &&
              read(closure.parent?.parent?.firstChild) === 'service_fn' &&
              read(closure.getChild('ParamList')?.getChild('Parameter')?.getChild('BoundIdentifier')) ===
                read(argsOf(c)[0])
            )
          }),
        )
        if (!register) return
        for (const arm of n.getChild('MatchBlock')?.getChildren('MatchArm') || []) {
          const route = read(arm.getChild('TuplePattern')).match(
            /^\(\s*&?Method::(GET|POST|PUT|PATCH|DELETE)\s*,\s*"(\/[^"\\?#]*)"\s*\)$/,
          )
          if (!route || !arm.getChild('Block')) continue
          const owner = route[1] + ' ' + route[2]
          define(owner, 'route', line(arm), end(arm))
          facts.routes.push({
            method: route[1],
            url: route[2],
            line: line(arm),
            owner,
            refs: [
              proof(n, 'Request method and path'),
              proof(register, 'Hyper service callback'),
              proof(hyper, 'HTTP method import'),
            ],
          })
        }
        return
      }
      let name = read(n.getChild('BoundIdentifier') || n.getChild('TypeIdentifier'))
      if (!name) return
      if (n.name !== 'FunctionItem') {
        define(name, n.name === 'StructItem' ? 'class' : 'type', line(n), end(n))
        return
      }
      const impl = enclosing(n, 'ImplItem')
      const type = read(impl?.getChild('TypeIdentifier'))
      if (type) name = type + '::' + name
      const attr = n.parent?.name === 'AttributeItem' ? n.parent.getChild('Attribute') : undefined
      const route =
        attr && read(attr).match(/^#\[(get|post|put|patch|delete)\(\s*"(\/[^"\\?#]*)"\s*\)\]$/)
      if (actix && route && attr && imports('actix_web', route[1])) {
        const service = single(
          calls.filter(
            (c) =>
              method(c, read) === 'service' &&
              read(argsOf(c)[0]) === name &&
              entry(c) &&
              compact(read(c.firstChild)).startsWith('App::new().'),
          ),
        )
        if (service) {
          define(name, 'route', line(attr), end(n))
          facts.routes.push({
            method: route[1].toUpperCase(),
            url: route[2],
            line: line(attr),
            handlerLine: line(n),
            owner: name,
            refs: [proof(service, 'Actix service registration'), proof(actix, 'Actix import')],
          })
          return
        }
      }
      define(name, impl ? 'method' : 'function', line(n), end(n))
    },
  })
}

// A prepared statement is only evidence when its binding reaches a matching,
// awaited query on the same client. Never infer execution from SQL text alone.
function rustStatements(f: SourceFile) {
  const root = f.facts.tree!.topNode
  const pg =
    uses(root, f.read, 'tokio_postgres', 'GenericClient') ||
    uses(root, f.read, 'tokio_postgres', 'Client')
  const mysql =
    uses(root, f.read, 'mysql_async::prelude', '*') ||
    uses(root, f.read, 'mysql_async::prelude', 'Query')
  if (!pg && !mysql) return
  const prepared = new Map<string, { literal: SyntaxNode; call: SyntaxNode; client: string } | null>()
  const calls = f.all('CallExpression')
  for (const n of calls) {
    const action = method(n, f.read)
    if (n.parent?.name !== 'AwaitExpression' || !action) continue
    const arg = argsOf(n)[0]
    if (!arg) continue
    const client = f.read(n.firstChild!.firstChild)
    const block = enclosing(n, 'Block')
    if (!block) continue
    let literal: SyntaxNode | undefined
    let refs: Proof[] = []
    if (pg && action === 'prepare' && arg.name === 'String') {
      const def = enclosing(n, 'LetDeclaration')
      if (!def || def.parent?.from !== block.from || def.getChild('mut')) continue
      const key = block.from + ':' + f.read(def.getChild('BoundIdentifier'))
      prepared.set(key, prepared.has(key) ? null : { literal: arg, call: n, client })
      continue
    }
    if (pg && ['query', 'query_one', 'query_opt', 'execute'].includes(action)) {
      refs.push(f.proof(pg, 'PostgreSQL client'))
      const variable = f.read(arg).match(/^&(\w+)$/)?.[1]
      if (variable) {
        const def = prepared.get(block.from + ':' + variable)
        if (
          !def ||
          def.client !== client ||
          block
            .getChildren('LetDeclaration')
            .some(
              (d) =>
                d.from > def.call.to &&
                d.to < n.from &&
                [variable, client].includes(f.read(d.getChild('BoundIdentifier'))),
            )
        )
          continue
        literal = def.literal
        refs.push(f.proof(def.call, 'Prepared statement'))
      } else if (arg.name === 'String') literal = arg
    }
    if (mysql && ['map', 'ignore', 'fetch', 'first', 'batch'].includes(action)) {
      const connection = f.read(arg).match(/^&mut\s+(\w+)$/)?.[1]
      if (!connection) continue
      const binding = single(
        block
          .getChildren('LetDeclaration')
          .filter((d) => d.to < n.from && f.read(d.getChild('BoundIdentifier')) === connection),
      )
      if (
        !binding ||
        !calls.some(
          (c) =>
            c.from >= binding.from &&
            c.to <= binding.to &&
            method(c, f.read) === 'get_conn' &&
            c.parent?.name === 'AwaitExpression',
        )
      )
        continue
      let base = n.firstChild?.firstChild
      if (base?.name === 'CallExpression' && method(base, f.read) === 'with')
        base = base.firstChild?.firstChild
      if (base?.name !== 'String') continue
      literal = base
      refs = [f.proof(mysql, 'MySQL query API'), f.proof(binding, 'Database connection')]
    }
    if (!literal) continue
    const executeLine = f.line(n.firstChild!.lastChild!),
      executor = literal.from === n.from ? 'Query.' + action : client + '.' + action
    const raw = f.read(literal)
    for (const q of queriesIn(raw, literal.from, f.facts.lineAt)) {
      f.facts.sql.push({ ...q, executeLine, executor, refs })
    }
    if (/^"\s*CREATE\s+TABLE\s+/i.test(raw)) {
      for (const def of schemaIn(raw.slice(1, -1), (at) => f.facts.lineAt(literal!.from + 1 + at))) {
        f.facts.sql.push({
          name: def.name,
          operation: 'CREATE TABLE',
          executeLine,
          executor,
          line: def.start,
          statementLine: def.start,
          refs,
        })
      }
    }
  }
}

// Resolve direct functions and module-qualified associated functions. A
// same-named method somewhere else in the crate is not a target.
export function rustLinks(files: Sources, link: Linker) {
  const schemas: import('./database').Schema[] = []
  for (const f of files.values()) {
    if (f.file.lang !== 'Rust' || !f.facts.tree) continue
    const dir = dirname(f.path)
    const base = /^(?:mod|main|lib)\.rs$/.test(basename(f.path)) ? dir : f.path.slice(0, -3)
    const modules = new Map<string, { source: SourceFile; ref: Proof }>()
    for (const decl of f.facts.tree.topNode.getChildren('ModItem')) {
      const name = f.read(decl.getChild('BoundIdentifier'))
      if (!name || decl.getChild('DeclarationList')) continue
      const path = normalize(base + '/' + name)
      const source = single(
        [files.get(path + '.rs'), files.get(path + '/mod.rs')].filter((v): v is SourceFile => !!v),
      )
      if (!source) continue
      modules.set(name, { source, ref: f.proof(decl, 'Module declaration') })
      link(f.file, source.file, 'imports', 'mod', f.path, f.line(decl))
    }
    for (const call of f.all('CallExpression')) {
      const token = call.firstChild
      if (!token || !['Identifier', 'ScopedIdentifier'].includes(token.name)) continue
      const parts = f.read(token).split('::')
      if (parts.length > 3) continue
      const mod = parts.length > 1 ? modules.get(parts[0]) : undefined
      if (mod) parts.shift()
      const target = (mod?.source || f).symbol(parts.join('::'))
      if (!target || !['function', 'route', 'method'].includes(target.symbolType!)) continue
      link(
        f.owner(f.line(call)),
        target,
        'calls',
        'calls',
        f.path,
        f.line(call),
        undefined,
        mod ? [mod.ref] : undefined,
      )
    }
    rustStatements(f)
    for (const query of f.facts.sql.filter((q) => q.operation === 'CREATE TABLE')) {
      schemas.push({
        file: f,
        refs: [...(query.refs || []), f.proof(query.executeLine, 'Executed schema')],
        def: {
          type: 'table',
          name: query.name,
          start: query.line,
          end: query.line,
          detail: 'CREATE TABLE ' + query.name,
        },
      })
    }
    for (const macro of collect(f.facts, ['MacroInvocation'])) {
      if (f.read(macro.firstChild) !== 'include_str') continue
      const relative = f
        .read(macro.getChild('ParenthesizedTokens')?.getChild('String'))
        .match(/^"([^"\\]+\.sql)"$/i)?.[1]
      const sql = relative && files.get(normalize(dir + '/' + relative))
      if (sql) link(f.file, sql.file, 'imports', 'include_str!', f.path, f.line(macro))
    }
  }
  return schemas
}
