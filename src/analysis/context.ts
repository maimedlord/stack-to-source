import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { argsOf, enclosing, resolveSymbol, single, type SourceFile, type Sources } from './source'

type Action = { value: Item; refs: Proof[] }
type Consumer = { from: number; to: number; actions: Map<string, Action> }
export type ContextActions = ReturnType<typeof contextActions>

function fields(f: SourceFile, binding: SyntaxNode): SyntaxNode | undefined {
  let expr: SyntaxNode | undefined | null = binding
  if (expr.name === 'VariableName') {
    const vars = f
      .all('VariableDeclaration')
      .filter(
        (n) =>
          n.to < binding.from &&
          f.context(n).id === f.context(binding).id &&
          f.read(n.getChild('VariableDefinition')) === f.read(binding),
      )
    expr = single(vars)?.getChild('Equals')?.nextSibling
  }
  if (expr?.name === 'CallExpression' && /^(?:React\.)?useMemo$/.test(f.read(expr.firstChild))) {
    const callback = argsOf(expr)[0]
    if (callback?.name !== 'ArrowFunction') return
    expr = callback.lastChild
  }
  if (expr?.name === 'ParenthesizedExpression') expr = expr.getChild('ObjectExpression')
  if (expr?.name === 'ObjectExpression') return expr
}

// Keep contexts distinct by module and context declaration. A named action
// must be supplied by a unique provider, returned through the imported hook,
// and destructured in the component that consumes the action.
export function contextActions(files: Sources) {
  const hooks = new Map<string, Map<string, Action>>()
  for (const f of files.values()) {
    if (!f.text.includes('createContext')) continue
    for (const declaration of f.all('VariableDeclaration')) {
      const value = declaration.getChild('Equals')?.nextSibling
      if (!value || !/^(?:React\.)?createContext\b/.test(f.read(value))) continue
      const context = f.read(declaration.getChild('VariableDefinition'))
      const provider = single(
        f
          .all('JSXOpenTag')
          .filter((n) => f.read(n.getChild('JSXMemberExpression')) === context + '.Provider'),
      )
      const prop = provider
        ?.getChildren('JSXAttribute')
        .find((p) => f.read(p.getChild('JSXIdentifier')) === 'value')
      const obj = prop?.getChild('JSXEscape')?.firstChild?.nextSibling
      if (!obj || !provider) continue
      const members = fields(f, obj)
      if (!members) continue
      for (const call of f.all('CallExpression')) {
        if (
          !/^(?:React\.)?useContext$/.test(f.read(call.firstChild)) ||
          f.read(argsOf(call)[0]) !== context
        )
          continue
        const hook = f.context(call)
        if (!/^use[A-Z]/.test(hook.name)) continue
        const key = f.read(call.parent?.getChild('VariableDefinition'))
        if (
          call.parent?.name !== 'ReturnStatement' &&
          (!key ||
            !f
              .all('ReturnStatement')
              .some((r) => f.context(r).id === hook.id && f.read(r.firstChild?.nextSibling) === key))
        )
          continue
        const actions = new Map<string, Action>()
        for (const p of members.getChildren('Property')) {
          const name = f.read(p.firstChild)
          const binding = f.local(f.read(p.lastChild), f.line(p))
          if (!name || binding?.symbolType !== 'function') continue
          actions.set(name, {
            value: binding,
            refs: [
              f.proof(call, 'Context consumer'),
              f.proof(declaration, 'Context declaration'),
              f.proof(provider, 'Context provider'),
              f.proof(p, 'Provided action'),
            ],
          })
        }
        if (actions.size) hooks.set(hook.id, actions)
      }
    }
  }
  const consumers = new Map<string, Consumer[]>()
  if (hooks.size)
    for (const f of files.values()) {
      if (!/[jt]sx?$/.test(f.path)) continue
      for (const variable of f.all('VariableDeclaration')) {
        const pattern = variable.getChild('ObjectPattern')
        const call = variable.getChild('CallExpression')
        if (!pattern || !call) continue
        const name = f.read(call.firstChild)
        const hook = resolveSymbol(files, f, name)
        const provided = hook && hooks.get(hook.id)
        if (!provided) continue
        const scope = enclosing(variable, 'Block', 'Script')
        if (!scope) continue
        const consumed = new Map<string, Action>()
        const imp = f.bindings.get(name)
        for (const member of pattern.getChildren('PatternProperty')) {
          const key = f.read(member.firstChild)
          const alias = f.read(member.getChild('VariableDefinition'))
          const action = provided.get(key)
          if (action && alias)
            consumed.set(alias, {
              value: action.value,
              refs: [
                f.proof(variable, 'Action from hook'),
                ...(imp ? [f.proof(imp.line, 'Hook import')] : []),
                ...action.refs,
              ],
            })
        }
        consumers.set(f.path, [
          ...(consumers.get(f.path) || []),
          { from: f.line(variable), to: f.facts.lineAt(scope.to), actions: consumed },
        ])
      }
    }
  return (f: SourceFile, name: string, line: number) => {
    const matches = consumers
      .get(f.path)
      ?.filter((c) => c.from <= line && c.to >= line && c.actions.has(name))
    return matches && single(matches)?.actions.get(name)
  }
}
