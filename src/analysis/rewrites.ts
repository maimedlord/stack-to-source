import type { SyntaxNode } from '@lezer/common'
import { dirname, type Proof } from '../model'
import { requestTarget } from './http'
import type { ProxyMatch } from './nginx'
import { shadowed } from './jsScope'
import { argsOf, single, enclosing, inFolder, type Sources, type SourceFile } from './source'

type Rule = { root: string; pattern: string; destination?: string; refs: Proof[]; reason?: string }
const property = (f: SourceFile, n: SyntaxNode, key: string) =>
  n.getChildren('Property').find((p) => f.read(p.firstChild).replace(/["']/g, '') === key)
const literal = (f: SourceFile, n?: SyntaxNode | null) =>
  n && ['String', 'TemplateString'].includes(n.name) ? f.read(n).slice(1, -1) : undefined

type DevRule = {
  root: string
  prefix: string
  target?: ProxyMatch['target']
  replace?: string
  refs: Proof[]
  reason?: string
}

// Interpret the literal subset of Create React App's setupProxy convention.
// Never execute config or treat an arbitrary JavaScript regexp as a rewrite.
function developmentRules(f: SourceFile): DevRule[] {
  const rules: DevRule[] = []
  if (!/(?:^|\/)src\/setupProxy\.[cm]?[jt]s$/.test(f.path)) return rules
  const declarations = f.all('VariableDeclaration').filter((v) => {
    const call = v.getChild('CallExpression')
    return (
      v.parent?.name === 'Script' &&
      call &&
      f.read(call.firstChild) === 'require' &&
      literal(f, argsOf(call)[0]) === 'http-proxy-middleware' &&
      v
        .getChild('ObjectPattern')
        ?.getChildren('PatternProperty')
        .some((p) => f.read(p) === 'createProxyMiddleware')
    )
  })
  const registration = single(declarations)
  if (!registration) return rules
  for (const use of f.all('CallExpression')) {
    const fn = use.parent?.parent?.parent
    if (
      fn?.name !== 'FunctionExpression' ||
      fn.parent?.name !== 'AssignmentExpression' ||
      f.read(fn.parent.firstChild) !== 'module.exports' ||
      fn.parent.parent?.parent?.name !== 'Script'
    )
      continue
    const app = f.read(fn.getChild('ParamList')?.getChild('VariableDefinition'))
    if (!app || f.read(use.firstChild) !== app + '.use') continue
    const [mount, call] = argsOf(use)
    const prefix = literal(f, mount)
    if (
      !prefix ||
      !/^\/[\w/-]+$/.test(prefix) ||
      call?.name !== 'CallExpression' ||
      f.read(call.firstChild) !== 'createProxyMiddleware' ||
      shadowed(f, call, 'createProxyMiddleware')
    )
      continue
    const rule: DevRule = {
      root: dirname(dirname(f.path)),
      prefix,
      refs: [
        f.proof(mount, 'Proxy mount'),
        f.proof(call, 'Proxy middleware'),
        f.proof(registration, 'Middleware import'),
      ],
    }
    rules.push(rule)
    const opts = argsOf(call)[0]
    const values = opts?.getChildren('Property') || []
    const keys = values.map((p) => f.read(p.firstChild).replace(/["']/g, ''))
    const url = opts && property(f, opts, 'target')
    const target = literal(f, url?.lastChild)?.match(/^https?:\/\/([\w.-]+)(?::(\d{1,5}))?\/?$/)
    if (
      !target ||
      !url ||
      opts.name !== 'ObjectExpression' ||
      values.length !== new Set(keys).size ||
      keys.some(
        (k) => !['target', 'pathRewrite', 'changeOrigin', 'secure', 'logLevel', 'ws'].includes(k),
      )
    ) {
      rule.reason = 'The development proxy target or options are dynamic.'
      continue
    }
    rule.target = { host: target[1], port: target[2] }
    rule.refs.push(f.proof(url, 'Development proxy target'))
    const rewrite = property(f, opts, 'pathRewrite')
    if (!rewrite) continue
    const pattern = single(rewrite.getChild('ObjectExpression')?.getChildren('Property') || [])
    const value = literal(f, pattern?.lastChild)
    if (
      !pattern ||
      literal(f, pattern.firstChild) !== '^' + prefix ||
      value === undefined ||
      !/^(?:\/[\w/-]*)?$/.test(value)
    ) {
      rule.reason = 'The development proxy rewrite is not a literal prefix replacement.'
      continue
    }
    rule.replace = value
    rule.refs.push(f.proof(pattern, 'Path rewrite'))
  }
  return rules
}
function developmentMatch(rules: DevRule[], file: string, path: string): ProxyMatch | undefined {
  const matches = rules.filter(
    (r) => inFolder(file, r.root) && (path === r.prefix || path.startsWith(r.prefix + '/')),
  )
  if (!matches.length) return
  const rule = matches[0]
  const reason = matches.length > 1 ? 'Several development proxies match this request.' : rule.reason
  const url = rule.replace === undefined ? path : rule.replace + path.slice(rule.prefix.length) || '/'
  return {
    framework: 'Development proxy',
    url,
    target: rule.target,
    refs: rule.refs,
    gap: reason,
    blocked: !!reason,
  }
}

function matchPath(pattern: string, path: string) {
  const segments = pattern.split('/'),
    parts = path.split('/')
  const values = new Map<string, string>()
  for (const [i, s] of segments.entries()) {
    const token = s.match(/^:(\w+)(\*)?$/)
    if (!token) {
      if (parts[i] !== s) return
    } else if (token[2]) {
      if (i !== segments.length - 1) return
      values.set(token[1], parts.slice(i).join('/'))
      return values
    } else {
      if (!parts[i]) return
      values.set(token[1], parts[i])
    }
  }
  if (parts.length === segments.length) return values
}

// Read the supported static subset of Next configuration. Environment values
// stay unknown. A local fallback proves a possible source path only.
export class Rewrites {
  private rules: Rule[] = []
  private dev: DevRule[] = []
  constructor(files: Sources) {
    for (const f of files.values()) {
      this.dev.push(...developmentRules(f))
      if (!/(?:^|\/)next\.config\.[cm]?[jt]s$/.test(f.path)) continue
      for (const n of f.all('ObjectExpression')) {
        const owner = enclosing(n, 'Property', 'FunctionDeclaration')
        if (!owner || !/\brewrites\b/.test(f.read(owner).split(/[{(]/, 1)[0])) continue
        const src = property(f, n, 'source'),
          dest = property(f, n, 'destination')
        if (!src || !dest) continue
        const pattern = literal(f, src.lastChild)
        if (!pattern || !pattern.startsWith('/')) continue
        const to = literal(f, dest.lastChild)
        const refs = [
          f.proof(src, 'Next.js rewrite source'),
          f.proof(dest, 'Rewrite destination'),
          f.proof(owner, 'Next.js rewrites'),
        ]
        const rule: Rule = { root: dirname(f.path), pattern, destination: to, refs }
        if (property(f, n, 'has') || property(f, n, 'missing') || n.getChild('Spread'))
          rule.reason = 'The Next.js rewrite has runtime conditions.'
        const origin = to?.match(/^\$\{(\w+)\}(\/.*)$/)
        if (origin) {
          const binding = f
            .all('VariableDeclaration')
            .filter((v) => f.read(v.getChild('VariableDefinition')) === origin[1])
          const value = binding.length === 1 ? f.read(binding[0].getChild('Equals')?.nextSibling) : ''
          if (
            /^(?:(?:[\w.]+)\s*(?:\?\?|\|\|)\s*)?["']https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?["']$/.test(
              value,
            )
          ) {
            refs.push(f.proof(binding[0], 'Local backend origin or fallback'))
            rule.destination = origin[2]
          } else rule.reason = 'The rewrite host could not be tied to a local backend.'
        }
        this.rules.push(rule)
      }
    }
  }
  match(file: string, path: string): ProxyMatch | undefined {
    const development = developmentMatch(this.dev, file, path)
    if (development) return development
    const applicable = this.rules.filter((r) => inFolder(file, r.root))
    const root = applicable.sort((a, b) => b.root.length - a.root.length)[0]?.root
    for (const r of applicable) {
      if (root !== r.root) continue
      const values = matchPath(r.pattern, path)
      if (!values) continue
      let missing = false
      const resolved = r.destination?.replace(/(^|\/):(\w+)\*?/g, (_, prefix, key) => {
        if (!values.has(key)) missing = true
        return prefix + (values.get(key) || '')
      })
      const target = resolved && requestTarget(resolved)
      const partial =
        r.reason ||
        (!target || missing || /\$\{|[\\()]/.test(r.destination!)
          ? 'The Next.js rewrite destination is dynamic or external.'
          : undefined)
      return {
        framework: 'Next.js rewrite',
        url: target ? target.path : path,
        refs: r.refs,
        blocked: !!partial,
        gap: partial,
      }
    }
  }
}
