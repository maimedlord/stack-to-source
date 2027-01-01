import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { schemaIn, type QueryRef } from './sql'
import type { Definition } from './parse'
import { argsOf, enclosing, single, testFile, type SourceFile, type Sources } from './source'
import { flaskModels, flaskCollections, flaskLookup } from './flask'
import { parameterSource } from './injection'
import type { SchemaUse } from './wiring'

export type Schema = {
  mapper?: 'Drizzle' | 'SQLModel' | 'Spring Data JPA' | 'Flask-SQLAlchemy'
  extension?: string
  file: SourceFile
  def: Definition
  refs: Proof[]
  model?: Item
}
export type MappedQuery = {
  gap?: string
  file: SourceFile
  query: QueryRef
  table: Schema
  refs: Proof[]
}
const variable = /^\w+(?:\.\w+)?$/
const sqlMethods = /\.(?:executescript|execute|exec_driver_sql|exec|query|run)$/i

// SQLModel's table=True distinguishes persisted models from request,
// validation and response DTOs that share the same base class.
function sqlModelBase(files: Sources, f: SourceFile, cls: SyntaxNode, depth = 0): Proof[] | undefined {
  if (depth > 8) return
  for (const n of argsOf(cls)) {
    const raw = f.read(n)
    if (!variable.test(raw) || n.nextSibling?.name === 'AssignOp') continue
    const [head, member] = raw.split('.')
    const library = f.facts.imports.find(
      (i) =>
        i.spec === 'sqlmodel' &&
        i.bindings.some(
          (b) =>
            b.local === head &&
            (member ? b.name === '*' && member === 'SQLModel' : b.name === 'SQLModel'),
        ),
    )
    if (library) return [f.proof(library.line, 'SQLModel import')]
    const imp = f.bindings.get(head)
    const file = imp ? files.get(imp.target) : f
    if (!file) continue
    const name = imp?.name === '*' ? member : imp?.name || head
    const parent = single(
      file.all('ClassDefinition').filter((c) => file.read(c.getChild('VariableName')) === name),
    )
    if (!parent || (parent.from === cls.from && file === f)) continue
    const basis = sqlModelBase(files, file, parent, depth + 1)
    if (basis) return [file.proof(parent, 'SQLModel base class'), ...basis]
  }
}
function sqlModelSchemas(files: Sources, f: SourceFile) {
  const result: Schema[] = []
  if (!f.path.endsWith('.py') || !/\btable\s*=\s*True/.test(f.text)) return result
  for (const cls of f.all('ClassDefinition')) {
    const args = argsOf(cls)
    const declared = args.find(
      (x, i) =>
        f.read(x) === 'table' && args[i + 1]?.name === 'AssignOp' && f.read(args[i + 2]) === 'True',
    )
    if (
      !declared ||
      cls
        .getChild('Body')
        ?.getChildren('AssignStatement')
        .some((a) => f.read(a.firstChild) === '__tablename__')
    )
      continue
    const model = f.symbol(f.read(cls.getChild('VariableName')))
    if (!model || model.symbolType !== 'class') continue
    const refs = sqlModelBase(files, f, cls)
    if (!refs) continue
    const line = f.line(cls)
    result.push({
      file: f,
      model,
      mapper: 'SQLModel',
      refs: [f.proof(declared, 'Table model'), ...refs],
      def: {
        name: model.name.toLowerCase(),
        type: 'table',
        start: line,
        end: f.facts.lineAt(cls.to - 1),
        detail: 'SQLModel · ' + model.name,
      },
    })
  }
  return result
}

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
    for (const schema of sqlModelSchemas(files, f).concat(flaskModels(files, f))) add(schema)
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

