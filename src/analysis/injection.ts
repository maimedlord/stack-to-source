import type { SyntaxNode } from '@lezer/common'
import type { Proof } from '../model'
import { namedArgs, type MountCall } from './wiring'
import { argsOf, enclosing, resolveSymbol, single, type Sources, type SourceFile } from './source'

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

// Route factories can pass a callable into a registration function, where
// a nested handler closes over it. Only follow a single explicit binding.
// The caller still has to verify the entire body of the callback.
export function registrationCallback(
  files: Sources,
  mounts: MountCall[],
  f: SourceFile,
  call: SyntaxNode,
) {
  const name = f.read(call.firstChild)
  if (call.firstChild?.name !== 'VariableName' || argsOf(call).length) return
  const fn = enclosing(call, 'FunctionDefinition')
  const outer = fn && enclosing(fn, 'FunctionDefinition')
  if (!fn || !outer) return
  const params = (n: SyntaxNode) =>
    n
      .getChild('ParamList')
      ?.getChildren('VariableName')
      .filter((p) => ['(', ',', '*', '**'].includes(p.prevSibling?.name || '')) || []
  if (params(fn).some((p) => f.read(p) === name)) return
  const index = params(outer).findIndex((p) => f.read(p) === name)
  if (
    index < 0 ||
    f
      .all('AssignStatement')
      .some((n) => n.from > outer.from && n.to < outer.to && f.read(n.firstChild) === name)
  )
    return
  const mount = single(
    mounts.filter((m) => m.target.file === f.path && m.target.span?.start === f.line(outer)),
  )
  if (!mount) return
  const { caller: source } = mount
  const args = argsOf(mount.call)
  if (args.some((a) => ['AssignOp', '*', '**'].includes(a.name))) return
  const arg = args[index]
  if (arg?.name !== 'VariableName') return
  const token = source.read(arg)
  const factory = enclosing(mount.call, 'FunctionDefinition')
  const refs = [
    f.proof(call, 'Registered callback'),
    f.proof(outer, 'Registration parameter'),
    source.proof(arg, 'Callback passed here'),
  ]
  let value = arg
  const p = factory && params(factory).find((p) => source.read(p) === token)
  if (p && factory) {
    const name = source.read(factory.getChild('VariableName'))
    const pos = params(factory).findIndex((v) => v.from === p.from)
    // An explicit factory argument in this application can bypass the default.
    for (const use of source.all('CallExpression')) {
      if (source.read(use.firstChild) !== name) continue
      const supplied = argsOf(use)
      const kw = supplied.findIndex((a) => a.name === 'AssignOp')
      const positional = kw < 0 ? supplied.length : kw - 1
      if (supplied.some((a) => a.name === '*' || a.name === '**')) return
      const argument = positional > pos ? supplied[pos] : namedArgs(source, use).get(token)
      if (!argument) continue
      // A nested application can receive the identical factory parameter.
      // Only a direct forward within this same scope preserves the default.
      if (
        argument.name !== 'VariableName' ||
        source.read(argument) !== token ||
        enclosing(use, 'FunctionDefinition')?.from !== factory.from
      )
        return
      refs.push(source.proof(argument, 'Original callback forwarded'))
    }
    const op = p.nextSibling?.name === 'TypeDef' ? p.nextSibling.nextSibling : p.nextSibling
    const fallback = op?.name === 'AssignOp' ? op.nextSibling : undefined
    if (fallback?.name !== 'VariableName') return
    value = fallback
    refs.push(source.proof(value, 'Factory callback default'))
  }
  const provider = source.read(value)
  if (
    source
      .all('AssignStatement')
      .some(
        (n) =>
          [token, provider].includes(source.read(n.firstChild)) &&
          (n.parent?.name === 'Script' || (factory && n.from > factory.from && n.to < factory.to)),
      )
  )
    return
  const imp = source.pythonImport(provider, source.context(mount.call), value.from)
  if (imp === null || (imp && !imp.binding)) return
  const target = imp?.binding
    ? resolveSymbol(files, source, provider, imp.binding)
    : source.local(provider, source.line(value))
  if (!target?.file || !target.span || target.symbolType !== 'function') return
  const body = files.get(target.file)
  const def = body?.all('FunctionDefinition').find((n) => body.line(n) === target.span!.start)
  if (!body || !def || params(def).length) return
  if (imp) refs.push(source.proof(imp.line, 'Callback import'))
  refs.push(body.proof(def, 'Callback definition'))
  return { target, refs, usesDefault: !!p }
}
