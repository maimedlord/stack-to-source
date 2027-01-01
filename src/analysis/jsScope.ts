import type { SyntaxNode } from '@lezer/common'
import type { SourceFile } from './source'

// Only descend into binding patterns. Definitions in a default value or
// a nested callback do not introduce names in the surrounding scope.
export function shadowed(f: Pick<SourceFile, 'read'>, n: SyntaxNode, name: string) {
  function binds(node: SyntaxNode | null): boolean {
    if (!node) return false
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.name === 'VariableDefinition' && f.read(child) === name) return true
      if (['ArrayPattern', 'ObjectPattern', 'PatternProperty'].includes(child.name) && binds(child))
        return true
    }
    return false
  }
  for (let p = n.parent; p; p = p.parent) {
    if (binds(p.getChild('ParamList'))) return true
    if (
      p.name === 'Block' &&
      (p.getChildren('VariableDeclaration').some(binds) ||
        p
          .getChildren('FunctionDeclaration')
          .some((fn) => f.read(fn.getChild('VariableDefinition')) === name))
    )
      return true
  }
  return false
}
