import type { SyntaxNode } from '@lezer/common'
import { dirname } from '../model'
import type { Define, Facts } from './parse'
import type { Linker } from './build'
import { enclosing, single, type SourceFile, type Sources } from './source'

function receiver(n: SyntaxNode) {
  const first = n.getChild('Parameters')?.getChild('Parameter')
  return {
    variable: first?.getChild('DefName'),
    type: first?.getChild('TypeName') || first?.getChild('PointerType')?.getChild('TypeName'),
  }
}
export function goDeclarations(text: string, facts: Facts, define: Define) {
  const read = (n?: SyntaxNode | null) => (n ? text.slice(n.from, n.to) : '')
  facts.tree!.iterate({
    enter(ref) {
      if (!['FunctionDecl', 'MethodDecl', 'TypeSpec'].includes(ref.name)) return
      const n = ref.node
      const method = n.name === 'MethodDecl'
      const name = method ? read(n.getChild('FieldName')) : read(n.getChild('DefName'))
      if (!name) return
      const type = method && read(receiver(n).type)
      define(
        type ? type + '.' + name : name,
        method ? 'method' : n.name === 'TypeSpec' ? 'type' : 'function',
        facts.lineAt(n.from),
        facts.lineAt(n.to - 1),
      )
    },
  })
}

// Package-level Go functions are visible across files in the same directory.
// Calls on a receiver additionally require its declared type. Ignore dynamic
// dispatch, shadowed names and duplicate build-tag alternatives.
export function goLinks(files: Sources, link: Linker) {
  const packages = new Map<string, SourceFile[]>()
  for (const f of files.values()) {
    if (f.file.lang !== 'Go' || !f.facts.tree) continue
    const pkg = f.read(f.facts.tree.topNode.getChild('PackageClause')?.getChild('DefName'))
    if (!pkg) continue
    const key = dirname(f.path) + '#' + pkg
    packages.set(key, [...(packages.get(key) || []), f])
  }
  for (const group of packages.values()) {
    const definitions = new Map<string, SourceFile[]>()
    for (const f of group)
      for (const s of f.symbols)
        if (s.symbolType === 'function' || s.symbolType === 'method')
          definitions.set(s.name, [...(definitions.get(s.name) || []), f])
    for (const f of group) {
      const locals = new Map<number, Set<string>>()
      const calls: SyntaxNode[] = []
      f.facts.tree!.iterate({
        enter(ref) {
          if (ref.name === 'CallExpr') calls.push(ref.node)
          if (ref.name !== 'DefName') return
          const n = ref.node,
            owner = enclosing(n, 'FunctionDecl', 'MethodDecl')
          if (
            !owner ||
            n.parent?.name === 'FunctionDecl' ||
            (n.from === receiver(owner).variable?.from && owner.name === 'MethodDecl')
          )
            return
          if (!locals.has(owner.from)) locals.set(owner.from, new Set())
          locals.get(owner.from)!.add(f.read(n))
        },
      })
      for (const call of calls) {
        const token = call.firstChild
        const owner = enclosing(call, 'FunctionDecl', 'MethodDecl')
        if (!token || !owner) continue
        let name = f.read(token)
        const refs = [f.proof(f.facts.tree!.topNode.getChild('PackageClause')!, 'Go package')]
        if (token.name === 'SelectorExpr' && owner.name === 'MethodDecl') {
          const { variable, type } = receiver(owner)
          if (
            !type ||
            !variable ||
            f.read(token.firstChild) !== f.read(variable) ||
            locals.get(owner.from)?.has(f.read(variable))
          )
            continue
          name = f.read(type) + '.' + f.read(token.lastChild)
          refs.push(f.proof(type, 'Method receiver'))
        } else if (token.name !== 'VariableName' || locals.get(owner.from)?.has(name)) continue
        const target = single(
          (definitions.get(name) || []).filter(
            (t) => f.path.endsWith('_test.go') || !t.path.endsWith('_test.go'),
          ),
        )
        if (!target) continue
        if (f !== target)
          refs.push(target.proof(target.facts.tree!.topNode.getChild('PackageClause')!, 'Same package'))
        link(
          f.owner(f.line(call)),
          target.symbol(name),
          'calls',
          'calls',
          f.path,
          f.line(call),
          undefined,
          refs,
        )
      }
    }
  }
}
