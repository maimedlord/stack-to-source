import type { SyntaxNode } from '@lezer/common'
import type { Item, Proof } from '../model'
import type { Client, Binding } from './http'
import { requestTarget } from './http'
import { callable, reactQueryTrigger } from './reactQuery'
import { argsOf, enclosing, single, type SourceFile, type Sources } from './source'
import { shadowed } from './jsScope'

type Transport = {
  file: SourceFile
  owner: Item
  verb: string
  path: string
  url: SyntaxNode
  refs: Proof[]
  options?: string
}
const identifier = /^[\w$]+$/
function operations(files: Sources) {
  const routes = new Map<string, Transport[]>()
  for (const f of files.values()) {
    if (!f.all('MethodDeclaration').length || !/\burl\s*:/.test(f.text)) continue
    for (const n of f.all('CallExpression')) {
      const expr = callable(n)
      if (expr?.name !== 'MemberExpression') continue
      const method = f.read(expr.lastChild)
      if (!/^(?:get|post|put|delete|patch|head|options)$/.test(method)) continue
      const receiver = f.read(expr.firstChild).replace(/\s/g, '')
      const fallback = receiver.match(/^\((\w+)\??\.client\?\?(\w+)\)$/)
      const client = fallback?.[2] || receiver
      const binding = f.bindings.get(client)
      if (!binding || !identifier.test(client)) continue
      const fn = enclosing(n, 'MethodDeclaration')
      const cls = fn?.parent?.parent
      if (
        !fn?.getChild('static') ||
        cls?.name !== 'ClassDeclaration' ||
        cls.parent?.name !== 'ExportDeclaration'
      )
        continue
      const name = f.read(cls.getChild('VariableDefinition'))
      const member = f.read(fn.getChild('PropertyDefinition'))
      const owner = f.symbols.find((s) => s.name === member && s.span?.start === f.line(fn))
      const argument = argsOf(n)[0]
      if (!owner || argument?.name !== 'ObjectExpression') continue
      const props = argument.getChildren('Property')
      const prop = single(props.filter((p) => f.read(p.firstChild) === 'url'))
      const url = prop?.lastChild
      const path = f.read(url).match(/^["'](\/[^'"]*)["']$/)?.[1]
      if (!prop || !url || !path || !requestTarget(path)) continue
      const spreads = props.filter((p) => p.from > prop.from && p.firstChild?.name === 'Spread')
      const options = f.read(fn.getChild('ParamList')?.getChild('VariableDefinition'))
      if (spreads.some((p) => f.read(p.lastChild) !== options) || (fallback && fallback[1] !== options))
        continue
      const refs = [
        f.proof(n, 'Client method'),
        f.proof(binding.line, 'HTTP client import'),
        f.proof(cls, 'Service class'),
      ]
      const def = files.get(binding.target)
      const init =
        def &&
        single(
          def
            .all('VariableDeclaration')
            .filter((v) => def.read(v.getChild('VariableDefinition')) === binding.name),
        )
      const create = init?.getChild('CallExpression')
      if (
        !init ||
        !def ||
        !create ||
        !/(?:^|\.)(?:createClient|createHttpClient)$/.test(def.read(callable(create))) ||
        shadowed(f, n, client)
      )
        continue
      refs.push(def.proof(init, 'HTTP client definition'))
      const key = f.path + '#' + name + '.' + member
      const values = routes.get(key) || []
      values.push({
        file: f,
        owner,
        verb: method.toUpperCase(),
        path,
        url,
        refs,
        options: spreads.length || fallback ? options : undefined,
      })
      routes.set(key, values)
    }
  }
  return routes
}

// A generated method by itself is not a request. Keep the exact invocation,
// re-export chain, browser trigger, HTTP verb and literal URL together.
export function generatedClients(files: Sources): Client[] {
  const routes = operations(files),
    result: Client[] = []
  if (!routes.size) return result
  for (const f of files.values()) {
    if (!f.bindings.size || !/\.[cm]?[jt]sx?$/.test(f.path)) continue
    for (const call of f.all('CallExpression')) {
      const callee = callable(call)
      if (callee?.name !== 'MemberExpression') continue
      const receiver = f.read(callee.firstChild),
        member = f.read(callee.lastChild)
      const imported = f.bindings.get(receiver)
      if (!imported || imported.common) continue
      let binding: Binding = imported
      const refs = [f.proof(binding.line, 'Client import')]
      for (let i = 0; i < 5; i++) {
        const barrel = files.get(binding.target)
        const next: Binding | undefined = barrel?.reexports.get(binding.name)
        if (!next || !barrel) break
        refs.push(barrel.proof(next.line, 'Client re-export'))
        binding = next
      }
      const found = single(routes.get(binding.target + '#' + binding.name + '.' + member) || [])
      if (!found || shadowed(f, call, receiver)) continue
      const { file, owner, verb, path, url } = found
      const config = argsOf(call)[0]
      const overrides =
        !!found.options &&
        !!config &&
        (config.name !== 'ObjectExpression' ||
          config
            .getChildren('Property')
            .some(
              (p) =>
                p.firstChild?.name === 'Spread' ||
                ['method', 'url', 'baseURL', 'baseUrl', 'client'].includes(
                  f.read(p.firstChild).replace(/['"]/g, ''),
                ),
            ))
      const from = f.context(call)
      result.push({
        path: file.path,
        from: owner,
        site: { file: f.path, line: f.line(call) },
        req: { method: verb, url: path, line: file.line(url), browser: true, dynamic: overrides },
        ...(overrides ? { reason: 'The call may override the generated client, URL or method.' } : {}),
        trigger: reactQueryTrigger(files, f, call),
        support: [...found.refs, f.proof(call, 'Generated method invocation')],
        via: [
          {
            kind: 'calls',
            label: 'calls',
            from: from.id,
            to: owner.id,
            evidence: { file: f.path, line: f.line(call) },
            supporting: refs,
          },
        ],
      })
    }
  }
  return result
}
