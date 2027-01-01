import type { SyntaxNode } from '@lezer/common'
import type { Proof } from '../model'
import { resolveSymbol, single, type Sources, type SourceFile } from './source'

// A FastAPI parameter alias can live in a different module than both the
// provider and the mapped class. Resolve the imports from the defining file.
export function parameterSource(files: Sources, f: SourceFile, type: SyntaxNode) {
  const token = f.read(type).match(/^:\s*["']?([\w.]+)["']?\s*$/)?.[1]
  if (!token) return
  const direct = resolveSymbol(files, f, token)
  const binding = f.bindings.get(token.split('.')[0])
  const refs: Proof[] = [f.proof(type, 'Parameter type')]
  if (binding) refs.push(f.proof(binding.line, 'Type import'))
  if (direct?.symbolType === 'class') return { cls: direct, refs, provider: undefined }
  const file = binding ? files.get(binding.target) : f
  if (!file || !file.text.includes('Annotated')) return
  const name = binding?.name === '*' ? token.split('.')[1] : binding?.name || token
  const def = single(
    file
      .all('AssignStatement')
      .filter((n) => n.parent?.name === 'Script' && file.read(n.firstChild) === name),
  )
  if (!def) return
  const annotation = file.read(def.getChild('AssignOp')?.nextSibling)
  const match = annotation.match(/^Annotated\[\s*([\w.]+)\s*,\s*Depends\(\s*([\w.]+)\s*\)\s*,?\s*\]$/)
  if (!match) return
  const imported = (sources: string[], key: string) =>
    file.facts.imports.some(
      (i) => sources.includes(i.spec) && i.bindings.some((b) => b.name === key && b.local === key),
    )
  if (!imported(['typing', 'typing_extensions'], 'Annotated') || !imported(['fastapi'], 'Depends'))
    return
  const cls = resolveSymbol(files, file, match[1])
  const provider = resolveSymbol(files, file, match[2])
  if (
    cls?.symbolType !== 'class' ||
    provider?.symbolType !== 'function' ||
    !provider.span ||
    !provider.file
  )
    return
  const source = files.get(provider.file)!
  const fn = single(
    source.all('FunctionDefinition').filter((n) => source.line(n) === provider.span!.start),
  )
  const returned = source.read(fn?.getChild('TypeDef')).match(/^->\s*["']?([\w.]+)["']?\s*$/)?.[1]
  if (!fn || !returned || resolveSymbol(files, source, returned)?.id !== cls.id) return
  refs.push(file.proof(def, 'Annotated dependency'), source.proof(fn, 'Dependency provider'))
  for (const key of [match[1], match[2]]) {
    const imp = file.bindings.get(key.split('.')[0])
    if (imp) refs.push(file.proof(imp.line, 'Dependency import'))
  }
  return { cls, refs, provider }
}
