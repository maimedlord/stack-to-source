import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import type { Client } from './http'
import {
  argsOf,
  enclosing,
  resolveSymbol,
  single,
  testFile,
  type SourceFile,
  type Sources,
} from './source'
import { shadowed } from './jsScope'
import { browserEvent } from './parse'

export const callable = (n: SyntaxNode) =>
  n.firstChild?.name === 'InstantiationExpression' ? n.firstChild.firstChild : n.firstChild
function sourceOf(f: SourceFile, node: SyntaxNode, spec: string, allowed: string[]) {
  const name = f.read(callable(node))
  return f.facts.imports.find(
    (i) =>
      i.spec === spec &&
      i.bindings.some((b) => b.local === name && allowed.includes(b.name)) &&
      !shadowed(f, node, name),
  )
}
function field(f: SourceFile, o: SyntaxNode | undefined, name: string) {
  return single((o?.getChildren('Property') || []).filter((p) => f.read(p.firstChild) === name))
}
const within = (n: SyntaxNode, parent?: SyntaxNode | null) =>
  !!parent && parent.from <= n.from && n.to <= parent.to

function dispatch(f: SourceFile, component: Item, binding: string, refs: Proof[]): Client['trigger'] {
  for (const call of f.all('CallExpression')) {
    if (![binding + '.mutate', binding + '.mutateAsync'].includes(f.read(callable(call)))) continue
    const handler = f.context(call)
    for (const attr of f.all('JSXAttribute')) {
      const event = f.read(attr.getChild('JSXIdentifier'))
      const escape = attr.getChild('JSXEscape')
      if (!escape || !browserEvent(event) || f.owner(f.line(attr)).id !== component.id) continue
      const evidence: Proof[] = [f.proof(attr, 'Event binding')]
      if (!within(call, escape)) {
        const text = f.read(escape)
        const wrapper = text.match(/^\{\s*(?:([\w$]+)\.)?handleSubmit\(\s*([\w$]+)\s*[,)]/)
        const direct = text.match(/^\{\s*([\w$]+)\s*\}$/)
        const name = wrapper?.[2] || direct?.[1]
        if (!name || f.local(name, f.line(attr))?.id !== handler.id) continue
        if (wrapper) {
          const form = f.all('CallExpression').find((c) => {
            if (f.context(c).id !== component.id || !sourceOf(f, c, 'react-hook-form', ['useForm']))
              return false
            const decl = enclosing(c, 'VariableDeclaration')
            return wrapper[1]
              ? f.read(decl?.getChild('VariableDefinition')) === wrapper[1]
              : !!decl
                  ?.getChild('ObjectPattern')
                  ?.getChildren('PatternProperty')
                  .some((p) => f.read(p) === 'handleSubmit')
          })
          if (!form) continue
          evidence.push(f.proof(form, 'Form controller'))
        }
        evidence.push(f.proof(handler.span!.start, 'Submit handler'))
      }
      return {
        node: component.id,
        title: component.name + ' · ' + event,
        detail: 'This event invokes the mutation through the cited callback.',
        refs: [...evidence, f.proof(call, 'Mutation dispatch'), ...refs],
      }
    }
  }
}

// A hook declaration is not a user action. Look for a component that calls
// the hook, including when the hook passes a mutation back to its caller.
function* consumers(files: Sources, f: SourceFile, hook: Item, mutation?: string) {
  if (/^[A-Z]/.test(hook.name)) {
    yield { file: f, component: hook, binding: mutation, refs: [] as Proof[] }
    return
  }
  if (!/^use[A-Z]/.test(hook.name)) return
  const expr = f
    .all('ReturnStatement')
    .find((ret) => f.context(ret).id === hook.id && ret.getChild('ObjectExpression'))
  if (mutation) {
    const returned = field(f, expr?.getChild('ObjectExpression') || undefined, mutation)
    if (!returned || f.read(returned.lastChild) !== mutation) return
  }
  for (const source of files.values()) {
    if (source.path !== f.path && ![...source.bindings.values()].some((b) => b.target === f.path))
      continue
    if (!/\.[jt]sx?$/.test(source.path) || testFile(source.path)) continue
    for (const n of source.all('CallExpression')) {
      const token = source.read(callable(n))
      if (!/^use[A-Z]/.test(token) || resolveSymbol(files, source, token)?.id !== hook.id) continue
      const component = source.context(n)
      if (!component.span || !/^[A-Z]/.test(component.name)) continue
      const prop = n.parent
        ?.getChild('ObjectPattern')
        ?.getChildren('PatternProperty')
        .find((p) => source.read(p.firstChild) === mutation)
      if (mutation && !prop) continue
      const imp = source.bindings.get(token)
      const refs = [
        source.proof(n, 'Component calls custom hook'),
        ...(imp ? [source.proof(imp.line, 'Hook import')] : []),
      ]
      if (mutation && expr) refs.push(f.proof(expr, 'Mutation returned by hook'))
      yield { file: source, component, binding: prop ? source.read(prop.lastChild) : undefined, refs }
    }
  }
}

export function reactQueryTrigger(files: Sources, f: SourceFile, call: SyntaxNode): Client['trigger'] {
  if (!f.text.includes('@tanstack/')) return
  const owner = f.context(call)
  for (const n of f.all('CallExpression')) {
    const name = f.read(callable(n))
    const adapter = sourceOf(f, n, '@tanstack/react-query', [
      'useQuery',
      'useSuspenseQuery',
      'useMutation',
    ])
    if (!adapter) continue
    const mutation = adapter.bindings.some((b) => b.local === name && b.name === 'useMutation')
    const refs = [
      f.proof(n, mutation ? 'Mutation registration' : 'React Query subscription'),
      f.proof(adapter.line, 'React Query import'),
    ]
    let options = argsOf(n)[0]
    if (options?.name === 'CallExpression') {
      const factory = f.local(f.read(callable(options)), f.line(options))
      if (!factory) continue
      const ret = single(f.all('ReturnStatement').filter((r) => f.context(r).id === factory.id))
      const object = ret?.getChild('ObjectExpression')
      if (!object) continue
      refs.push(f.proof(options, 'Query options invocation'), f.proof(ret!, 'Query options returned'))
      options = object
    }
    if (
      options?.name !== 'ObjectExpression' ||
      f.read(field(f, options, 'enabled')?.lastChild) === 'false'
    )
      continue
    const property = field(f, options, mutation ? 'mutationFn' : 'queryFn')
    if (!property) continue
    const fn = property.lastChild
    if (!within(call, fn)) {
      const handler = f.read(fn)
      if (!handler || f.local(handler, f.line(property))?.id !== owner.id) continue
    }
    refs.push(f.proof(property, mutation ? 'Mutation callback' : 'Query callback'))
    const hook = f.context(n)
    const binding = mutation ? f.read(n.parent?.getChild('VariableDefinition')) : undefined
    if (mutation && !binding) continue
    for (const use of consumers(files, f, hook, binding)) {
      const proofs = [...use.refs, ...refs]
      if (!mutation)
        return {
          title: use.component.name + ' · query',
          node: use.component.id,
          detail:
            'The component subscribes to this query. React Query invokes its query function when enabled.',
          refs: proofs,
        }
      const trigger = dispatch(use.file, use.component, use.binding!, proofs)
      if (trigger) return trigger
    }
  }
  const property = enclosing(call, 'Property')
  const route = property?.parent?.parent?.parent
  if (
    property &&
    route?.name === 'CallExpression' &&
    route.firstChild?.name === 'CallExpression' &&
    ['beforeLoad', 'loader'].includes(f.read(property.firstChild))
  ) {
    const adapter = sourceOf(f, route.firstChild, '@tanstack/react-router', [
      'createFileRoute',
      'createRootRoute',
    ])
    if (adapter)
      return {
        node: owner.id,
        title: 'Route navigation',
        detail: 'The route loader runs this request during navigation.',
        refs: [
          f.proof(property, 'Route callback'),
          f.proof(route, 'Route registration'),
          f.proof(adapter.line, 'Router import'),
        ],
      }
  }
}
