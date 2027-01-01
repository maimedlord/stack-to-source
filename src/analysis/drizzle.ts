import type { SyntaxNode } from '@lezer/common'
import { shadowed } from './jsScope'
import type { Proof } from '../model'
import type { Schema, MappedQuery } from './database'
import { argsOf, enclosing, single, type SourceFile, type Sources } from './source'

type Database = { decl: Proof; schema?: string; refs: Proof[] }
type Relation = { target: Schema; ref: Proof }
const method = (n: SyntaxNode) => (n.firstChild?.name === 'MemberExpression' ? n.firstChild : undefined)
function property(f: SourceFile, object: SyntaxNode | undefined, key: string) {
  return (
    single((object?.getChildren('Property') || []).filter((p) => f.read(p.firstChild) === key))
      ?.lastChild || undefined
  )
}
function imported(f: SourceFile, node: SyntaxNode | null, spec: RegExp, names: string[]) {
  const token = f.read(node)
  return f.facts.imports.find(
    (i) => spec.test(i.spec) && i.bindings.some((b) => b.local === token && names.includes(b.name)),
  )
}
function declaration(f: SourceFile, call: SyntaxNode) {
  const decl = call.parent
  if (
    decl?.name !== 'VariableDeclaration' ||
    f.read(decl.firstChild) !== 'const' ||
    !['Script', 'ExportDeclaration'].includes(decl.parent?.name || '')
  )
    return
  return f.read(decl.getChild('VariableDefinition'))
}
function keyAt(f: SourceFile, token: string) {
  const b = f.bindings.get(token)
  return b ? b.target + '#' + b.name : f.path + '#' + token
}
function executed(n: SyntaxNode, f: SourceFile) {
  if (n.parent?.name === 'AwaitExpression') return true
  const fn = enclosing(
    n,
    'ArrowFunction',
    'FunctionDeclaration',
    'FunctionExpression',
    'MethodDeclaration',
  )
  if (
    (n.parent?.name === 'ReturnStatement' || n.parent?.name === 'ArrowFunction') &&
    fn?.getChild('async')
  )
    return true
  return ['execute', 'then', 'all', 'get', 'run'].includes(f.read(method(n)?.lastChild))
}
// Identify the actual Drizzle factories and schema bindings first. A method
// called select() or a variable called db is insufficient to prove a query.
export function drizzleMappings(files: Sources) {
  const tables = new Map<string, Schema>()
  const clients = new Map<string, Database>()
  const relationships = new Map<Schema, Map<string, Relation>>()
  const queries: MappedQuery[] = []
  for (const f of files.values()) {
    if (!f.facts.imports.some((i) => i.spec.startsWith('drizzle-orm/'))) continue
    for (const n of f.all('CallExpression')) {
      const name = declaration(f, n)
      if (!name) continue
      const factory = imported(f, n.firstChild, /^drizzle-orm\/(?:pg|sqlite|mysql)-core$/, [
        'pgTable',
        'sqliteTable',
        'mysqlTable',
      ])
      if (factory) {
        const table = f.read(argsOf(n)[0]).match(/^['"]([a-z_][\w]*)['"]$/i)?.[1]
        if (!table) continue
        const start = f.line(n)
        tables.set(f.path + '#' + name, {
          file: f,
          mapper: 'Drizzle',
          refs: [f.proof(factory.line, 'Drizzle table factory')],
          def: {
            name: table,
            start,
            end: f.facts.lineAt(n.to - 1),
            type: 'table',
            detail: 'Drizzle · ' + name,
          },
        })
      }
      const driver = imported(f, n.firstChild, /^drizzle-orm\//, ['drizzle'])
      if (driver) {
        const options = argsOf(n).find((arg) => arg.name === 'ObjectExpression')
        const binding = f.bindings.get(f.read(property(f, options, 'schema')))
        clients.set(f.path + '#' + name, {
          decl: f.proof(n, 'Drizzle client'),
          schema: binding?.name === '*' ? binding.target : undefined,
          refs: [
            f.proof(driver.line, 'Drizzle driver'),
            ...(binding ? [f.proof(binding.line, 'Schema import')] : []),
          ],
        })
      }
    }
  }
  if (!tables.size || !clients.size) return { schemas: [...tables.values()], queries }
  for (const f of files.values()) {
    if (!f.text.includes('drizzle-orm')) continue
    for (const n of f.all('CallExpression')) {
      if (!imported(f, n.firstChild, /^drizzle-orm$/, ['relations'])) continue
      const [model, callback] = argsOf(n)
      const table = tables.get(keyAt(f, f.read(model)))
      if (!table || callback?.name !== 'ArrowFunction') continue
      const expr = callback.lastChild
      const obj = expr?.name === 'ParenthesizedExpression' ? expr.getChild('ObjectExpression') : expr
      for (const p of obj?.getChildren('Property') || []) {
        const link = p.lastChild
        if (link?.name !== 'CallExpression' || !['one', 'many'].includes(f.read(link.firstChild)))
          continue
        const target = tables.get(keyAt(f, f.read(argsOf(link)[0])))
        if (!target) continue
        const map = relationships.get(table) || new Map<string, Relation>()
        map.set(f.read(p.firstChild), { target, ref: f.proof(link, 'Drizzle relationship') })
        relationships.set(table, map)
      }
    }
  }
  for (const f of files.values()) {
    if (!f.facts.tree || !/\.(?:select|insert|update|delete|query)\b/.test(f.text)) continue
    for (const call of f.all('CallExpression')) {
      if (!executed(call, f)) continue
      // Walk only the receiver chain. Unrelated calls in filters or data
      // arguments cannot contribute a table to this statement.
      const chain: SyntaxNode[] = []
      let n: SyntaxNode | null = call
      while (n?.name === 'CallExpression' && method(n) && chain.length < 24) {
        chain.unshift(n)
        n = method(n)!.firstChild
      }
      const root = chain[0]
      if (!root) continue
      const read = f.read(method(root)?.firstChild)
      const [db, query, member, extra] = read.split('.')
      if (extra || !db || (query && query !== 'query')) continue
      const client = clients.get(keyAt(f, db))
      if (!client || shadowed(f, call, db)) continue
      const imp = f.bindings.get(db)
      const refs = [client.decl, ...client.refs, ...(imp ? [f.proof(imp.line, 'Database import')] : [])]
      const verb = f.read(method(root)?.lastChild)
      function record(table: Schema, operation: string, site: SyntaxNode, more: Proof[]) {
        const q: MappedQuery = {
          file: f,
          table,
          refs: [...refs, ...more],
          query: {
            executor: read + '.' + verb,
            executeLine: f.line(call),
            statementLine: f.line(root),
            operation,
            name: table.def.name,
            line: f.line(site),
          },
        }
        queries.push(q)
        return q
      }
      if (query === 'query') {
        if (!client.schema || !member || !['findFirst', 'findMany'].includes(verb)) continue
        const table = tables.get(client.schema + '#' + member)
        if (!table) continue
        const main = record(table, 'SELECT', root, [])
        function traverse(
          current: Schema,
          options: SyntaxNode | undefined,
          proofs: Proof[],
          depth: number,
        ) {
          const nested = property(f, options, 'with')
          if (!nested) return
          if (depth >= 6 || nested.name !== 'ObjectExpression') {
            main.gap = 'A related Drizzle selection could not be resolved.'
            return
          }
          for (const item of nested.getChildren('Property')) {
            if (f.read(item.lastChild) === 'false') continue
            const relation = relationships.get(current)?.get(f.read(item.firstChild))
            if (
              !relation ||
              !(f.read(item.lastChild) === 'true' || item.lastChild?.name === 'ObjectExpression')
            ) {
              main.gap = 'A related Drizzle selection could not be resolved.'
              continue
            }
            const next = [...proofs, relation.ref, f.proof(item, 'Included relationship')]
            record(relation.target, 'RELATED', item, next)
            traverse(relation.target, item.lastChild || undefined, next, depth + 1)
          }
        }
        traverse(table, argsOf(root)[0], [], 0)
        continue
      }
      if (!['select', 'insert', 'update', 'delete'].includes(verb)) continue
      const names = chain.map((m) => f.read(method(m)?.lastChild))
      if (
        (verb === 'insert' && !names.includes('values')) ||
        (verb === 'update' && !names.includes('set'))
      )
        continue
      for (const [i, step] of chain.entries()) {
        const join = /^(left|right|inner|full|cross)Join$/.test(names[i])
        if (!join && (verb === 'select' ? names[i] !== 'from' : i !== 0)) continue
        const arg = argsOf(step)[0]
        if (!arg || arg.name !== 'VariableName' || shadowed(f, call, f.read(arg))) continue
        const table = tables.get(keyAt(f, f.read(arg)))
        if (!table) continue
        const binding = f.bindings.get(f.read(arg))
        record(
          table,
          join ? 'JOIN' : verb.toUpperCase(),
          arg,
          binding ? [f.proof(binding.line, 'Table import')] : [],
        )
      }
    }
  }
  return { schemas: [...tables.values()], queries }
}
