import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { argsOf, children, enclosing, resolveSymbol, type SourceFile, type Sources } from './source'

type Parameter = { name: string; fallback?: SyntaxNode }
export type FunctionSite = { file: SourceFile; item: Item; node: SyntaxNode; params: Parameter[] }
export type Call = {
  file: SourceFile
  node: SyntaxNode
  owner: Item
  target: FunctionSite
  refs: Proof[]
}
export type Expr = { file: SourceFile; node: SyntaxNode; env: Env }
export type Env = Map<string, Expr | undefined>
export type MethodChoice = { method: string; condition: string; proof: Proof[] }
type Method = string | MethodChoice[] | undefined
type Value = { text?: string; defined?: boolean; truth?: boolean; methods?: MethodChoice[] }

export const httpVerb = (value?: string) =>
  !!value && /^(?:GET|PUT|POST|PATCH|DELETE|OPTIONS|HEAD)$/.test(value)

// Preserve both arms only if the choice is exhaustive. The expressions
// can flow through defaults, const bindings and request-option spreads.
function methodChoice(
  file: SourceFile,
  test: SyntaxNode,
  yes: SyntaxNode,
  no: SyntaxNode,
  left: Method,
  right: Method,
): Method {
  if (typeof left !== 'string' || typeof right !== 'string') return
  const a = left.toUpperCase(),
    b = right.toUpperCase()
  if (!httpVerb(a) || !httpVerb(b)) return
  if (a === b) return a
  const text = file.read(test)
  const subject = text.length <= 40 && simple(text) ? text : 'the condition'
  return [a, b].map((method, i) => ({
    method,
    condition: subject + (i === 0 ? ' is truthy' : ' is falsy'),
    proof: [
      file.proof(test, 'HTTP method condition'),
      file.proof(i === 0 ? yes : no, method + ' alternative'),
    ],
  }))
}
const missing: Value = { defined: false, truth: false }
const str = (text: string): Value => ({ text, defined: true, truth: !!text })
const simple = (v: string) => /^[\w$]+(?:\??\.[\w$]+)*$/.test(v)
const root = (name: string) =>
  name
    .split('.')
    .at(-1)!
    .replace(/[^\w$]/g, '') || 'param'

export function parameters(f: SourceFile, fn: SyntaxNode) {
  const nodes = children(fn.getChild('ParamList'))
  const params: Parameter[] = []
  if (!nodes.length && fn.name === 'ArrowFunction') {
    const single = fn.getChild('VariableDefinition')
    if (single) params.push({ name: f.read(single) })
  }
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]
    if (!['VariableDefinition', 'ObjectPattern', 'ArrayPattern'].includes(n.name)) continue
    let next = i + 1
    while (['TypeAnnotation', 'Optional'].includes(nodes[next]?.name)) next++
    params.push({
      name: f.read(n),
      fallback: nodes[next]?.name === 'Equals' ? nodes[next + 1] : undefined,
    })
  }
  return params
}
function bind(fn: FunctionSite, args: SyntaxNode[], caller: SourceFile, outer: Env) {
  const env: Env = new Map()
  for (const [i, p] of fn.params.entries()) {
    const n = args[i]
    const value =
      n && caller.read(n) !== 'undefined'
        ? { file: caller, node: n, env: outer }
        : p.fallback
          ? { file: fn.file, node: p.fallback, env }
          : undefined
    env.set(p.name, value)
  }
  return env
}

