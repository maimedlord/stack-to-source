import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { children, resolveSymbol, single, type SourceFile, type Sources } from './source'

type Component = { component: Item; refs: Proof[] }
function constant(f: SourceFile, name: string, use: SyntaxNode) {
  const bindings = f
    .all('VariableDeclaration')
    .filter(
      (v) =>
        f.read(v.firstChild) === 'const' &&
        f.read(v.getChild('VariableDefinition')) === name &&
        v.to < use.from,
    )
  return single(bindings)?.getChild('Equals')?.nextSibling
}

// A JSX tag can be selected from an imported, static component registry.
// Each record identifies a possible component, not the active screen.
export function componentTargets(files: Sources, f: SourceFile, tag: SyntaxNode): Component[] {
  const name = f.read(tag.getChild('JSXIdentifier'))
  if (!/^[A-Z]/.test(name)) return []
  const component = f.bindings.has(name) ? resolveSymbol(files, f, name) : f.local(name, f.line(tag))
  if (component) return [{ component, refs: [] }]
  const lookup = constant(f, name, tag)
  const access = lookup && f.read(lookup).match(/^(\w+)\[\w+\](?:\[(\d+)\])?$/)
  if (!lookup || !access) return []
  const imp = f.bindings.get(access[1])
  const owner = imp ? files.get(imp.target) : f
  if (!owner) return []
  const records = owner
    .all('VariableDeclaration')
    .filter(
      (n) =>
        owner.read(n.firstChild) === 'const' &&
        owner.read(n.getChild('VariableDefinition')) === (imp?.name || access[1]),
    )
  const obj = single(records)?.getChild('ObjectExpression')
  if (!obj) return []
  const result: Component[] = []
  for (const p of obj.getChildren('Property').slice(0, 80)) {
    const value = p.lastChild
    const target = access[2]
      ? children(value).filter((n) => !['[', ',', ']'].includes(n.name))[Number(access[2])]
      : value
    if (!target || target.name !== 'VariableName') continue
    const component = resolveSymbol(files, owner, owner.read(target))
    if (!component) continue
    const refs = [f.proof(lookup, 'Component selection'), owner.proof(p, 'Registered component')]
    if (imp) refs.push(f.proof(imp.line, 'Registry import'))
    const binding = owner.bindings.get(owner.read(target))
    if (binding) refs.push(owner.proof(binding.line, 'Component import'))
    result.push({ component, refs })
  }
  return result
}
export function spreadObject(f: SourceFile, n: SyntaxNode) {
  const literal = n.getChild('ObjectExpression')
  if (literal) return literal
  const name = f.read(n.getChild('VariableName'))
  const object = name && constant(f, name, n)
  if (object && object.name === 'ObjectExpression') return object
}
