import type { Item, Link, Model, Proof } from '../model'
import type { Sources } from './source'
import { computedResponse, explicitResult, routeDecorator } from './computed'
import { registrationCallback } from './injection'
import type { MountCall } from './wiring'

// Terminal proof is opt-in. An unresolved call is a gap, even if the handler
// returns JSON. Only simple data responses and explicit file metadata qualify.
export function responseProof(
  model: Model,
  sources: Sources,
  children: Map<string, Link[]>,
  handler: Item,
  mounts: MountCall[] = [],
) {
  const active = new Set<string>()
  const refs: Proof[] = []
  let files = false
  let usesDefault = false
  function inspect(item: Item): boolean {
    if (active.has(item.id) || active.size >= 5 || !item.file?.endsWith('.py') || !item.span)
      return false
    active.add(item.id)
    const f = sources.get(item.file)!
    const span = item.span
    const fn = f
      .all('FunctionDefinition')
      .find(
        (n) =>
          f.read(n.getChild('VariableName')) === item.name &&
          f.line(n.parent?.name === 'DecoratedStatement' ? n.parent : n) === span.start,
      )
    const body = fn?.getChild('Body')
    if (!fn || !body || !explicitResult(body)) return false
    if (
      fn.parent?.name === 'DecoratedStatement' &&
      fn.parent.getChildren('Decorator').some((d) => item !== handler || !routeDecorator(f, d))
    )
      return false
    const returns = f.all('ReturnStatement').filter((n) => f.context(n).id === item.id)
    if (!returns.length) return false
    const lines = f.text
      .split('\n')
      .slice(span.start - 1, span.end)
      .join('\n')
    if (/\b(?:Depends|yield|await|raise|with|lambda|exec|eval|import|global|nonlocal)\b/.test(lines))
      return false
    const links = children.get(item.id) || []
    const calls = f.all('CallExpression').filter((c) => f.context(c).id === item.id)
    for (const n of calls) {
      const name = f.read(n.firstChild)
      const link = links.find(
        (l) => l.evidence?.line === f.line(n) && model.items.get(l.to)?.name === name.split('.').at(-1),
      )
      if (link) {
        if (!inspect(model.items.get(link.to)!)) return false
        refs.push(f.proof(n, 'Response helper'))
        continue
      }
      if (/^(?:[\w.]+\.)?(?:is_file|read_bytes|stat)$/.test(name)) {
        files = true
        refs.push(f.proof(n, 'File metadata'))
        continue
      }
      if (/^(?:hashlib\.)?sha(?:256|512)(?:\([\w.]+\(\)\)\.hexdigest)?$/.test(name)) continue
      if (/^(?:len|sorted|list|tuple|str|int|bool|float|range|abs|round)$/.test(name)) {
        if (
          f.pythonImport(name, item, n.from) !== undefined ||
          fn
            .getChild('ParamList')
            ?.getChildren('VariableName')
            .some((p) => f.read(p) === name) ||
          f
            .all('AssignStatement')
            .some(
              (a) =>
                f.read(a.firstChild) === name &&
                (a.parent?.name === 'Script' || f.context(a).id === item.id),
            )
        )
          return false
        continue
      }
      const callback = registrationCallback(sources, mounts, f, n)
      if (callback) {
        const calculation = computedResponse(model, sources, children, callback.target)
        if (!calculation) return false
        usesDefault ||= callback.usesDefault
        refs.push(...callback.refs, ...calculation.refs)
        continue
      }
      if (name === 'time' || name === 'time.time') {
        const imp = f.pythonImport('time', item, n.from)
        if (imp?.spec !== 'time' || imp.binding || imp.name !== (name === 'time' ? 'time' : '*'))
          return false
        continue
      }
      if (/^[A-Z_][A-Z_\d]*\.(?:items|keys|values|get)$/.test(name)) {
        const declaration = f
          .all('AssignStatement')
          .find(
            (a) =>
              f.read(a.firstChild) === name.split('.')[0] &&
              ['DictionaryExpression', 'ArrayExpression', 'TupleExpression'].includes(
                a.getChild('AssignOp')?.nextSibling?.name || '',
              ),
          )
        if (declaration) {
          refs.push(f.proof(declaration, 'Static data'))
          continue
        }
      }
      return false
    }
    for (const ret of returns) {
      const expr = ret.firstChild?.nextSibling
      if (!expr) return false
      if (
        ![
          'DictionaryExpression',
          'ArrayExpression',
          'TupleExpression',
          'String',
          'Number',
          'Boolean',
          'None',
          'CallExpression',
          'DictionaryComprehensionExpression',
          'ListComprehensionExpression',
        ].includes(expr.name)
      )
        return false
      if (
        !calls.length &&
        /\b[a-zA-Z_]\w*(?:\.[\w.]+)?\b/.test(
          f.read(expr).replace(/"[^"]*"|'[^']*'|\b(?:True|False|None)\b/g, ''),
        )
      )
        return false
    }
    refs.push(...returns.map((r) => f.proof(r, 'Response returned')))
    active.delete(item.id)
    return true
  }
  if (!inspect(handler)) return
  const last = refs.pop()!
  return { label: files ? 'File metadata' : 'Data response', refs: [last, ...refs], usesDefault }
}