// A deliberately small, bounded symbolic evaluator. It follows immutable
// bindings and function arguments, never evaluates application JavaScript,
// and never imports environment variables or runtime configuration.
export class Expressions {
  readonly refs: Proof[] = []
  private work = 0
  private routing = false
  private choices: boolean[] = []
  private cursor = 0
  fork = false
  skipped = false
  path(e: Expr, choices: boolean[]) {
    this.choices = choices
    this.routing = true
    const result = this.value(e)
    this.routing = false
    return result.text
  }
  constructor(
    private files: Sources,
    private functions: Map<string, FunctionSite>,
  ) {}
  apply(chain: Call[]) {
    let env: Env = new Map()
    for (const c of chain) env = bind(c.target, argsOf(c.node), c.file, env)
    return env
  }
  // Attach references from either arm only to its own method. In
  // particular, a POST options object cannot be proof for a fallback GET.
  private alternatives(e: Expr, evaluate: (node: SyntaxNode) => Method): Method {
    const [test, , yes, , no] = children(e.node)
    const start = this.refs.length
    const left = evaluate(yes)
    const split = this.refs.length
    const right = evaluate(no)
    const pair = methodChoice(e.file, test, yes, no, left, right)
    if (Array.isArray(pair)) {
      pair[1].proof.push(...this.refs.splice(split))
      pair[0].proof.push(...this.refs.splice(start))
    }
    return pair
  }
  private variable(e: Expr): Expr | undefined | null {
    const { file: f, node: n, env } = e
    const key = f.read(n)
    if (env.has(key)) {
      const v = env.get(key)
      if (v && v.file === f && v.node.from === n.from) return null
      if (v && v.file === f && v.node.from < n.from)
        this.refs.push(f.proof(v.node, 'Argument or default value'))
      return v
    }
    // Only immutable bindings visible at the use site may provide a value.
    const scopes: SyntaxNode[] = []
    for (let scope = n.parent; scope; scope = scope.parent)
      if (
        ['Block', 'Script', 'ArrowFunction', 'FunctionDeclaration', 'FunctionExpression'].includes(
          scope.name,
        )
      )
        scopes.push(scope)
    const candidates = f
      .all('VariableDeclaration')
      .filter(
        (v) =>
          v.to <= n.from &&
          f.read(v.firstChild) === 'const' &&
          f.read(v.getChild('VariableDefinition')) === key,
      )
    let value: SyntaxNode | null | undefined
    for (const scope of scopes) {
      if (
        scope
          .getChild('ParamList')
          ?.getChildren('VariableDefinition')
          .some((x) => f.read(x) === key)
      )
        return null
      const local = candidates.filter((v) => enclosing(v, 'Block', 'Script')?.from === scope.from)
      if (local.length > 1) return null
      if (local.length) {
        value = local[0].getChild('Equals')?.nextSibling
        break
      }
    }
    if (!value) return null
    this.refs.push(
      f.proof(
        value,
        value.name === 'CallExpression' && f.read(value.firstChild) === 'JSON.parse'
          ? 'Parsed JSON input'
          : 'Constant binding',
      ),
    )
    return { file: f, node: value, env }
  }
  private condition(e: Expr, depth: number): boolean | undefined {
    const { file: f, node: n, env } = e
    if (n.name === 'CallExpression' && f.read(n.firstChild).endsWith('.startsWith')) {
      const input = n.firstChild?.firstChild
      const token = argsOf(n)[0]
      if (input && token) {
        const src = this.value({ file: f, node: input, env }, depth + 1).text
        const prefix = this.value({ file: f, node: token, env }, depth + 1).text
        if (src !== undefined && prefix !== undefined) return src.startsWith(prefix)
      }
    }
    if (n.name === 'BinaryExpression') {
      const [a, op, b] = children(n)
      if (b && f.read(b) === 'undefined' && ['===', '!==', '==', '!='].includes(f.read(op))) {
        const value = this.value({ file: f, node: a, env }, depth + 1)
        if (value.defined !== undefined)
          return f.read(op).startsWith('!') ? value.defined : !value.defined
      }
    }
    if (n.name === 'UnaryExpression' && f.read(n.firstChild) === '!' && n.lastChild) {
      const b = this.condition({ ...e, node: n.lastChild }, depth + 1)
      return b === undefined ? undefined : !b
    }
    return this.value(e, depth + 1).truth
  }
  value(e: Expr, depth = 0): Value {
    if (depth > 24 || ++this.work > 320) return {}
    const { file: f, node: n, env } = e
    const raw = f.read(n)
    const get = (node: SyntaxNode) => this.value({ file: f, node, env }, depth + 1)
    if (n.name === 'ParenthesizedExpression' && n.firstChild?.nextSibling)
      return get(n.firstChild.nextSibling)
    if (n.name === 'String' || n.name === 'TemplateString') {
      if (/\\|\n/.test(raw)) return {}
      let text = raw.slice(1, -1)
      if (n.name === 'TemplateString') {
        for (const expr of n.getChildren('Interpolation')) {
          const child = expr.firstChild?.nextSibling
          if (!child) continue
          const v = get(child)
          if (v.text !== undefined) text = text.replace(f.read(expr), () => v.text!)
        }
      }
      return str(text)
    }
    if (raw === 'undefined' || raw === 'void 0') return missing
    if (raw === 'false' || raw === 'null' || raw === '0') return { defined: true, truth: false }
    if (
      ['ObjectExpression', 'ArrayExpression', 'NewExpression', 'Number', 'BooleanLiteral'].includes(
        n.name,
      ) ||
      raw === 'true'
    )
      return { defined: true, truth: true }
    if (n.name === 'VariableName') {
      const value = this.variable(e)
      if (value === undefined) return missing
      if (value) return this.value(value, depth + 1)
    }
    if (n.name === 'ConditionalExpression') {
      const [a, , b, , c] = children(n)
      if (!a || !b || !c) return {}
      const condition = this.condition({ ...e, node: a }, depth + 1)
      if (condition !== undefined) return get(condition ? b : c)
      if (this.routing) {
        const choice = this.choices[this.cursor++]
        if (choice === undefined) {
          this.fork = true
          return {}
        }
        const pick = choice ? b : c
        this.refs.push(f.proof(pick, 'Possible URL branch'))
        if (['null', 'undefined', 'false', "''", '""'].includes(f.read(pick))) this.skipped = true
        return get(pick)
      }
      const values: Value[] = []
      const methods = this.alternatives(e, (node) => {
        const value = get(node)
        values.push(value)
        return value.text
      })
      const [yes, no] = values
      if (yes.text !== undefined && yes.text === no.text) return yes
      if (typeof methods === 'string') return str(methods)
      return {
        methods: Array.isArray(methods) ? methods : undefined,
        truth: yes.truth === no.truth ? yes.truth : undefined,
        defined: yes.defined === no.defined ? yes.defined : undefined,
      }
    }
    if (n.name === 'BinaryExpression') {
      const [l, op, r] = children(n)
      if (!op || !r) return {}
      const left = get(l)
      if (
        this.routing &&
        ['??', '||'].includes(f.read(op)) &&
        /^(?:process\.env\.|import\.meta\.env\.)/.test(f.read(l))
      ) {
        const fallback = get(r)
        if (fallback.text !== undefined) {
          this.refs.push(f.proof(r, 'Local URL fallback'))
          return fallback
        }
      }
      if (f.read(op) === '||') {
        if (left.truth === true) return left
        const right = get(r)
        if (left.truth === false) return right
        return right.truth === true ? { defined: true, truth: true } : {}
      }
      if (f.read(op) !== '+') return {}
      if (left.text?.includes('?') || left.text?.includes('#')) return left
      const right = get(r)
      const segment = (v: Value, node: SyntaxNode) => {
        if (v.text !== undefined) return v.text
        const raw = f.read(node)
        const text = raw.replace(/\.trim\(\)$/, '')
        return simple(text) ? '{' + root(text) + '}' : undefined
      }
      const a = segment(left, l),
        b = segment(right, r)
      if (a === undefined || b === undefined || a.length + b.length > 2048) return {}
      return str(a + b)
    }
    if (n.name === 'AwaitExpression' && n.lastChild?.name === 'CallExpression') {
      if (this.objectResult(f, n.lastChild, 0)) return { truth: true, defined: true }
    }
    if (n.name === 'CallExpression') {
      const name = f.read(n.firstChild)
      const args = argsOf(n)
      if (name === 'encodeURIComponent' && args[0]) {
        const v = get(args[0])
        return str(v.text !== undefined ? encodeURIComponent(v.text) : '{' + root(f.read(args[0])) + '}')
      }
      const target = resolveSymbol(this.files, f, name)
      const helper = target && this.functions.get(target.id)
      if (helper) {
        const expr =
          helper.node.name === 'ArrowFunction'
            ? helper.node.lastChild
            : helper.node.getChild('Block')?.getChild('ReturnStatement')?.firstChild?.nextSibling
        if (expr && ['BinaryExpression', 'TemplateString', 'String'].includes(expr.name)) {
          this.refs.push(helper.file.proof(expr, 'URL builder'))
          return this.value(
            { file: helper.file, node: expr, env: bind(helper, args, f, env) },
            depth + 1,
          )
        }
      }
    }
    return {}
  }
  // A helper may choose among several object builders. All reachable
  // return expressions and the final return must be known to be objects.
  private objectResult(f: SourceFile, call: SyntaxNode, depth: number): boolean {
    if (depth >= 4 || ++this.work >= 320) return false
    const fn = resolveSymbol(this.files, f, f.read(call.firstChild))
    const target = fn && this.functions.get(fn.id)
    if (!target) return false
    const { file, node } = target
    const block = node.getChild('Block')
    if (!block || block.lastChild?.prevSibling?.name !== 'ReturnStatement') return false
    const returns = file
      .all('ReturnStatement')
      .filter(
        (r) =>
          enclosing(r, 'ArrowFunction', 'FunctionDeclaration', 'FunctionExpression')?.from === node.from,
      )
    if (!returns.length || returns.length > 12) return false
    for (const r of returns) {
      const expr = r.firstChild?.nextSibling
      if (
        !expr ||
        !(
          expr.name === 'ObjectExpression' ||
          (expr.name === 'CallExpression' && this.objectResult(file, expr, depth + 1))
        )
      )
        return false
    }
    this.refs.push(
      file.proof(node, 'Response builder'),
      ...returns.map((r) => file.proof(r, 'Object returned')),
    )
    return true
  }
  private helper(e: Expr): Expr | undefined {
    const { file: f, node: n, env } = e
    const target = resolveSymbol(this.files, f, f.read(n.firstChild))
    const fn = target && this.functions.get(target.id)
    if (!fn) return
    const block = fn.node.getChild('Block')
    const returns = block?.getChildren('ReturnStatement') || []
    if (
      block &&
      fn.file
        .all('ReturnStatement')
        .some(
          (r) =>
            r.from > block.from &&
            r.to < block.to &&
            r.from !== returns[0]?.from &&
            enclosing(r, 'FunctionDeclaration', 'FunctionExpression', 'ArrowFunction')?.from ===
              fn.node.from,
        )
    )
      return
    const value = block
      ? returns.length === 1
        ? returns[0].firstChild?.nextSibling
        : undefined
      : fn.node.lastChild
    if (!value) return
    this.refs.push(fn.file.proof(value, 'Options helper'))
    return { file: fn.file, node: value, env: bind(fn, argsOf(n), f, env) }
  }
  method(e: Expr) {
    return this.options(e, 0, 'GET')
  }
  // Only the outer request defaults to GET. Spreading an object without
  // a method preserves the value (including an unknown one) to its left.
  private options(e: Expr, depth: number, prior: Method): Method {
    if (depth > 16 || ++this.work > 320) return
    const { file: f, node: n } = e
    if (n.name === 'VariableName') {
      const v = this.variable(e)
      return v === null ? undefined : v ? this.options(v, depth + 1, prior) : prior
    }
    if (n.name === 'ConditionalExpression') {
      const [cond, , yes, , no] = children(n)
      if (!cond || !yes || !no) return
      const choice = this.condition({ ...e, node: cond }, depth + 1)
      if (choice === undefined) {
        return this.alternatives(e, (node) => this.options({ ...e, node }, depth + 1, prior))
      }
      this.refs.push(f.proof(cond, 'Request options condition'))
      return this.options({ ...e, node: choice ? yes : no }, depth + 1, prior)
    }
    if (n.name === 'CallExpression') {
      const fn = this.helper(e)
      if (!fn) return
      return this.options(fn, depth + 1, prior)
    }
    if (n.name !== 'ObjectExpression') return
    let method = prior
    for (const p of children(n)) {
      if (p.name === 'Spread' || f.read(p).startsWith('...')) {
        method = p.lastChild ? this.options({ ...e, node: p.lastChild }, depth + 1, method) : undefined
        continue
      }
      if (p.name !== 'Property') continue
      if (f.read(p).startsWith('[')) {
        method = undefined
        continue
      }
      if (!/^["']?method["']?$/.test(f.read(p.firstChild))) continue
      const value = p.lastChild!
      this.refs.push(f.proof(p, 'HTTP method'))
      if (value.name === 'PropertyDefinition') {
        const bound = e.env.has('method') ? e.env.get('method') : this.variable({ ...e, node: value })
        const result = bound && this.value(bound)
        method = result?.text ?? result?.methods
        if (bound) this.refs.push(bound.file.proof(bound.node, 'Method argument or default'))
      } else if (value.name === 'CallExpression') {
        const result = this.helper({ ...e, node: value })
        if (!result) return
        if (result.node.name === 'ConditionalExpression') {
          const choice = this.value(result)
          method = choice.text ?? choice.methods
          continue
        }
        const normalized = result.file
          .read(result.node)
          .match(/^\(?\s*(\w+)\??\.method\s*(?:\?\?|\|\|)\s*["']GET["']\s*\)?(?:\.toUpperCase\(\))?$/)
        if (!normalized || !result.env.has(normalized[1])) return
        const options = result.env.get(normalized[1])
        method = options ? this.options(options, depth + 1, 'GET') : 'GET'
      } else {
        const result = this.value({ ...e, node: value })
        method = result.text ?? result.methods
      }
    }
    return typeof method === 'string' ? method.toUpperCase() : method
  }
}
