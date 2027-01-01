import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { children, single, type SourceFile, type Sources } from './source'

type Reader = (n: SyntaxNode | null) => string
const exportKey = /^(?:module\.exports(?:\.([\w$]+))?|exports\.([\w$]+))$/

export function exportedFunction(n: SyntaxNode, read: Reader) {
  const key = read(n.firstChild).match(exportKey)
  if (!key || !['ArrowFunction', 'FunctionExpression'].includes(n.lastChild?.name || '')) return
  return key[1] || key[2] || 'module.exports'
}

// Never import a module to find out what it exports. Resolve only static,
// relative require calls and reject local shadowing or reassigned bindings.
export function requireBindings(call: SyntaxNode, read: Reader) {
  const parent = call.parent
  if (
    !parent ||
    parent.name !== 'VariableDeclaration' ||
    parent.parent?.name !== 'Script' ||
    parent.getChildren('Equals').length !== 1 ||
    read(parent.firstChild) !== 'const' ||
    !parent.getChild('CallExpression')
  )
    return []
  const name = read(parent.getChild('VariableDefinition'))
  if (name) return [{ name: 'default', local: name }]
  const pattern = parent.getChild('ObjectPattern')
  return (pattern?.getChildren('PatternProperty') || []).flatMap((p) => {
    const local = read(p.getChild('VariableDefinition'))
    const name = read(p.getChild('PropertyName')) || local
    return name && local && !p.getChild('Equals') ? [{ name, local }] : []
  })
}
type Match = { item: Item; refs: Proof[]; condition?: string }
type Locate = (path: string, spec: string) => string | undefined

export function commonModules(files: Sources, locate: Locate) {
  const cache = new Map<string, Match[]>()
  function resolve(path: string, name: string, depth = 0): Match[] {
    const key = path + '\0' + name
    if (cache.has(key)) return cache.get(key)!
    const f = files.get(path)
    if (!f || depth >= 6) return []
    cache.set(key, [])
    const matches = readExports(f, name, depth)
    cache.set(key, matches)
    return matches
  }
  function readExports(f: SourceFile, name: string, depth: number): Match[] {
    const assignments = f.all('AssignmentExpression').filter((n) => {
      const dest = f.read(n.firstChild)
      return dest === 'module.exports' || dest === 'exports.' + name || dest === 'module.exports.' + name
    })
    function target(n: SyntaxNode): Match[] {
      const rhs = n.lastChild!
      const ref = f.proof(n, 'CommonJS export')
      const exp = exportedFunction(n, f.read)
      if (exp) {
        if ((exp === 'module.exports' ? 'default' : exp) !== name) return []
        const item = f.symbol(exp)
        return item ? [{ item, refs: [ref] }] : []
      }
      const whole = f.read(n.firstChild) === 'module.exports'
      if (whole && rhs.name === 'CallExpression') {
        const spec = f.read(rhs).match(/^require\(\s*['"](\.[^'"]+)['"]\s*\)$/)?.[1]
        const file = spec && locate(f.path, spec)
        if (!file) return []
        return resolve(file, name, depth + 1).map((m) => ({ ...m, refs: [ref, ...m.refs] }))
      }
      let local = ''
      if (whole && rhs.name === 'ObjectExpression') {
        const members = rhs.getChildren('Property')
        if (members.some((p) => p.firstChild?.name === 'Spread')) return []
        const prop = single(members.filter((p) => f.read(p.firstChild) === name))
        if (!prop) return []
        local = f.read(prop.lastChild)
        ref.line = f.line(prop)
      } else if (rhs.name === 'VariableName' && (!whole || name === 'default')) local = f.read(rhs)
      const item = local && f.symbol(local)
      return item ? [{ item, refs: [ref] }] : []
    }
    if (assignments.length === 1 && assignments[0].parent?.parent?.name === 'Script')
      return target(assignments[0])
    // A two-way module switch has two *possible* source paths. Never guess
    // which environment value is active or silently drop an unresolved side.
    if (assignments.length !== 2) return []
    function parent(n: SyntaxNode) {
      const p = n.parent?.parent
      return p?.name === 'Block' ? p.parent : p
    }
    const test = parent(assignments[0])
    if (
      !test ||
      test.name !== 'IfStatement' ||
      test.parent?.name !== 'Script' ||
      parent(assignments[1])?.from !== test.from ||
      !test.getChild('else')
    )
      return []
    const value = f
      .read(test.getChild('ParenthesizedExpression'))
      .match(/^\(\s*process\.env\.(\w+)\s*\)$/)?.[1]
    const arms = children(test)
      .slice(2)
      .filter((n) => n.name !== 'else')
    if (
      !value ||
      arms.length !== 2 ||
      !assignments.every((a, i) => a.from >= arms[i].from && a.to <= arms[i].to)
    )
      return []
    const matches = assignments.map((n) => single(target(n)))
    if (!matches[0] || !matches[1] || matches.some((m) => m?.condition)) return []
    return matches.map((m, i) => {
      const condition = value + (i === 0 ? ' is nonempty' : ' is empty or unset')
      return {
        item: m!.item,
        condition,
        refs: [f.proof(test, 'Conditional export · ' + condition), ...m!.refs],
      }
    })
  }
  return resolve
}
