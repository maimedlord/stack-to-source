import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { schemaIn, type QueryRef } from './sql'
import type { Definition } from './parse'
import { argsOf, enclosing, single, testFile, type SourceFile, type Sources } from './source'
import type { SchemaUse } from './wiring'

export type Schema = { file: SourceFile; def: Definition; refs: Proof[]; model?: Item }
export type MappedQuery = { file: SourceFile; query: QueryRef; table: Schema; refs: Proof[] }
const variable = /^\w+(?:\.\w+)?$/
const sqlMethods = /\.(?:executescript|execute|exec_driver_sql|exec|query)$/i

// Resolve DDL only from actual database calls or registered, executed schema
// providers. A documentation string or an unused CREATE TABLE is not evidence.
export function collectSchemas(files: Sources, registered: SchemaUse[]) {
  const schemas: Schema[] = []
  const seen = new Set<string>()
  const add = (s: Schema) => {
    const id = [s.file.path, s.def.start, s.def.name].join('\0')
    if (seen.has(id) || s.file.symbols.length >= 1500) return
    seen.add(id)
    schemas.push(s)
  }
  function extract(f: SourceFile, n: SyntaxNode, refs: Proof[], depth = 0) {
    if (depth > 8) return
    if (n.name === 'ParenthesizedExpression') {
      const inner = n.firstChild?.nextSibling
      if (inner) extract(f, inner, refs, depth + 1)
      return
    }
    if (n.name === 'BinaryExpression' && f.read(n.firstChild?.nextSibling) === '+') {
      extract(f, n.firstChild!, refs, depth + 1)
      extract(f, n.lastChild!, refs, depth + 1)
      return
    }
    if (n.name === 'CallExpression' && /^(?:\w+\.)?text$/.test(f.read(n.firstChild))) {
      const arg = argsOf(n)[0]
      if (arg) extract(f, arg, refs, depth + 1)
      return
    }
    if (n.name === 'VariableName' || n.name === 'MemberExpression') {
      const name = f.read(n)
      if (!variable.test(name)) return
      const [head, key] = name.split('.')
      const imp = f.bindings.get(head)
      const source = imp ? files.get(imp.target) : f
      if (!source || (testFile(f.path) && !testFile(source.path)) || (key && imp?.name !== '*')) return
      const constant = key || imp?.name || head
      const scope = enclosing(n, 'FunctionDefinition')
      const assignments = source
        .all('AssignStatement')
        .filter((a) => source.read(a.firstChild) === constant)
      const locals =
        scope && source === f
          ? assignments.filter((a) => enclosing(a, 'FunctionDefinition')?.from === scope.from)
          : []
      if (
        !imp &&
        scope
          ?.getChild('ParamList')
          ?.getChildren('VariableName')
          .some((p) => f.read(p) === constant)
      )
        return
      const assignment = single(
        locals.length
          ? locals
          : assignments.filter((a) => !enclosing(a, 'FunctionDefinition', 'ClassDefinition')),
      )
      const value = assignment?.getChild('AssignOp')?.nextSibling
      if (!value || (source === f && value.from >= n.from)) return
      extract(source, value, imp ? [...refs, f.proof(imp.line, 'Schema import')] : refs, depth + 1)
      return
    }
    if (n.name !== 'String' && n.name !== 'TemplateString') return
    const text = f.read(n)
    if (!/\bCREATE\b/i.test(text) || /^(?:[bf]+|.*\$\{)/i.test(text)) return
    const start = text.match(/^(?:[ru])?(?:'''|"""|['"`])/i)?.[0] || ''
    const offset = n.from + start.length
    const content = text.slice(
      start.length,
      text.length - (start.includes('"""') || start.includes("'''") ? 3 : 1),
    )
    for (const d of schemaIn(content, (at) => f.facts.lineAt(offset + at))) {
      add({ file: f, def: { ...d, detail: 'Embedded SQL · ' + d.qualified }, refs })
    }
  }
  for (const f of files.values()) {
    if (!f.facts.tree) continue
    if (f.text.includes('__tablename__')) {
      for (const a of f.all('AssignStatement')) {
        if (f.read(a.firstChild) !== '__tablename__') continue
        const cls = enclosing(a, 'ClassDefinition', 'FunctionDefinition')
        if (!cls || cls.name !== 'ClassDefinition' || !cls.getChild('ArgList')) continue
        const name = f.read(a.getChild('AssignOp')?.nextSibling).match(/^['"]([a-z_]\w*)['"]$/i)?.[1]
        const model = f.symbols.find(
          (s) =>
            s.symbolType === 'class' &&
            s.name === f.read(cls.getChild('VariableName')) &&
            s.span!.end === f.facts.lineAt(cls.to - 1),
        )
        if (!name || !model) continue
        const line = f.line(a)
        add({
          file: f,
          def: { name, type: 'table', start: line, end: line, detail: 'SQLAlchemy · ' + model.name },
          model,
          refs: [f.proof(cls, 'Mapped class')],
        })
      }
    }
    for (const n of f.all('CallExpression')) {
      if (!sqlMethods.test(f.read(n.firstChild))) continue
      const arg = argsOf(n)[0]
      if (arg) extract(f, arg, [f.proof(n, 'Schema execution')])
    }
  }
  for (const { file, expr, refs } of registered) extract(file, expr, refs)
  return schemas
}

function assigned(f: SourceFile, node: SyntaxNode, name: string) {
  const scope = enclosing(node, 'FunctionDefinition')?.from
  return f
    .all('AssignStatement')
    .filter(
      (a) =>
        a.from < node.from &&
        f.read(a.firstChild) === name &&
        enclosing(a, 'FunctionDefinition')?.from === scope,
    )
}

// A statement must flow into an execution API. Do not convert a mention
// of a model, filter predicate, or unused query builder into a database hop.
export function mappedQueries(files: Sources, schemas: Schema[]) {
  const mapped = new Map<string, Schema[]>()
  const results: MappedQuery[] = []
  for (const schema of schemas) {
    if (!schema.model) continue
    const k = schema.file.path + '#' + schema.model.name
    mapped.set(k, [...(mapped.get(k) || []), schema])
  }
  if (!mapped.size) return results
  for (const f of files.values()) {
    if (!f.path.endsWith('.py')) continue
    const operators = new Map<string, string>()
    for (const imp of f.facts.imports)
      if (/^sqlalchemy(?:\.|$)/.test(imp.spec))
        for (const b of imp.bindings) operators.set(b.local, b.name)
    for (const call of f.all('CallExpression')) {
      const executor = f.read(call.firstChild)
      const exec = executor.match(/^([\w.]+)\.(execute|scalar|scalars|stream|stream_scalars|get|add)$/)
      if (!exec) continue
      let expr = argsOf(call)[0]
      if (!expr) continue
      const refs: Proof[] = []
      let op = '',
        modelNode = expr
      const extra: { node: SyntaxNode; operation: string }[] = []
      if (exec[2] === 'get') {
        op = 'SELECT'
        if (!/^(?:db|conn|session|s|.*session)$/i.test(exec[1].split('.').at(-1)!)) continue
      } else {
        const write = exec[2] === 'add'
        if (expr.name === 'VariableName') {
          const key = f.read(expr)
          const defs = assigned(f, call, key)
          const init = defs[0]?.getChild('AssignOp')?.nextSibling
          if (
            !init ||
            defs.slice(1).some((d) => {
              const v = f.read(d.getChild('AssignOp')?.nextSibling).replace(/^\(\s*/, '')
              return (
                !v.startsWith(key + '.') ||
                !/^(\w+)\.(where|filter|order_by|offset|limit|options|distinct|group_by|having|join|outerjoin)\s*\(/.test(
                  v,
                )
              )
            })
          )
            continue
          expr = init
          refs.push(...defs.slice(0, 8).map((d) => f.proof(d, 'Statement binding')))
        }
        let base: SyntaxNode | null = expr
        while (base) {
          if (base.name === 'ParenthesizedExpression') {
            base = base.firstChild?.nextSibling || null
            continue
          }
          if (
            base.name === 'CallExpression' &&
            base.firstChild?.name === 'MemberExpression' &&
            base.firstChild.firstChild?.name === 'CallExpression'
          ) {
            const name = f.read(base.firstChild.lastChild)
            if (['join', 'outerjoin', 'select_from'].includes(name)) {
              const other = argsOf(base)[0]
              if (other)
                extra.unshift({ node: other, operation: name === 'select_from' ? 'SELECT' : 'JOIN' })
            }
            base = base.firstChild.firstChild
            continue
          }
          break
        }
        if (!base || base.name !== 'CallExpression') continue
        if (write) {
          const commit = f
            .all('CallExpression')
            .find(
              (n) =>
                n.from > call.from &&
                f.context(n).id === f.context(call).id &&
                [exec[1] + '.commit', exec[1] + '.flush'].includes(f.read(n.firstChild)),
            )
          if (!commit) continue
          op = 'INSERT'
          modelNode = base.firstChild!

          refs.push(f.proof(commit, 'Session flush or commit'))
        } else {
          const fn = f.read(base.firstChild)
          const [alias, key] = fn.split('.')
          const method = key && operators.get(alias) === '*' ? key : operators.get(fn)
          if (!method || !['select', 'insert', 'update', 'delete'].includes(method)) continue
          op = method.toUpperCase()
          modelNode = argsOf(base)[0]
          if (!modelNode) continue
          for (const node of argsOf(base).slice(1)) extra.push({ node, operation: op })
          const imported = f.facts.imports.find(
            (imp) => imp.spec.startsWith('sqlalchemy') && imp.bindings.some((b) => b.local === alias),
          )
          if (imported) refs.push(f.proof(imported.line, 'SQLAlchemy operation'))
        }
      }
      const recorded = new Set<string>()
      for (const { node, operation } of [{ node: modelNode, operation: op }, ...extra]) {
        const modelName = f.read(node)
        if (!variable.test(modelName)) continue
        const [head, member] = modelName.split('.')
        const imp = f.bindings.get(head)
        if (
          enclosing(call, 'FunctionDefinition')
            ?.getChild('ParamList')
            ?.getChildren('VariableName')
            .some((v) => f.read(v) === head) ||
          assigned(f, call, head).length
        )
          continue
        const key = imp?.name === '*' ? member : imp?.name || head
        if (!key) continue
        const table = single(mapped.get((imp?.target || f.path) + '#' + key) || [])
        if (!table || recorded.has(table.model!.id)) continue
        recorded.add(table.model!.id)
        const supporting = imp ? [...refs, f.proof(imp.line, 'Model import')] : refs
        results.push({
          file: f,
          table,
          refs: supporting,
          query: {
            line: f.line(node),
            statementLine: f.line(expr),
            executeLine: f.line(call),
            executor,
            operation,
            name: table.def.name,
          },
        })
      }
    }
  }
  return results
}