// When two alternative adapters create identically named tables, require
// the same unshadowed module-level connection for the DDL and the query.
export function localConnection(f: SourceFile, query: QueryRef, schemas: Schema[]) {
  if (!['JavaScript', 'TypeScript', 'JSX', 'TSX'].includes(f.file.lang || '')) return
  const receiver = query.executor.match(/^([\w$]+)\.\w+$/)?.[1]
  if (!receiver) return
  const decl = single(
    f
      .all('VariableDeclaration')
      .filter((n) => n.getChildren('VariableDefinition').some((name) => f.read(name) === receiver)),
  )
  if (!decl || decl.parent?.name !== 'Script') return
  const assignments = f.all('AssignmentExpression').filter((n) => f.read(n.firstChild) === receiver)
  if (assignments.length + (decl.getChild('Equals') ? 1 : 0) > 1) return
  if (
    f
      .all('ParamList')
      .some((n) => n.getChildren('VariableDefinition').some((p) => f.read(p) === receiver))
  )
    return
  const matching = schemas.filter(
    (s) =>
      s.file === f &&
      s.refs.some(
        (ref) =>
          ref.file === f.path &&
          ref.label === 'Schema execution' &&
          f
            .all('CallExpression')
            .some(
              (c) =>
                f.line(c) === ref.line &&
                f.read(c.firstChild).startsWith(receiver + '.') &&
                sqlMethods.test(f.read(c.firstChild)),
            ),
      ),
  )
  const table = single(matching)
  if (table) return { table, ref: f.proof(decl, 'Shared database connection') }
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

// A later flush in an unrelated branch, or a commit after rollback,
// does not prove execution of this mutation.
function committed(f: SourceFile, call: SyntaxNode, receiver: string) {
  const body = enclosing(call, 'Body')
  if (!body) return
  const boundary = f
    .all('CallExpression')
    .find(
      (n) =>
        n.from > call.to &&
        f.context(n).id === f.context(call).id &&
        ['commit', 'flush', 'rollback', 'close'].some(
          (name) => f.read(n.firstChild) === receiver + '.' + name,
        ),
    )
  if (
    !boundary ||
    enclosing(boundary, 'Body')?.from !== body.from ||
    ![receiver + '.commit', receiver + '.flush'].includes(f.read(boundary.firstChild))
  )
    return
  if (
    ['ReturnStatement', 'RaiseStatement', 'BreakStatement', 'ContinueStatement'].some((kind) =>
      body.getChildren(kind).some((n) => n.from > call.to && n.from < boundary.from),
    )
  )
    return
  return boundary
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
  const collection = flaskCollections(files, schemas)
  for (const f of files.values()) {
    if (!f.path.endsWith('.py')) continue
    const operators = new Map<string, string>()
    for (const imp of f.facts.imports)
      if (/^(?:sqlalchemy|sqlmodel)(?:\.|$)/.test(imp.spec))
        for (const b of imp.bindings) operators.set(b.local, b.name)
    for (const call of f.all('CallExpression')) {
      const executor = f.read(call.firstChild)
      const exec = executor.match(
        /^([\w.]+)\.(execute|exec|scalar|scalars|stream|stream_scalars|first_or_404|one_or_404|get|add|delete)$/,
      )
      if (!exec) continue
      let expr = argsOf(call)[0]
      if (!expr) continue
      const refs: Proof[] = []
      let op = '',
        modelNode = expr
      const extra: { node: SyntaxNode; operation: string }[] = []
      const write = exec[2] === 'add' || exec[2] === 'delete'
      if (
        (write || exec[2] === 'get') &&
        !/^(?:db|conn|session|s|.*session)$/i.test(exec[1].split('.').at(-1)!)
      )
        continue
      if (exec[2] === 'get') {
        op = 'SELECT'
      } else {
        if (expr.name === 'VariableName') {
          const key = f.read(expr)
          let defs = assigned(f, call, key)
          const body = enclosing(call, 'Body')
          const local = defs.filter((d) => d.parent?.from === body?.from)
          if (local.length && local[0].getChild('AssignOp')?.nextSibling?.name !== 'VariableName') {
            const first = f.read(local[0].getChild('AssignOp')?.nextSibling)
            if (!first.startsWith(key + '.')) defs = local
          }
          if (write && !defs.length) {
            const parameter = single(
              (
                enclosing(call, 'FunctionDefinition')
                  ?.getChild('ParamList')
                  ?.getChildren('VariableName') || []
              ).filter((n) => f.read(n) === key && n.nextSibling?.name === 'TypeDef'),
            )
            if (!parameter) continue
            const source = parameterSource(files, f, parameter.nextSibling!)
            if (!source?.cls.file) continue
            const table = single(mapped.get(source.cls.file + '#' + source.cls.name) || [])
            if (table?.mapper !== 'SQLModel') continue
            const commit = committed(f, call, exec[1])
            if (!commit) continue
            const evidence = [...source.refs, f.proof(commit, 'Session flush or commit')]
            if (exec[2] === 'add') {
              const mutation = [...f.all('CallExpression'), ...f.all('AssignStatement')].find(
                (n) =>
                  n.from > parameter.to &&
                  n.to < call.from &&
                  f.context(n).id === f.context(call).id &&
                  (n.name === 'CallExpression'
                    ? f.read(n.firstChild) === key + '.sqlmodel_update'
                    : n.firstChild?.name === 'MemberExpression' &&
                      f.read(n.firstChild.firstChild) === key),
              )
              if (!mutation) continue
              evidence.push(f.proof(mutation, 'Model update'))
            }
            // Session.add can insert or update depending on the identity of
            // the object at runtime. Do not invent the generated SQL verb.
            results.push({
              file: f,
              table,
              refs: evidence,
              query: {
                name: table.def.name,
                operation: exec[2] === 'delete' ? 'DELETE' : 'SAVE',
                line: f.line(expr),
                statementLine: f.line(call),
                executeLine: f.line(call),
                executor,
              },
            })
            continue
          }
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
          const commit = committed(f, call, exec[1])
          if (!commit) continue
          const factory = f.read(base.firstChild)
          if (factory === exec[1] + '.get') {
            const loaded = argsOf(base)[0]
            if (!loaded) continue
            if (exec[2] === 'delete') op = 'DELETE'
            else {
              const name = f.read(argsOf(call)[0])
              const mutation = f
                .all('CallExpression')
                .find(
                  (c) =>
                    c.from > base!.to &&
                    c.to < call.from &&
                    f.read(c.firstChild) === name + '.sqlmodel_update' &&
                    f.context(c).id === f.context(call).id,
                )
              if (!mutation) continue
              op = 'UPDATE'
              refs.push(f.proof(mutation, 'Model update'))
            }
            modelNode = loaded
          } else {
            if (exec[2] === 'delete') continue
            op = 'INSERT'
            modelNode = factory.endsWith('.model_validate')
              ? base.firstChild!.firstChild!
              : base.firstChild!
          }

          refs.push(f.proof(commit, 'Session flush or commit'))
        } else {
          const fn = f.read(base.firstChild)
          if (fn.endsWith('.select') && argsOf(base).length === 0) {
            const match = collection(f, base, exec[1])
            if (match)
              results.push({
                file: f,
                table: match.table,
                refs: [...refs, ...match.refs],
                query: {
                  line: f.line(base),
                  statementLine: f.line(expr),
                  executeLine: f.line(call),
                  executor,
                  operation: 'SELECT',
                  name: match.table.def.name,
                },
              })
            continue
          }
          const [alias, key] = fn.split('.')
          const method = key && operators.get(alias) === '*' ? key : operators.get(fn)
          if (!method || !['select', 'insert', 'update', 'delete'].includes(method)) continue
          op = method.toUpperCase()
          modelNode = argsOf(base)[0]
          if (!modelNode) continue
          for (const node of argsOf(base).slice(1)) extra.push({ node, operation: op })
          const imported = f.facts.imports.find(
            (imp) =>
              /^(?:sqlmodel|sqlalchemy)(?:\.|$)/.test(imp.spec) &&
              imp.bindings.some((b) => b.local === alias),
          )
          if (imported)
            refs.push(
              f.proof(
                imported.line,
                imported.spec.startsWith('sqlmodel') ? 'SQLModel operation' : 'SQLAlchemy operation',
              ),
            )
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
        if (exec[2].endsWith('_or_404') && !flaskLookup(files, f, exec[1], table)) continue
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
