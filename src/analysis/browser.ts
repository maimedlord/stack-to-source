import { shadowed } from './jsScope'
import { componentTargets, spreadObject } from './components'
import type { ContextActions } from './context'
import { browserEvent, jsFunction, propCallback } from './parse'
import type { SyntaxNode } from '@lezer/common'
import type { Item, Link, Proof, Origin } from '../model'
import type { Client } from './http'
import { requestTarget } from './http'
import { Expressions, httpVerb, parameters, type Call, type FunctionSite } from './expressions'
import {
  argsOf,
  enclosing,
  resolveSymbol,
  single,
  testFile,
  type Applications,
  type SourceFile,
  type Sources,
} from './source'

export function originOf(c: Client): Origin {
  const path = c.site?.file || c.path
  if (testFile(path)) return 'test'
  if (
    /(?:^|\/)(?:jobs?|tasks?|cron|workers?|background|schedulers?)(?:\/|\.|$)|(?:^|\/)[^/]+[._-](?:worker|job|task)\./i.test(
      path,
    )
  )
    return 'job'
  if (
    c.req.browser &&
    (c.req.inline ||
      /\.html?$/i.test(path) ||
      c.trigger ||
      /\.[jt]sx$|(?:^|\/)(?:frontend|web|website|client|ui|www|browser|pages|components)(?:\/|$)/i.test(
        path,
      ))
  )
    return 'browser'
  return 'client'
}
type Site = { file: SourceFile; node: SyntaxNode; owner: Item }
function link(c: Call): Link {
  return {
    from: c.owner.id,
    to: c.target.item.id,
    kind: 'calls',
    label: 'calls',
    evidence: { file: c.file.path, line: c.file.line(c.node) },
    supporting: c.refs,
  }
}
function inEffect(s: Site) {
  for (let n = s.node.parent; n; n = n.parent) {
    if (n.name === 'FunctionDeclaration' || n.name === 'MethodDeclaration') break
    if (
      n.name === 'CallExpression' &&
      /^(?:React\.)?use(?:Layout)?Effect$/.test(s.file.read(n.firstChild))
    )
      return n
  }
}
function swrImport(f: SourceFile, n: SyntaxNode) {
  const token = n.firstChild
  const name = f.read(token?.name === 'InstantiationExpression' ? token.firstChild : token)
  if (!/^[\w$]+$/.test(name)) return
  return f.facts.imports.find(
    (imp) => imp.spec === 'swr' && imp.bindings.some((b) => b.local === name && b.name === 'default'),
  )
}
function inline(s: Site): Client['trigger'] {
  const f = s.file
  const swr = swrImport(f, s.node)
  if (swr && s.owner.span && /^[A-Z]/.test(s.owner.name))
    return {
      title: s.owner.name + ' · SWR',
      detail:
        'This component subscribes to the request key. SWR calls its fetcher when it loads or revalidates the data.',
      node: s.owner.id,
      refs: [
        f.proof(s.node, 'SWR subscription'),
        f.proof(swr.line, 'SWR import'),
        f.proof(s.owner.span.start, 'Component definition'),
      ],
    }
  for (let n = s.node.parent; n; n = n.parent) {
    if (n.name === 'FunctionDeclaration' || n.name === 'MethodDeclaration') break
    if (n.name === 'JSXAttribute') {
      const event = f.read(n.getChild('JSXIdentifier'))
      if (!browserEvent(event)) return
      const label = n.parent?.nextSibling
      const aria = n.parent
        ?.getChildren('JSXAttribute')
        .find((a) => f.read(a.getChild('JSXIdentifier')) === 'aria-label')
      const name =
        (label?.name === 'JSXText' ? f.read(label).trim().slice(0, 64) : '') ||
        (aria && f.read(aria).match(/=\s*["']([^"']+)["']/)?.[1])
      return {
        node: s.owner.id,
        title: name || event,
        detail: 'The ' + event + ' callback contains this call.',
        refs: [f.proof(n, 'Event binding')],
      }
    }
    if (n.name === 'CallExpression' && /\.addEventListener$/.test(f.read(n.firstChild))) {
      const event = f.read(argsOf(n)[0]).match(/^["']([\w.:-]+)["']$/)?.[1]
      if (event)
        return {
          node: s.owner.id,
          title: event,
          detail: 'The ' + event + ' listener contains this call.',
          refs: [f.proof(n, 'Browser listener')],
        }
    }
  }
}
type Prop = { value: Item; refs: Proof[] }
const js = (f: SourceFile) =>
  !!f.facts.template || ['TypeScript', 'TSX', 'JSX', 'JavaScript'].includes(f.file.lang!)
function functionIndex(files: Sources, contexts: ContextActions) {
  const fns = new Map<string, FunctionSite>()
  const props = new Map<string, Prop[]>()
  const renders = new Map<string, Proof[]>()
  const forwards: { key: string; parent: string; ref: Proof }[] = []
  for (const f of files.values()) {
    if (!js(f)) continue
    for (const { name, node } of f.facts.objectMethods || []) {
      const item = f.symbol(name)
      if (item) fns.set(item.id, { file: f, item, node, params: parameters(f, node) })
    }
    for (const n of [...f.all('FunctionDeclaration'), ...f.all('VariableDeclaration')]) {
      const fn = n.name === 'FunctionDeclaration' ? n : jsFunction(n, f.read)
      if (!fn) continue
      const name = f.read(n.getChild('VariableDefinition'))
      const item = f.symbols.find((s) => s.name === name && s.span?.start === f.line(n))
      if (item) fns.set(item.id, { file: f, item, node: fn, params: parameters(f, fn) })
    }
    for (const tag of [...f.all('JSXOpenTag'), ...f.all('JSXSelfClosingTag')]) {
      for (const { component, refs: selection } of componentTargets(files, f, tag)) {
        if (testFile(f.path) && !testFile(component.file!)) continue
        const evidence = f.proof(tag, 'Component render')
        renders.set(component.id, [...(renders.get(component.id) || []), evidence])
        const declared: { attr: SyntaxNode; key: string; binding: string }[] = []
        for (const attr of tag.getChildren('JSXAttribute')) {
          const key = f.read(attr.getChild('JSXIdentifier'))
          const binding = f.read(attr.getChild('JSXEscape')).match(/^\{\s*(\w+)\s*\}$/)?.[1]
          if (binding) declared.push({ attr, key, binding })
          const inline = propCallback(attr, f.read)
          if (inline) {
            const item = f.symbols.find((s) => s.name === inline.name && s.span?.start === f.line(attr))
            if (item) {
              fns.set(item.id, { file: f, item, node: inline.fn, params: parameters(f, inline.fn) })
              const dest = component.id + '#' + key
              props.set(dest, [
                ...(props.get(dest) || []),
                { value: item, refs: [f.proof(attr, 'Inline callback prop'), ...selection] },
              ])
            }
          }
        }
        for (const spread of tag.getChildren('JSXSpreadAttribute')) {
          const object = spreadObject(f, spread)
          for (const attr of object?.getChildren('Property') || []) {
            const key = f.read(attr.firstChild),
              binding = f.read(attr.lastChild)
            if (/^\w+$/.test(key) && /^\w+$/.test(binding)) declared.push({ attr, key, binding })
          }
        }
        for (const { attr, key, binding } of declared) {
          const value = f.bindings.has(binding)
            ? resolveSymbol(files, f, binding)
            : f.local(binding, f.line(attr))
          const fromHook = contexts(f, binding, f.line(attr))
          const dest = component.id + '#' + key
          if (fromHook) {
            props.set(dest, [
              ...(props.get(dest) || []),
              {
                value: fromHook.value,
                refs: [f.proof(attr, 'Action passed as a prop'), ...fromHook.refs],
              },
            ])
            continue
          }
          if (!value) {
            const parent = f.context(tag)
            if (parent.kind === 'symbol')
              forwards.push({
                key: dest,
                parent: parent.id + '#' + binding,
                ref: f.proof(attr, 'Forwarded prop'),
              })
            continue
          }
          props.set(dest, [
            ...(props.get(dest) || []),
            { value, refs: [f.proof(attr, 'Function passed as a prop'), evidence, ...selection] },
          ])
        }
      }
    }
  }
  for (let round = 0; round < 5; round++) {
    let changed = false
    for (const { key, parent, ref } of forwards)
      for (const prop of props.get(parent) || []) {
        const targets = props.get(key) || []
        if (targets.some((p) => p.value === prop.value)) continue
        targets.push({ value: prop.value, refs: [ref, ...prop.refs] })
        props.set(key, targets)
        changed = true
      }
    if (!changed) break
  }
  // A child may hand a destructured callback directly to a DOM element:
  // <button onClick={onCreate}>. Require a unique rendered prop binding.
  const controls = new Map<string, NonNullable<Client['trigger']>>()
  for (const { item, file, node } of fns.values()) {
    if (!/^[A-Z]/.test(item.name) || !file.facts.triggers.length) continue
    const pattern = node.getChild('ParamList')?.getChild('ObjectPattern')
    if (!pattern) continue
    for (const t of file.facts.triggers) {
      const param = pattern.getChildren('PatternProperty').find((p) => file.read(p) === t.handler)
      if (!param || file.owner(t.line).id !== item.id) continue
      const prop = single(props.get(item.id + '#' + t.handler) || [])
      if (!prop || controls.has(prop.value.id)) continue
      const attr = file
        .all('JSXAttribute')
        .find(
          (n) =>
            file.line(n) === t.line &&
            file.read(n.getChild('JSXIdentifier')) === t.event &&
            !!n.parent?.getChild('JSXBuiltin') &&
            file.read(n.getChild('JSXEscape')).replace(/\s/g, '') === '{' + t.handler + '}',
        )
      if (!attr) continue
      controls.set(prop.value.id, {
        node: item.id,
        title: t.label || t.event,
        detail: 'The DOM event invokes the callback passed to ' + item.name + '.',
        refs: [file.proof(attr, 'Event binding'), file.proof(param, 'Callback prop'), ...prop.refs],
      })
    }
  }
  const incoming = new Map<string, Call[]>()
  const transports: Site[] = []
  for (const f of files.values()) {
    if (!js(f)) continue
    const hasSWR = f.facts.imports.some((i) => i.spec === 'swr')
    for (const node of f.all('CallExpression')) {
      const name = f.read(node.firstChild)
      if (hasSWR && swrImport(f, node)) {
        const [key, fetcher] = argsOf(node)
        if (!key || !fetcher || fetcher.name !== 'VariableName') continue
        const token = f.read(fetcher)
        const imp = f.bindings.get(token)
        const value = imp ? resolveSymbol(files, f, token) : f.local(token, f.line(node))
        const target = value && fns.get(value.id)
        if (!target || target.params.length !== 1) continue
        const list = incoming.get(target.item.id) || []
        list.push({
          file: f,
          node,
          owner: f.context(node),
          target,
          refs: [
            f.proof(fetcher, 'SWR fetcher binding'),
            ...(imp ? [f.proof(imp.line, 'Fetcher import')] : []),
          ],
        })
        incoming.set(target.item.id, list)
        continue
      }
      if (!/^[\w$]+(?:\.[\w$]+)?$/.test(name)) continue
      const owner = f.context(node)
      const site = { file: f, node, owner }
      if (
        /^(?:(?:window\.)?fetch|(?:axios|http|client)\.(?:get|post|patch|put|delete|options|head))$/.test(
          name,
        )
      ) {
        transports.push(site)
        continue
      }
      const imp = f.bindings.get(name.split('.')[0])
      if (imp && name.includes('.') && shadowed(f, node, name.split('.')[0])) continue
      const value = imp ? resolveSymbol(files, f, name) : f.local(name, f.line(node))
      let choices: Prop[] = value
        ? [{ value, refs: imp ? [f.proof(imp.line, 'Imported binding')] : [] }]
        : []
      const action = !value && contexts(f, name, f.line(node))
      if (action) choices = [action]
      // A destructured prop can supply a transport to a nested function.
      for (const fn of f.symbols
        .filter((s) => s.span!.start <= f.line(node) && s.span!.end >= f.line(node))
        .reverse()) {
        const desc = fns.get(fn.id)
        if (!desc) continue
        const param = desc.params.find(
          (p) =>
            p.name === name ||
            (p.name.startsWith('{') &&
              p.name
                .slice(1, -1)
                .split(',')
                .some((k) => k.trim() === name)),
        )
        if (!param) continue
        choices = [
          ...new Map((props.get(fn.id + '#' + name) || []).map((p) => [p.value.id, p])).values(),
        ]
        break
      }
      for (const { value, refs } of choices) {
        const target = fns.get(value.id)
        if (!target || target.item.id === owner.id) continue
        const list = incoming.get(target.item.id) || []
        list.push({ ...site, target, refs })
        incoming.set(target.item.id, list)
        // A reference passed as data is not a call. Only connect it if the
        // receiving function invokes the corresponding formal parameter.
        const args = argsOf(node)
        for (const [i, p] of target.params.entries()) {
          const arg = args[i]
          if (!arg || arg.name !== 'VariableName' || !/^\w+$/.test(p.name)) continue
          const callback = f.local(f.read(arg), f.line(arg))
          const fn = callback && fns.get(callback.id)
          if (!fn || fn.params.length || fn.item.id === owner.id) continue
          const invoked = target.file
            .all('CallExpression')
            .find(
              (c) =>
                target.file.read(c.firstChild) === p.name &&
                target.file.context(c).id === target.item.id,
            )
          if (!invoked) continue
          const callbacks = incoming.get(fn.item.id) || []
          callbacks.push({
            ...site,
            target: fn,
            refs: [
              ...refs,
              target.file.proof(target.node, 'Callback receiver'),
              target.file.proof(invoked, 'Callback invocation'),
            ],
          })
          incoming.set(fn.item.id, callbacks)
        }
      }
    }
  }
  return { fns, incoming, transports, renders, controls }
}

// Expand a request helper from its actual invocation sites. Substitutions are
// local to one call chain, so callers sharing a helper cannot share arguments.
export function browserClients(
  files: Sources,
  apps: Applications,
  clients: Client[],
  warnings: string[],
  bound: Set<string>,
  contexts: ContextActions,
) {
  const { fns, incoming, transports, renders, controls } = functionIndex(files, contexts)
  const used = new Set<Client>()
  const expanded: Client[] = []
  const requests = new Map<string, Client>()
  // Only literal calls are in the first-pass list. A dynamic call on the
  // same line must not consume a neighboring literal's URL or event binding.
  const byOffset = new Map<string, Client>()
  for (const c of clients)
    if (c.req.browser && c.req.offset !== undefined) byOffset.set(c.path + ':' + c.req.offset, c)
  const effect = (s: Site, chain: Call[], site: Site, via: Link[]): Client['trigger'] => {
    // A hook is an effect origin only if an actual effect encloses the API
    // invocation. Merely calling a function named useSomething is insufficient.
    const effect = inEffect(s)
    if (!effect) return
    const owner = site.owner
    const component = site.file.symbols
      .filter(
        (fn) =>
          fn.span!.start <= site.file.line(site.node) &&
          fn.span!.end >= site.file.line(site.node) &&
          /^[A-Z]/.test(fn.name),
      )
      .at(-1)
    if (!component && !/^[A-Z]/.test(owner.name)) return
    const refs = [
      site.file.proof(site.node, chain.length ? 'Hook invocation' : 'Effect request'),
      s.file.proof(effect, 'React effect'),
    ]
    if (component) {
      refs.push(site.file.proof(component.span!.start, 'Component definition'))
      const render = single(renders.get(component.id) || [])
      if (render) refs.push(render)
    }
    if (chain.length && via.length && chain[0].owner.id !== via[0].from) return
    return {
      node: owner.id,
      title: (component || owner).name + ' effect',
      detail: 'React runs this effect when the component mounts or its dependencies change.',
      refs,
    }
  }
  let budget = 4800,
    limited = false
  for (const transport of transports) {
    const { file: f, node, owner } = transport
    const line = f.line(node)
    const original = byOffset.get(f.path + ':' + node.from)
    const args = argsOf(node)
    const url = args[0]
    if (!url) continue
    const isFetch = /^(?:window\.)?fetch$/.test(f.read(node.firstChild))
    const method = isFetch ? 'GET' : f.read(node.firstChild).split('.')[1].toUpperCase()
    const fn = fns.get(owner.id)
    const params = fn?.params.filter((p) => /^[\w$]+$/.test(p.name)) || []
    const body = f.read(node)
    const dependent =
      params.some((p) => body.split(/[^\w$]+/).includes(p.name)) && (!original || !!original.req.dynamic)
    const updates: (Client & { offset: number })[] = []
    function visit(chain: Call[], choices: boolean[] = []) {
      if (chain.length > 7 || updates.length >= 250 || --budget < 0) {
        limited = true
        return
      }
      const expr = new Expressions(files, fns)
      const env = expr.apply(chain)
      const path = expr.path({ file: f, node: url, env }, choices)
      const resolved = isFetch && args[1] ? expr.method({ file: f, node: args[1], env }) : method
      const verb = typeof resolved === 'string' ? resolved : undefined
      const valid = httpVerb(verb)
      const site = chain[0] || transport
      const caller = site.owner
      const deps = fns.get(caller.id)?.params.filter((p) => /^[\w$]+$/.test(p.name)) || []
      const forwarded = chain.length
        ? deps.some((p) =>
            argsOf(site.node).some((a) => {
              const raw = site.file.read(a)
              if (raw === p.name) return true
              if (raw.split(/[^\w$]+/).includes(p.name))
                return !path || path.includes('{' + p.name + '}')
              return (
                a.name === 'VariableName' &&
                site.file.all('VariableDeclaration').some(
                  (n) =>
                    site.file.read(n.getChild('VariableDefinition')) === raw &&
                    n.to < a.from &&
                    site.file.context(n).id === site.owner.id &&
                    site.file
                      .read(n)
                      .split(/[^\w$]+/)
                      .includes(p.name),
                )
              )
            }),
          )
        : dependent
      const parents = (incoming.get(caller.id) || []).filter(
        (c) => !chain.some((l) => l.owner.id === c.owner.id) && c.owner.id !== owner.id,
      )
      if (
        forwarded &&
        parents.length &&
        chain.length < 7 &&
        (!chain.length || !path || !valid || expr.fork || /\{[\w$]+\}/.test(path)) &&
        !inline(site)
      ) {
        for (const p of parents) visit([p, ...chain])
        return
      }

      if (expr.fork && choices.length < 3) {
        visit(chain, [...choices, true])
        visit(chain, [...choices, false])
        return
      }
      if (expr.skipped) {
        const guard = chain.find((c) => {
          const n = enclosing(c.node, 'IfStatement')
          const token = c.file.read(argsOf(c.node)[0])
          return (
            n &&
            /^\w+$/.test(token) &&
            c.file.read(n.getChild('ParenthesizedExpression')).replace(/[()\s]/g, '') === token
          )
        })
        if (guard) return
      }
      let value = path || original?.req.url
      if (!value && chain.length) value = f.read(url).match(/^\s*["'`](\.?\/[^"'`]*)["'`]/)?.[1]
      if (!value) return
      let reason: string | undefined
      if (value.startsWith('./')) {
        const root = apps.home(site.file.path)
        if (root) expr.refs.push(root)
        else reason = 'The relative request has no proven application base URL.'
        value = value.slice(1)
      }
      const target = requestTarget(value)
      if (!target || target.path.includes('..') || target.path.includes('\\')) return
      const via = chain.map(link)
      let trigger = inline(site)
      for (const n of [...chain, transport]) trigger ??= effect(n, chain, site, via)
      if (!trigger) {
        // Several controls may reach the same call. Keep one evidenced path
        // per request site. Never splice together multiple callers.
        const queue = [{ owner: site.owner, trail: [] as Link[] }]
        const expanded = new Set<string>()
        let found = false
        for (let i = 0; i < queue.length && i < 100 && !trigger && !found; i++) {
          const { owner, trail } = queue[i]
          if (expanded.has(owner.id) || trail.length >= 7) continue
          const control = controls.get(owner.id)
          if (control) {
            trigger = control
            via.unshift(...trail)
            break
          }
          if (bound.has(owner.id) && trail.length) {
            via.unshift(...trail)
            found = true
            break
          }
          expanded.add(owner.id)
          for (const parent of incoming.get(owner.id) || []) {
            if (testFile(parent.file.path) && !testFile(site.file.path)) continue
            const calls = [link(parent), ...trail]
            const candidate = inline(parent) || effect(parent, [], parent, [])
            if (candidate) {
              trigger = candidate
              via.unshift(...calls)
              break
            }
            if (/^use[A-Z]/.test(parent.owner.name) && inEffect(parent)) {
              for (const hook of incoming.get(parent.owner.id) || []) {
                if (testFile(hook.file.path)) continue
                const hookLink = link(hook)
                const mount = effect(parent, [hook], hook, [hookLink])
                if (!mount) continue
                trigger = mount
                via.unshift(hookLink, ...calls)
                break
              }
              if (trigger) break
            }
            queue.push({ owner: parent.owner, trail: calls })
          }
        }
      }
      if (
        original &&
        !chain.length &&
        !original.req.dynamic &&
        !dependent &&
        requestTarget(original.req.url)
      ) {
        if (!original.req.inline && (trigger || via.length)) {
          original.trigger = trigger
          original.via = via
        }
        return
      }
      const unresolvedPath =
        !path ||
        !!reason ||
        expr.fork ||
        expr.skipped ||
        (!chain.length && dependent && !!original?.req.dynamic && /\{[\w$]+\}/.test(value))
      // Do not cross-product independent method and URL branches. Their
      // predicates can be correlated, so invented combinations are unsafe.
      const methods =
        !unresolvedPath && !choices.length && Array.isArray(resolved) ? resolved : undefined
      const unresolved = unresolvedPath || !valid
      if (!unresolvedPath && !valid)
        reason =
          'The HTTP method is dynamic. Check the request options and the arguments passed to the helper. No handler was assumed.'
      if (!reason && unresolved && valid)
        reason =
          'The request path is dynamic. Its final URL depends on a value that could not be resolved from source.'
      const req = {
        ...original?.req,
        url: target.port ? value : target.path,
        method: valid ? verb! : '?',
        line,
        browser: true,
        dynamic: unresolved,
      }
      updates.push({
        path: f.path,
        from: owner,
        req,
        via,
        trigger,
        reason,
        methods,
        unresolvedMethodOnly: !unresolvedPath && !valid,
        support: expr.refs,
        offset: site.node.from,
        site: { file: site.file.path, line: site.file.line(site.node) },
      })
    }
    visit([])
    if (updates.length) {
      if (original) used.add(original)
      for (const update of updates) {
        const key = [
          update.site?.file,
          update.offset,
          update.from.id,
          update.methods?.map((m) => m.method).join('/') || update.req.method,
          update.req.url,
        ].join(' ')
        const existing = requests.get(key)
        if (existing) {
          if (existing.req.line !== update.req.line)
            existing.support?.push(f.proof(update.req.line, 'Additional transport call'))
          // Same browser invocation, same endpoint, alternate prop wiring.
          if (update.req.line === existing.req.line)
            for (const via of update.via || []) {
              if (via.evidence && !existing.via?.some((v) => v.from === via.from && v.to === via.to))
                existing.support?.push(
                  { ...via.evidence, label: 'Alternative caller' },
                  ...(via.supporting || []),
                )
            }
          continue
        }
        requests.set(key, update)
        expanded.push(update)
      }
    }
  }
  if (limited)
    warnings.push('Client analysis reached its expansion limit. Some request sites may be missing.')
  return [...clients.filter((c) => !used.has(c)), ...expanded].sort(
    (a, b) => Number(originOf(b) === 'browser') - Number(originOf(a) === 'browser'),
  )
}
