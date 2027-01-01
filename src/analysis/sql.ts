import type { Proof } from '../model'
import type { SyntaxNode } from '@lezer/common'

// Keep the original offsets inside a literal. A multiline statement and its
// table reference may have different source locations.
type Literal = { name: string; operation: string; line: number; statementLine: number }
export type QueryRef = Literal & { refs?: Proof[]; executeLine: number; executor: string }
type LineAt = (offset: number) => number
const blank = (s: string) => s.replace(/[^\n]/g, ' ')
const identifier = String.raw`(?:[a-z_]\w*|"[a-z_]\w*"|\x60[a-z_]\w*\x60)`
const relation = String.raw`(${identifier}(?:\s*\.\s*${identifier})?)(?![\w.$\x60"{])`
const nameOf = (token: string) => token.replace(/["`\s]/g, '')
function clean(sql: string) {
  return sql.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'/g, blank)
}

export function queriesIn(literal: string, offset: number, lineAt: LineAt): Literal[] {
  if (!/\b(?:SELECT|UPDATE|INSERT|DELETE|REPLACE)\b/i.test(literal)) return []
  const body = clean(literal.replace(/^(?:[rbuf]+)?(?:'{3}|"""|["'`])|(?:'{3}|"""|["'`])$/gi, blank))
  const result: Literal[] = []
  const tables = new RegExp(
    String.raw`\b(DELETE\s+FROM|FROM|JOIN|UPDATE|(?:INSERT|REPLACE)\s+(?:OR\s+\w+\s+)?INTO)\s+(?:ONLY\s+)?${relation}`,
    'gi',
  )
  for (const s of body.matchAll(/[^;]+/g)) {
    const part = s[0]
    const start = part.match(/^\s*(SELECT|UPDATE|INSERT|DELETE|REPLACE|WITH)\b/i)
    if (!start) continue
    const ctes = new Set<string>()
    if (start[1].toUpperCase() === 'WITH') {
      for (const c of part.matchAll(
        /(?:\bWITH(?:\s+RECURSIVE)?|,)\s+(\w+)\s+(?:\([^()]*\)\s+)?AS\s*\(/gi,
      ))
        ctes.add(c[1].toLowerCase())
    }
    const statementLine = lineAt(offset + s.index! + start[0].search(/\S/))
    for (const q of part.matchAll(tables)) {
      const name = nameOf(q[2])
      if (ctes.has(name.toLowerCase()) || /^(?:set|where|the|this|a|that|all|lateral)$/i.test(name))
        continue
      const operation = q[1].toUpperCase().split(/\s+/)[0]
      if (
        operation === 'UPDATE' &&
        !/^\s+(?:(?:AS\s+)?\w+\s+)?SET\b/i.test(part.slice(q.index! + q[0].length))
      )
        continue
      if (
        (operation === 'FROM' || operation === 'JOIN') &&
        /^\s*\(/.test(part.slice(q.index! + q[0].length))
      )
        continue
      const line = lineAt(offset + s.index! + q.index!)
      result.push({ name, operation: operation === 'FROM' ? 'SELECT' : operation, line, statementLine })
    }
  }
  return result
}

// Resolve SQL passed to a database API. Only follow a variable if there is
// one assignment in the current scope or an unshadowed file-level constant.
export class SqlCalls {
  private constants = new Map<string, SyntaxNode | null>()
  private calls: { arg: SyntaxNode; executor: string; line: number; scope: string }[] = []
  constructor(
    private read: (node: SyntaxNode | null) => string,
    private lineAt: LineAt,
  ) {}
  private scope(n: SyntaxNode) {
    for (let p = n.parent; p; p = p.parent) {
      if (
        [
          'FunctionDefinition',
          'FunctionDeclaration',
          'MethodDeclaration',
          'ArrowFunction',
          'FunctionExpression',
          'LambdaExpression',
        ].includes(p.name)
      )
        return String(p.from)
    }
    return 'file'
  }
  private unwrap(n: SyntaxNode) {
    if (n.name === 'CallExpression' && /^(?:(?:sqlalchemy|sa)\.)?text$/.test(this.read(n.firstChild)))
      return n.getChild('ArgList')?.firstChild?.nextSibling || n
    return n
  }
  shadow(n: SyntaxNode) {
    this.constants.set(this.scope(n) + ':' + this.read(n), null)
  }
  assignment(n: SyntaxNode) {
    const name = n.getChild('VariableDefinition') || n.getChild('VariableName')
    if (!name) return
    const key = this.scope(n) + ':' + this.read(name)
    const value = (n.getChild('AssignOp') || n.getChild('Equals'))?.nextSibling
    if (!value || this.constants.has(key)) this.constants.set(key, null)
    else this.constants.set(key, this.unwrap(value))
  }
  call(n: SyntaxNode, executor: string) {
    if (
      !/(?:^|\.)(?:execute|executemany|executescript|exec_driver_sql|exec|query|queryRaw|raw|prepare|fetchall|fetchone|fetchrow|fetchval|fetch_all|fetch_one|fetch_val|run|all|get|scalar|scalars|read_sql|read_sql_query|stream|stream_scalars|fetch)$/i.test(
        executor,
      )
    )
      return
    if (
      /^(?:(?:window\.)?fetch|(?:app|server|router|axios|requests|client|httpx|http)\.get)$/.test(
        executor,
      )
    )
      return
    const arg = n.getChild('ArgList')?.firstChild?.nextSibling
    if (!arg || arg.name === ')') return
    this.calls.push({ arg: this.unwrap(arg), executor, line: this.lineAt(n.from), scope: this.scope(n) })
  }
  resolve() {
    const result: QueryRef[] = []
    for (const { arg, executor, line, scope } of this.calls) {
      let expr = arg
      if (arg.name === 'VariableName') {
        const key = scope + ':' + this.read(arg)
        const value = this.constants.has(key)
          ? this.constants.get(key)
          : this.constants.get('file:' + this.read(arg))
        if (!value || value.from >= arg.from) continue
        expr = value
      }
      // A static FROM clause survives optional predicate or ordering suffixes.
      // A concatenated relation name itself is never a complete identifier.
      let prefix = false
      while (
        expr.name === 'BinaryExpression' &&
        this.read(expr.firstChild?.nextSibling || null) === '+' &&
        expr.firstChild
      ) {
        expr = expr.firstChild
        prefix = true
      }
      if (!['String', 'TemplateString', 'FormatString'].includes(expr.name)) continue
      if (prefix && !/\s['"`]{1,3}$/.test(this.read(expr))) continue
      // Metadata queries are real database calls, but have no table.
      const scalar = this.read(expr).match(
        /^['"\x60]\s*SELECT\s+(VERSION|DATABASE|CURRENT_DATABASE|CURRENT_SCHEMA)\s*\(\s*\)(?:\s+(?:AS\s+)?\w+)?\s*;?\s*['"\x60]$/i,
      )
      if (scalar && /\.(?:raw|query|execute)$/i.test(executor)) {
        const start = this.lineAt(expr.from)
        result.push({
          name: '',
          operation: 'SELECT ' + scalar[1].toUpperCase() + '()',
          line: start,
          statementLine: start,
          executeLine: line,
          executor,
        })
      }
      for (const q of queriesIn(this.read(expr), expr.from, this.lineAt)) {
        result.push({ ...q, executeLine: line, executor })
      }
    }
    return result
  }
}

export function* schemaIn(text: string, lineAt: LineAt) {
  const ddl = new RegExp(
    String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:TEMP(?:ORARY)?\s+|UNLOGGED\s+|MATERIALIZED\s+)?(TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?${relation}`,
    'gi',
  )
  const body = clean(text)
  for (const m of body.matchAll(ddl)) {
    const end = body.indexOf(';', m.index)
    const qualified = nameOf(m[2])
    const type = m[1].toUpperCase() === 'TABLE' ? 'table' : 'view'
    yield {
      name: qualified.split('.').at(-1)!,
      qualified,
      type,
      start: lineAt(m.index!),
      end: lineAt(end < 0 ? body.length : end),
    } as const
  }
}
