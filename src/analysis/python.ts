import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import { argsOf, resolveSymbol, single, testFile, type SourceFile, type Sources } from './source'
import { parameterSource } from './injection'
import type { MountCall } from './wiring'

type Type = { cls: Item; refs: Proof[] }
type Edge = {
  injected?: boolean
  threaded?: boolean
  file: SourceFile
  node: SyntaxNode
  from: Item
  target: Item
  refs: Proof[]
}
const evidence = (refs: Proof[]) =>
  [...new Map(refs.map((p) => [p.file + ':' + p.line, p])).values()].slice(0, 10)

// Infer receiver identities from constructors, annotations and parameter
// passing. Never resolve a method by looking for its name across the project.
export function pythonCalls(files: Sources, mounts: MountCall[]) {
  const types = new Map<string, Map<string, Type>>()
  const dependencies = new Map<string, Map<string, Proof[]>>()
  const parameters = new Map<string, string[]>()
  const scopes = new Map<string, Item[]>()
  const pending: { file: SourceFile; node: SyntaxNode; from: Item; name: string; thread?: Proof[] }[] =
    []
  const edges: Edge[] = []
  const aliases: {
    file: SourceFile
    fn: Item
    scope: Item
    field: string
    source: string
    ref: Proof
  }[] = []
  const own = (f: SourceFile, s: Item) => {
    if (!scopes.has(s.id)) {
      const parents = s.span
        ? f.symbols
            .filter(
              (t) =>
                t.span!.start < s.span!.start &&
                t.span!.end >= s.span!.end &&
                ['function', 'class', 'route'].includes(t.symbolType!),
            )
            .reverse()
        : []
      scopes.set(s.id, [s, ...parents, f.file])
    }
    return scopes.get(s.id)!
  }
  const key = (s: Item, name: string) => s.id + '\0' + name
  function bind(s: Item, name: string, value: Type) {
    const k = key(s, name)
    let all = types.get(k)
    if (!all) types.set(k, (all = new Map()))
    if (all.has(value.cls.id)) return false
    all.set(value.cls.id, value)
    return true
  }
  function receiver(f: SourceFile, fn: Item, name: string): Type | undefined {
    const [root, ...rest] = name.split('.')
    let found: Type | undefined
    for (const scope of own(f, fn)) {
      if (root === 'self' && scope.symbolType === 'class') {
        found = { cls: scope, refs: [] }
        break
      }
      const t = types.get(key(scope, root))
      if (t) {
        if (t.size !== 1) return
        found = t.values().next().value
        break
      }
      if (root !== 'self' && parameters.get(scope.id)?.includes(root)) break
    }
    for (const field of rest) {
      if (!found) return
      const t = types.get(key(found.cls, field))
      if (t?.size !== 1) return
      const next: Type = t.values().next().value!
      found = { ...next, refs: evidence([...found.refs, ...next.refs]) }
    }
    return found
  }
  function method(cls: Item, name: string) {
    const f = files.get(cls.file!)!
    return single(
      f.symbols.filter(
        (s) =>
          s.name === name &&
          s.span!.start > cls.span!.start &&
          s.span!.end <= cls.span!.end &&
          own(f, s)[1]?.id === cls.id,
      ),
    )
  }
  function instance(f: SourceFile, token: string, source: SyntaxNode): Type | undefined {
    const cls = resolveSymbol(files, f, token)
    if (!cls?.file || cls.symbolType !== 'class') return
    const imp = f.bindings.get(token.split('.')[0])
    return {
      cls,
      refs: [f.proof(source, 'Receiver type'), ...(imp ? [f.proof(imp.line, 'Class import')] : [])],
    }
  }
  for (const f of files.values()) {
    if (!f.path.endsWith('.py')) continue
    for (const fn of f.all('FunctionDefinition')) {
      const start = f.line(fn.parent?.name === 'DecoratedStatement' ? fn.parent : fn)
      const owner = f.symbols.find(
        (s) => s.span?.start === start && s.name === f.read(fn.getChild('VariableName')),
      )
      if (!owner) continue
      const params = fn.getChild('ParamList')
      const names: string[] = []
      for (const p of params?.getChildren('VariableName') || []) {
        if (!['(', ',', '*', '**'].includes(p.prevSibling?.name || '')) continue
        const name = f.read(p)
        names.push(name)
        const type = p.nextSibling?.name === 'TypeDef' ? p.nextSibling : undefined
        if (type) {
          const token = f.read(type).match(/^:\s*["']?([\w.]+)/)?.[1]
          const value = token && instance(f, token, type)
          if (value) bind(owner, name, value)
          else if (owner.symbolType === 'route') {
            const dep = parameterSource(files, f, type)
            if (dep?.provider) {
              bind(owner, name, dep)
              if (!dependencies.has(owner.id)) dependencies.set(owner.id, new Map())
              dependencies.get(owner.id)!.set(name, dep.refs)
              // Only follow injection as a data source if it supplies the
              // response itself. Auth middleware alone cannot prove storage.
              const returned = single(fn.getChild('Body')?.getChildren('ReturnStatement') || [])
              if (
                returned &&
                f.read(returned.lastChild) === name &&
                !f
                  .all('AssignStatement')
                  .some((a) => a.from > fn.from && a.to < returned.from && f.read(a.firstChild) === name)
              ) {
                edges.push({
                  file: f,
                  node: returned,
                  from: owner,
                  target: dep.provider,
                  refs: dep.refs,
                  injected: true,
                })
              }
            }
          }
        }
        const eq = (type || p).nextSibling
        const def = eq?.name === 'AssignOp' ? eq.nextSibling : null
        if (!def || def.name !== 'CallExpression' || !/(?:^|\.)Depends$/.test(f.read(def.firstChild)))
          continue
        const provider = f.read(argsOf(def)[0])
        const target = resolveSymbol(files, f, provider)
        if (!target?.file || !target.span) continue
        const imp = f.bindings.get(provider.split('.')[0])
        const refs = [
          f.proof(def, 'Injected dependency'),
          ...(imp ? [f.proof(imp.line, 'Provider import')] : []),
          files.get(target.file)!.proof(target.span.start, 'Dependency provider'),
        ]
        if (!dependencies.has(owner.id)) dependencies.set(owner.id, new Map())
        dependencies.get(owner.id)!.set(name, refs)
        const providerFile = files.get(target.file)!
        const fnNode = providerFile
          .all('FunctionDefinition')
          .find((n) => providerFile.line(n) === target.span!.start)
        const ann = providerFile.read(fnNode?.getChild('TypeDef')).match(/->\s*["']?([\w.]+)/)?.[1]
        let injected = ann ? instance(providerFile, ann, fnNode!) : undefined
        if (!injected && target.symbolType === 'class') injected = instance(f, provider, def)
        if (!injected && fnNode) {
          const returned = single(fnNode.getChild('Body')?.getChildren('ReturnStatement') || [])
          const constructed = returned?.getChild('CallExpression')
          if (constructed)
            injected = instance(providerFile, providerFile.read(constructed.firstChild), constructed)
        }
        if (injected) bind(owner, name, { cls: injected.cls, refs: [...refs, ...injected.refs] })
      }
      parameters.set(owner.id, names)
    }
    for (const a of f.all('AssignStatement')) {
      const name = f.read(a.firstChild)
      if (!/^(?:self\.)?\w+$/.test(name)) continue
      const fn = f.context(a)
      const scope = name.startsWith('self.') ? own(f, fn).find((s) => s.symbolType === 'class') : fn
      if (!scope) continue
      const field = name.replace(/^self\./, '')
      const annotation = a.getChild('TypeDef')
      const v = a.getChild('AssignOp')?.nextSibling
      const init =
        v?.name === 'BinaryExpression' &&
        f.read(v.firstChild) === name &&
        f.read(v.firstChild?.nextSibling) === 'or'
          ? v.lastChild
          : v
      const ref =
        annotation?.firstChild?.nextSibling || (init?.name === 'CallExpression' ? init.firstChild : null)
      const t = ref ? instance(f, f.read(ref).replace(/^['"]|['"]$/g, ''), a) : undefined
      if (t) bind(scope, field, t)
      if (init && /^(?:self\.)?\w+$/.test(f.read(init)))
        aliases.push({
          file: f,
          fn,
          scope,
          field,
          source: f.read(init),
          ref: f.proof(a, 'Receiver assignment'),
        })
    }
    for (const node of f.all('CallExpression')) {
      const original = f.read(node.firstChild)
      const library = f.facts.imports.find((imp) =>
        imp.bindings.some(
          (b) =>
            (['fastapi.concurrency', 'starlette.concurrency'].includes(imp.spec) &&
              b.name === 'run_in_threadpool' &&
              b.local === original) ||
            (imp.spec === 'asyncio' &&
              (b.name === '*'
                ? original === b.local + '.to_thread'
                : b.name === 'to_thread' && b.local === original)),
        ),
      )
      const callback = library ? argsOf(node)[0] : undefined
      const name = callback ? f.read(callback) : original
      if (!/^[\w.]+$/.test(name)) continue
      const thread =
        library && callback
          ? [f.proof(callback, 'Thread pool callback'), f.proof(library.line, 'Thread pool import')]
          : undefined
      const from = f.context(node)
      const [base, member] = name.split('.')
      const imported = f.pythonImport(base, from, node.from)
      if (imported === null) continue
      const binding = imported?.binding
      if (member && binding?.name !== '*') {
        pending.push({ file: f, node, from, name, thread })
        continue
      }
      if (parameters.get(from.id)?.includes(base)) continue
      const definition = binding
        ? resolveSymbol(files, f, name, binding)
        : !imported
          ? f.symbol(name)
          : undefined
      if (!definition) continue
      const constructor = definition.symbolType === 'class'
      const target = constructor ? method(definition, '__init__') : definition
      if (!target || !['function', 'route'].includes(target.symbolType!)) continue
      // A bare call cannot refer to an instance method just because the file
      // contains a class with a method of the same name.
      const parent = own(files.get(target.file!)!, target)[1]
      if (
        !constructor &&
        (parent?.symbolType === 'class' || (parent?.kind === 'symbol' && !own(f, from).includes(parent)))
      )
        continue
      edges.push({
        file: f,
        node,
        from,
        target,
        threaded: !!thread,
        refs: [...(thread || []), ...(binding ? [f.proof(binding.line, 'Imported binding')] : [])],
      })
    }
  }
  for (const m of mounts)
    edges.push({
      file: m.caller,
      node: m.call,
      from: m.caller.context(m.call),
      target: m.target,
      refs: m.refs,
    })
  function pass(edge: Edge) {
    const { target, file, node, from } = edge
    // A fixture can invoke application code. Its argument types are not
    // evidence for other callers of that code.
    if (testFile(file.path) && !testFile(target.file!)) return false
    const params = parameters.get(target.id) || []
    let changed = false
    const args = argsOf(node).slice(edge.threaded ? 1 : 0)
    let pos = params[0] === 'self' ? 1 : 0
    for (let i = 0; i < args.length; i++) {
      const kw = args[i + 1]?.name === 'AssignOp'
      const name = kw ? file.read(args[i]) : params[pos++]
      if (kw) i += 2
      if (!name || !args[i]) continue
      const token = file.read(args[i])
      const dep = dependencies.get(from.id)?.get(token)
      if (dep) edge.refs = evidence([...edge.refs, ...dep])
      if (!/^\w+(?:\.\w+)?$/.test(token)) continue
      const value = receiver(file, from, token)
      if (value)
        changed =
          bind(target, name, {
            cls: value.cls,
            refs: evidence([file.proof(node, 'Receiver passed here'), ...edge.refs, ...value.refs]),
          }) || changed
    }
    return changed
  }
  // Pass type identities to imported helpers and closures. A parameter with
  // two candidate classes is left unresolved instead of choosing one.
  for (let round = 0; round < 6; round++) {
    let changed = false
    for (const edge of edges) changed = pass(edge) || changed
    // Assignments such as self.repo = repo become resolvable only after
    // propagating the constructor arguments from their invocation.
    for (const a of aliases) {
      const value = receiver(a.file, a.fn, a.source)
      if (value)
        changed =
          bind(a.scope, a.field, { cls: value.cls, refs: evidence([a.ref, ...value.refs]) }) || changed
    }
    if (!changed) break
  }
  for (const { file: f, node, from, name, thread } of pending) {
    const recv = receiver(f, from, name.slice(0, name.lastIndexOf('.')))
    if (!recv) continue
    const target = method(recv.cls, name.split('.').at(-1)!)
    if (!target) continue
    const dep = dependencies.get(from.id)?.get(name.split('.')[0]) || []
    const edge = {
      file: f,
      node,
      from,
      target,
      threaded: !!thread,
      refs: evidence([...(thread || []), ...dep, ...recv.refs]),
    }
    pass(edge)
    edges.push(edge)
  }
  return { edges, dependencies }
}
