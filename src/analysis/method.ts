import type { SyntaxNode } from '@lezer/common'
import type { Proof, Site } from '../model'
import { children, type SourceFile, type Sources } from './source'

// A literal method check can rule out a path. Leave unrelated predicates
// unknown. They can constrain the runtime result, but do not prove a method.
function evaluate(f: SourceFile, n: SyntaxNode, method: string, depth = 0): boolean | undefined {
  if (depth > 16) return
  const parts = children(n)
  if (n.name === 'ParenthesizedExpression' && parts.length === 3)
    return evaluate(f, parts[1], method, depth + 1)
  if (n.name === 'UnaryExpression' && parts.length === 2 && ['not', '!'].includes(f.read(parts[0]))) {
    const inner = evaluate(f, parts[1], method, depth + 1)
    return inner === undefined ? undefined : !inner
  }
  if (n.name !== 'BinaryExpression' || parts.length < 3) return
  const left = parts[0],
    right = parts.at(-1)!
  const op = parts.slice(1, -1).map(f.read).join(' ')
  if (['and', 'or', '&&', '||'].includes(op)) {
    const a = evaluate(f, left, method, depth + 1),
      b = evaluate(f, right, method, depth + 1)
    const decisive = op === 'or' || op === '||'
    if (a === decisive || b === decisive) return decisive
    return a === undefined || b === undefined ? undefined : !decisive
  }
  const subject = (node: SyntaxNode) => /^(?:(?:flask\.)?request|req)\.method$/.test(f.read(node))
  const literal = (node: SyntaxNode) =>
    f.read(node).match(/^["'](GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)["']$/)?.[1]
  if (
    subject(left) &&
    (op === 'in' || op === 'not in') &&
    ['TupleExpression', 'ArrayExpression', 'SetExpression'].includes(right.name)
  ) {
    const verbs = children(right)
      .filter((x) => !['(', ')', ',', '[', ']', '{', '}'].includes(x.name))
      .map(literal)
    if (verbs.length && verbs.every(Boolean)) return verbs.includes(method) === (op === 'in')
  }
  const value = subject(left) ? literal(right) : subject(right) ? literal(left) : undefined
  if (!value) return
  if (op === '==' || op === '===') return value === method
  if (op === '!=' || op === '!==') return value !== method
}

const refersToMethod = (f: SourceFile, n: SyntaxNode) => /\b(?:request|req)\.method\b/.test(f.read(n))
// Other predicates such as form validation may remain runtime decisions.
// An unresolved comparison of the method itself is a source gap.
function unknownMethod(f: SourceFile, n: SyntaxNode, method: string, depth = 0): boolean {
  if (depth > 16) return true
  if (!refersToMethod(f, n) || evaluate(f, n, method) !== undefined) return false
  const parts = children(n)
  if (
    (n.name === 'ParenthesizedExpression' && parts.length === 3) ||
    (n.name === 'UnaryExpression' && parts.length === 2)
  )
    return unknownMethod(f, parts[1], method, depth + 1)
  if (
    n.name === 'BinaryExpression' &&
    parts.length === 3 &&
    ['and', 'or', '&&', '||'].includes(f.read(parts[1]))
  )
    return unknownMethod(f, parts[0], method, depth + 1) || unknownMethod(f, parts[2], method, depth + 1)
  return true
}

type Rule = { start: number; end: number; blocked: boolean; ref: Proof; unknown?: Proof }
function rules(f: SourceFile, method: string) {
  const result: Rule[] = []
  if (!f.text.includes('.method')) return result
  for (const branch of f.all('IfStatement')) {
    const parts = children(branch)
    let previous: Proof | undefined, taken: Proof | undefined, unknown: Proof | undefined
    for (let i = 0; i < parts.length;) {
      const keyword = parts[i++].name
      if (!['if', 'elif', 'else'].includes(keyword)) break
      const condition = keyword === 'else' ? undefined : parts[i++]
      const body = parts[i++]
      if (!body) break
      const value = condition ? evaluate(f, condition, method) : undefined
      const ref =
        condition && refersToMethod(f, condition)
          ? f.proof(condition, 'HTTP method guard · ' + method)
          : undefined
      if (!taken && condition && ref && unknownMethod(f, condition, method)) unknown = ref
      const governing = taken || ref || previous
      if (governing)
        result.push({
          start: f.line(body),
          end: f.facts.lineAt(body.to - 1),
          blocked: !!taken || value === false,
          ref: governing,
          unknown,
        })
      // A single early return/raise excludes the following statements in this block.
      if (
        keyword === 'if' &&
        ref &&
        branch.parent &&
        ['Body', 'Block'].includes(branch.parent.name) &&
        [body, ...children(body)].some((x) =>
          ['ReturnStatement', 'RaiseStatement', 'ThrowStatement'].includes(x.name),
        )
      ) {
        result.push({
          start: f.facts.lineAt(branch.to - 1) + 1,
          end: f.facts.lineAt(branch.parent.to - 1),
          blocked: value === true,
          ref,
          unknown,
        })
      }
      if (value === true) taken = ref
      if (ref) previous = ref
    }
  }
  return result
}

export function methodChecks(sources: Sources) {
  const cache = new Map<string, Rule[]>()
  return (method: string, site: Site) => {
    const key = site.file + '\0' + method
    const f = sources.get(site.file)
    if (!cache.has(key)) cache.set(key, f ? rules(f, method) : [])
    const matching = cache.get(key)!.filter((r) => site.line >= r.start && site.line <= r.end)
    return {
      blocked: matching.find((r) => r.blocked)?.ref,
      unknown: matching.find((r) => r.unknown)?.unknown,
      refs: matching.map((r) => r.ref),
    }
  }
}
