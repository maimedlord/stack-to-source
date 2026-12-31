import type { Proof } from '../model'

type Directive = { file: string; line: number; args: string[]; children: Directive[] }
type Rule = {
  location: Directive
  prefix: string
  exact: boolean
  server: Directive
  listen: string[]
  priority: boolean
}
export type Target = { host: string; port?: string }
export type ProxyMatch = {
  url: string
  target?: Target
  refs: Proof[]
  gap?: string
  blocked?: boolean
  review?: Proof[]
}

function parse(file: string, text: string) {
  const root: Directive = { file, line: 1, args: [], children: [] }
  const stack = [root]
  let line = 1,
    start = 1
  let args: string[] = []
  // Remove comments outside of quotes. Read blocks instead of assuming one
  // directive per line. Never evaluate variables or load included files.
  for (const token of text.matchAll(
    /#[^\n]*|\n|[{};]|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^\s{};#'"]+/g,
  )) {
    const word = token[0]
    if (word === '\n') {
      line++
      continue
    }
    if (word[0] === '#') continue
    if (word === '}') {
      if (stack.length === 1 || args.length) return
      stack.pop()
    } else if (word === ';' || word === '{') {
      const d: Directive = { file, line: start, args, children: [] }
      if (!args.length) continue
      stack.at(-1)!.children.push(d)
      if (word === '{') {
        if (stack.length >= 48) return
        stack.push(d)
      }
      args = []
    } else {
      if (!args.length) start = line
      args.push(/^['"]/.test(word) ? word.slice(1, -1) : word)
    }
  }
  if (stack.length === 1 && !args.length) return root
}
function proof(d: Directive, label: string): Proof {
  return { file: d.file, line: d.line, label }
}
function address(input: string): Target | undefined {
  const match = input.match(/^([\w.-]+|\[::1\])(?::(\d{1,5}))?$/)
  if (!match || Number(match[2]) > 65535 || Number(match[2]) === 0) return
  return { host: match[1].toLowerCase(), port: match[2] }
}
const named = (d: Directive, name: string) => d.children.filter((x) => x.args[0] === name)
const targetText = (t: Target) => t.host + (t.port ? ':' + t.port : '')
export const loopback = (h: string) => ['127.0.0.1', 'localhost', '[::1]', '::1', '0.0.0.0'].includes(h)
export class ProxyIndex {
  private blocks = new Map<string, Directive[]>()
  private rules: Rule[] = []
  private bad = false
  private seen = new Set<string>()
  add(file: string, text: string) {
    if (!/\b(?:proxy_pass|upstream)\s+/.test(text) || this.seen.has(text)) return
    this.seen.add(text)
    const root = parse(file, text)
    if (!root) {
      this.bad = true
      return
    }
    const visit = (parent: Directive) => {
      for (const d of parent.children) {
        const [name, first, second] = d.args
        if (name === 'upstream' && first) {
          const key = first.toLowerCase()
          if (!this.blocks.has(key)) this.blocks.set(key, [])
          this.blocks.get(key)!.push(d)
        }
        if (name === 'location' && first) {
          const listen = named(parent, 'listen').map((l) => l.args[1]?.match(/(?:^|:)(\d+)$/)?.[1] || '')
          this.rules.push({
            server: parent,
            listen,
            location: d,
            exact: first === '=',
            priority: first === '^~',
            prefix: second || first,
          })
        }
        if (name !== 'location' && d.children.length) visit(d)
      }
    }
    visit(root)
  }

  match(path: string, port?: string): ProxyMatch {
    const skip = (gap: string, refs: Proof[] = [], blocked = false): ProxyMatch => ({
      url: path,
      gap,
      refs,
      blocked,
    })
    const applicable = this.rules.filter(
      (r) => !port || (r.listen.length ? r.listen.includes(port) : port === '80'),
    )
    const matches = applicable.filter(
      (r) =>
        r.prefix.startsWith('/') &&
        !/^~/.test(r.location.args[1]) &&
        (r.exact ? path === r.prefix : path.startsWith(r.prefix)),
    )
    if (!matches.length) {
      const expressions = applicable.filter((r) => /^~/.test(r.location.args[1]))
      if (expressions.length)
        return {
          ...skip(
            'An Nginx regular expression could affect this path. The destination is unresolved.',
            [],
            true,
          ),
          review: expressions.slice(0, 8).map((r) => proof(r.location, 'Candidate location')),
        }
      if (this.bad) return skip('An Nginx configuration could not be parsed.', [], true)
      return skip('No matching Nginx location. Attach a proxy configuration to check this hop.')
    }
    const servers = new Set(matches.map((r) => r.server))
    if (servers.size !== 1)
      return {
        ...skip('Multiple Nginx servers match this request. The host is unresolved.', [], true),
        review: matches.slice(0, 8).map((r) => proof(r.location, 'Candidate location')),
      }
    const best = matches.sort(
      (a, b) => Number(b.exact) - Number(a.exact) || b.prefix.length - a.prefix.length,
    )[0]
    const { location, server, prefix } = best
    const refs = [proof(location, 'Nginx location')]
    if (port) {
      const listener = named(server, 'listen').find(
        (d) => d.args[1]?.match(/(?:^|:)(\d+)$/)?.[1] === port,
      )
      if (listener) refs.push(proof(listener, 'Listening port'))
    }
    const unknown =
      matches.some((r) => r !== best && r.prefix === prefix && r.exact === best.exact) ||
      (!best.exact &&
        !best.priority &&
        applicable.some((r) => r.server === server && /^~/.test(r.location.args[1]))) ||
      named(location, 'location').length ||
      named(server, 'rewrite').length ||
      named(location, 'rewrite').length ||
      named(location, 'if').length ||
      named(location, 'try_files').length
    if (unknown)
      return skip('Routing depends on an ambiguous location or an unsupported rewrite.', refs, true)
    const passes = named(location, 'proxy_pass')
    if (passes.length !== 1)
      return skip('The selected Nginx location has no single proxy_pass target.', refs, true)
    const pass = passes[0]
    refs.unshift(proof(pass, 'Proxy target'))
    const raw = pass.args[1] || ''
    const m = raw.match(/^https?:\/\/([^/?#]+)(\/[^?#]*)?$/i)
    const target = m && address(m[1])
    if (!target || raw.includes('$'))
      return skip('The Nginx target has a variable or unsupported address.', refs, true)
    const url = m[2] ? m[2] + path.slice(prefix.length) : path
    const groups = this.blocks.get(target.host)
    if (groups && !target.port) {
      if (groups.length !== 1)
        return skip('More than one upstream block defines this target.', refs, true)
      const block = groups[0]
      refs.push(proof(block, 'Upstream group'))
      const hosts = named(block, 'server')
      if (hosts.length !== 1)
        return {
          ...skip(
            'The upstream has multiple or missing backends. No single target can be verified.',
            refs,
            true,
          ),
          review: hosts.slice(0, 8).map((d) => proof(d, 'Candidate backend')),
        }
      const upstream = address(hosts[0].args[1] || '')
      refs.push(proof(hosts[0], 'Upstream address'))
      if (!upstream) return skip('The upstream address is dynamic or unsupported.', refs, true)
      return { url, target: upstream, refs }
    }
    return { url, target, refs }
  }
}
export function describeTarget(t: Target) {
  return targetText(t)
}