// A write to a verified instance dictionary is a real destination. No claims
// about other branches or the absence of runtime side effects are necessary.
export function memoryProof(item: Item, sources: Sources) {
  if (!item.file?.endsWith('.py') || !item.span) return
  const f = sources.get(item.file)!
  const cls = f.symbols.find(
    (c) => c.symbolType === 'class' && c.span!.start < item.span!.start && c.span!.end >= item.span!.end,
  )
  if (!cls) return
  const init = f.symbols.find(
    (fn) => fn.name === '__init__' && fn.span!.start > cls.span!.start && fn.span!.end <= cls.span!.end,
  )
  if (!init) return
  const assignments = f.all('AssignStatement')
  for (const binding of assignments) {
    const field = f.read(binding.firstChild)
    if (!/^self\.\w+$/.test(field) || f.context(binding).id !== init.id) continue
    if (!/^(?:\{\s*\}|dict\(\s*\))$/.test(f.read(binding.getChild('AssignOp')?.nextSibling))) continue
    const mutations = assignments.filter(
      (a) => f.context(a).id === item.id && f.read(a.firstChild).startsWith(field + '['),
    )
    const changes = f
      .all('CallExpression')
      .filter(
        (n) =>
          f.context(n).id === item.id &&
          ['.pop', '.update', '.clear', '.setdefault'].some((op) => f.read(n.firstChild) === field + op),
      )
    const mutation = mutations[0] || changes[0]
    if (!mutation) continue
    if (
      assignments.some(
        (a) =>
          f.line(a) > cls.span!.start &&
          f.line(a) <= cls.span!.end &&
          f.read(a.firstChild) === field &&
          !/^(?:\{|dict\s*\()/.test(f.read(a.getChild('AssignOp')?.nextSibling)),
      )
    )
      continue
    return [f.proof(mutation, 'In-memory update'), f.proof(binding, 'Dictionary initialized here')]
  }
}

// Point to the actual return and, when directly delegated, its helper.
// These are review links only. A complex calculation can have side effects.
export function reviewResponse(sources: Sources, handler: Item, links: Link[], model: Model) {
  if (!handler.file || !handler.span) return
  const f = sources.get(handler.file)
  if (!f) return
  const results = f.all('ReturnStatement').filter((r) => f.context(r).id === handler.id)
  if (!results.length) return
  const refs = results.slice(0, 4).map((r) => f.proof(r, 'Handler return'))
  const value = results.length === 1 ? results[0].firstChild?.nextSibling : null
  if (value?.name !== 'CallExpression') return { refs }
  const name = f.read(value.firstChild).split('.').at(-1)
  const calls = links.filter(
    (l) => l.evidence?.line === f.line(value) && model.items.get(l.to)?.name === name,
  )
  const fn = calls.length === 1 ? model.items.get(calls[0].to) : undefined
  const helper = fn?.file && sources.get(fn.file)
  if (!helper || !fn?.span) return { refs }
  const returns = helper.all('ReturnStatement').filter((r) => helper.context(r).id === fn.id)
  refs.push(...returns.slice(0, 4).map((r) => helper.proof(r, 'Return from ' + fn.name)))
  return { refs, via: fn.name }
}
