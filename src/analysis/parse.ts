import { scripts, type Template } from './templates'
import { parser as js } from '@lezer/javascript'
import { parser as go } from '@lezer/go'
import { goDeclarations } from './go'
import { catalogDeclarations, type Catalog } from './catalog'
import { parser as rust } from '@lezer/rust'
import { rustDeclarations } from './rust'
import { parser as java } from '@lezer/java'
import { javaDeclarations } from './java'
import { parser as py } from '@lezer/python'
import type { SyntaxNode, Tree } from '@lezer/common'
import type { SymbolType, Proof } from '../model'
import { exportedFunction, requireBindings } from './common'
import { shadowed } from './jsScope'
import { argsOf } from './source'
import { language } from './filter'
import { SqlCalls, schemaIn, type QueryRef } from './sql'

const ts = js.configure({ dialect: 'ts' })
const tsx = js.configure({ dialect: 'ts jsx' })
const jsx = js.configure({ dialect: 'jsx' })
export function parserFor(lang: string) {
  if (lang === 'Go') return go
  if (lang === 'Rust') return rust
  if (lang === 'Java') return java
  if (lang === 'Python') return py
  if (lang === 'TypeScript') return ts
  if (lang === 'TSX') return tsx
  if (lang === 'JSX' || lang === 'JavaScript') return jsx
}

export function jsFunction(n: SyntaxNode, read: (node: SyntaxNode | null) => string) {
  const direct = n.getChild('ArrowFunction') || n.getChild('FunctionExpression')
  if (direct) return direct
  const hook = n.getChild('CallExpression')
  if (hook && /^(?:React\.)?useCallback$/.test(read(hook.firstChild)))
    return hook.getChild('ArgList')?.getChild('ArrowFunction')
}

export type Define = (
  name: string,
  type: SymbolType,
  start: number,
  end: number,
  detail?: string,
) => void
export type Definition = {
  name: string
  qualified?: string
  start: number
  end: number
  type: SymbolType
  detail: string
}
export type ImportFact = {
  reexport?: boolean
  common?: boolean
  spec: string
  line: number
  bindings: { local: string; name: string }[]
}
export type Ref = { name: string; line: number; render?: boolean }
export type Http = {
  method: string
  url: string
  line: number
  offset?: number
  methodLine?: number
  expectedError?: { status: number; line: number }
  refs?: Proof[]
  handlerLine?: number
  inline?: EventSource
  owner?: string
  router?: string
  browser?: boolean
  dynamic?: boolean
}
type Mount = { refs?: Proof[]; parent: string; child: string; prefix: string | null; line: number }
// Custom callbacks such as onSaved require an invocation in the child.
export const browserEvent = (name: string) =>
  /^on(?:Click|DoubleClick|AuxClick|Submit|Input|BeforeInput|Change|Reset|Blur|Focus|Invalid|Select|Key(?:Up|Down|Press)|Mouse(?:Up|Down|Enter|Leave|Move|Over|Out)|Touch(?:Start|Move|End|Cancel)|Pointer(?:Up|Down|Enter|Leave|Move|Over|Out|Cancel)|ContextMenu|Wheel|Scroll|Drag(?:Start|End|Enter|Leave|Over)?|Drop|Paste|Cut|Copy|Load|Error|Toggle|Play|Pause|Ended)(?:Capture)?$/.test(
    name,
  )
export function propCallback(n: SyntaxNode, read: (node: SyntaxNode | null) => string) {
  const component = read(n.parent?.getChild('JSXIdentifier') || null)
  const prop = read(n.getChild('JSXIdentifier'))
  const fn = n.getChild('JSXEscape')?.getChild('ArrowFunction')
  if (
    !fn ||
    !prop ||
    !/^[A-Z]/.test(component) ||
    browserEvent(prop) ||
    fn.lastChild?.name !== 'CallExpression'
  )
    return
  return { name: component + '.' + prop, fn }
}
export type EventSource = { event: string; line: number; label?: string }
type Trigger = EventSource & { handler: string }
export type Facts = {
  // Kept only while building the model, never transferred to the UI.
  tree?: Tree
  template?: Template
  catalog?: Catalog
  objectMethods?: { name: string; node: SyntaxNode }[]
  lineAt: (offset: number) => number
  defs: Definition[]
  imports: ImportFact[]
  calls: Ref[]
  routes: Http[]
  mounts: Mount[]
  prefixes: Map<string, string | null>
  requests: Http[]
  prefixLines: Map<string, number>
  prefixRefs?: Map<string, Proof[]>
  triggers: Trigger[]
  sql: QueryRef[]
  endpoints: { host: string; port: string; line: number; kind: string }[]
}

function aliases(list: string, as = 'as') {
  return list
    .replace(/[{}()\n]/g, ' ')
    .split(',')
    .flatMap((item) => {
      const [name, local] = item
        .trim()
        .replace(/^type\s+/, '')
        .split(new RegExp('\\s+' + as + '\\s+'))
      return name ? [{ name, local: local || name }] : []
    })
}

function parseImport(raw: string, line: number, python: boolean): ImportFact[] {
  if (python) {
    const m = raw.match(/^from\s+([\w.]+)\s+import\s+([\s\S]+)/)
    if (m) return [{ spec: m[1], line, bindings: aliases(m[2]) }]
    return aliases(raw.replace(/^import\s+/, '')).map((a) => ({
      spec: a.name,
      line,
      bindings: [{ local: a.local, name: '*' }],
    }))
  }
  const spec = raw.match(/(?:\bfrom\s*|^import\s*)["']([^"']+)["']/)?.[1]
  if (!spec) return []
  const names = raw.replace(/^import\s+(type\s+)?/, '').split(/\s+from\s*/)[0]
  const bindings = aliases(names.match(/\{([\s\S]+)\}/)?.[1] || '')
  const ns = names.match(/\*\s+as\s+(\w+)/)?.[1]
  const dflt = names.match(/^([$\w]+)/)?.[1]
  if (ns) bindings.push({ local: ns, name: '*' })
  if (dflt) bindings.push({ local: dflt, name: 'default' })
  return [{ spec, line, bindings }]
}

function indexLines(text: string) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1)
  return (offset: number) => {
    let lo = 0,
      hi = starts.length
    while (lo + 1 < hi) {
      const m = (lo + hi) >> 1
      if (starts[m] <= offset) lo = m
      else hi = m
    }
    return lo + 1
  }
}

// App Router route groups do not contribute URL segments. Parallel slots,
// catch-all segments and intercepting routes need more information.
function nextRoute(path: string) {
  const relative = path.match(/(?:^|\/)app\/(.*?)route\.[cm]?[jt]s$/)?.[1]
  if (relative === undefined || (relative && !relative.endsWith('/'))) return
  const parts = relative.split('/').filter((p) => p && !/^\([\w.-]+\)$/.test(p))
  if (parts.some((p) => !/^(?:[\w.-]+|\[[\w-]+\])$/.test(p) || p.startsWith('_'))) return
  return '/' + parts.map((p) => p.replace(/^\[([\w-]+)\]$/, '{$1}')).join('/')
}

export function analyzeFile(path: string, text: string): Facts {
  const lang = language(path),
    parser = parserFor(lang)
  const lineAt = indexLines(text)
  const lines = text.split('\n')
  const info: Facts = {
    lineAt,
    defs: [],
    imports: [],
    calls: [],
    routes: [],
    mounts: [],
    prefixes: new Map(),
    requests: [],
    prefixLines: new Map(),
    triggers: [],
    sql: [],
    endpoints: [],
  }
  const python = lang === 'Python'
  const appRoute = nextRoute(path)
  const get = (n?: SyntaxNode | null) => (n ? text.slice(n.from, n.to) : '')
  // A test's expected error can contradict the apparent happy path. Only
  // associate direct comparisons or a response asserted immediately after
  // assignment. The assertion says nothing about other calls in the test.
  function expectedError(call: SyntaxNode) {
    const assign = call.parent?.name === 'AssignStatement' ? call.parent : null
    const variable = assign?.firstChild
    if (assign && (variable?.name !== 'VariableName' || assign.getChildren('AssignOp').length !== 1))
      return
    const assertion = assign ? assign.nextSibling : call.parent?.parent?.parent
    if (assertion?.name !== 'AssertStatement') return
    const comparison = assertion.getChild('BinaryExpression')
    if (!comparison || get(comparison.getChild('CompareOp')) !== '==') return
    const member = comparison.getChild('MemberExpression')
    if (!member || get(member.getChild('PropertyName')) !== 'status_code') return
    if (
      assign
        ? get(member.firstChild) !== get(variable)
        : member.firstChild?.from !== call.from || member.firstChild.to !== call.to
    )
      return
    const literal = comparison.getChild('Number')
    if (literal && /^[45]\d\d$/.test(get(literal)))
      return { status: Number(get(literal)), line: lineAt(literal.from) }
  }
  function jsxEvent(attr: SyntaxNode): EventSource | undefined {
    const event = get(attr.getChild('JSXIdentifier'))
    if (!browserEvent(event)) return
    const tag = attr.parent
    const child = tag?.nextSibling
    const title =
      child?.name === 'JSXText' && child.nextSibling?.name === 'JSXCloseTag'
        ? get(child).trim()
        : undefined
    const aria = tag
      ?.getChildren('JSXAttribute')
      .find((a) => get(a.getChild('JSXIdentifier')) === 'aria-label')
    const label = title || (aria && get(aria).match(/=\s*["']([^'"]+)["']/)?.[1])
    return { event, line: lineAt(attr.from), label: label?.replace(/\s+/g, ' ').slice(0, 64) }
  }
  function inlineEvent(call: SyntaxNode): EventSource | undefined {
    const attr = info.template?.attributes.find((a) => a.from <= call.from && a.to >= call.to)
    if (attr) return { event: attr.event, line: attr.line }
    let callback = false
    for (let node = call.parent; node; node = node.parent) {
      if (node.name === 'FunctionDeclaration' || node.name === 'MethodDeclaration') break
      if (node.name === 'ArrowFunction' || node.name === 'FunctionExpression') {
        if (callback) break
        callback = true
      }
      if (!callback) continue
      if (node.name === 'JSXAttribute') return jsxEvent(node)
      if (node.name === 'CallExpression') {
        if (!/\.addEventListener$/.test(get(node.firstChild))) break
        const name = get(node.getChild('ArgList')?.firstChild?.nextSibling || null).match(
          /^["']([\w.:-]+)["']$/,
        )
        if (name) return { event: name[1], line: lineAt(node.from) }
      }
    }
  }
  function define(name: string, type: SymbolType, start: number, end: number, detail = '') {
    if (!name || info.defs.length >= 1500) return
    info.defs.push({
      name,
      start,
      end,
      type,
      detail: detail || lines[start - 1]?.trim().slice(0, 190) || '',
    })
  }
  const script = lang === 'HTML' ? scripts(text, info) : undefined
  if (lang === 'Go') {
    info.tree = go.parse(text)
    goDeclarations(text, info, define)
  } else if (lang === 'Rust') {
    info.tree = rust.parse(text)
    rustDeclarations(path, text, info, define)
  } else if (lang === 'Java') {
    info.tree = java.parse(text)
    javaDeclarations(path, text, info, define)
  } else if (parser || script) {
    const tree = (parser || js).parse(script ?? text)
    info.tree = tree
    const sql = /\b(?:select|delete|update|insert|replace)\b/i.test(text)
      ? new SqlCalls(get, lineAt)
      : undefined
    tree.iterate({
      enter(ref) {
        const t = ref.name
        if (
          !declarations[t] &&
          ![
            'CallExpression',
            'AssignStatement',
            'AssignmentExpression',
            'ParamList',
            'Property',
            'JSXAttribute',
            'ImportStatement',
            'ImportDeclaration',
            'ExportDeclaration',
            'JSXOpenTag',
            'JSXSelfClosingTag',
          ].includes(t)
        )
          return
        const n = ref.node
        const line = lineAt(n.from)
        if (t === 'AssignStatement' || t === 'VariableDeclaration' || t === 'AssignmentExpression')
          sql?.assignment(n)
        if (t === 'AssignmentExpression' && !python) {
          const name = exportedFunction(n, get)
          if (name) define(name, 'function', line, lineAt(n.to - 1), 'CommonJS export')
        }
        if (t === 'Property') {
          const declaration = n.parent?.parent
          if (
            n.parent?.name !== 'ObjectExpression' ||
            declaration?.name !== 'VariableDeclaration' ||
            declaration.parent?.name !== 'ExportDeclaration' ||
            !declaration.getChild('const') ||
            !n.getChild('ParamList') ||
            !n.getChild('Block')
          )
            return
          const object = get(declaration.getChild('VariableDefinition'))
          const key = get(n.getChild('PropertyDefinition'))
          if (!object || !key) return
          const name = object + '.' + key
          define(name, 'method', line, lineAt(n.to - 1), 'Exported object method')
          info.objectMethods ??= []
          info.objectMethods.push({ name, node: n })
          return
        }
        if (t === 'ParamList')
          for (let child = n.firstChild; child; child = child.nextSibling) {
            if (child.name === 'VariableDefinition' || child.name === 'VariableName') sql?.shadow(child)
          }
        if (t === 'JSXAttribute') {
          const event = jsxEvent(n)
          const callback = propCallback(n, get)
          if (callback) define(callback.name, 'function', line, lineAt(n.to - 1), 'Callback prop')
          const raw = get(n.getChild('JSXEscape'))
          const direct =
            raw.match(/^\{\s*([\w$]+)\s*\}$/) ||
            raw.match(/^\{\s*(?:async\s*)?(?:\([^)]*\)|[\w$]+)\s*=>\s*(?:await\s+)?([\w$]+)\s*\(/)
          if (event && direct) info.triggers.push({ ...event, handler: direct[1] })
          return
        }
        if (t === 'ExportDeclaration') {
          const from = get(n.getChild('String')).match(/^["']([^"']+)["']$/)?.[1]
          const group = n.getChild('ExportGroup')
          if (from && group && !n.getChild('type'))
            info.imports.push({
              spec: from,
              reexport: true,
              line,
              bindings: aliases(get(group).slice(1, -1)),
            })
          return
        }
        if (t === 'ImportDeclaration' || t === 'ImportStatement') {
          info.imports.push(...parseImport(get(n), line, python))
          return false
        }
        if (declarations[t]) {
          if (t === 'VariableDeclaration' && !jsFunction(n, get)) return
          const name = get(
            n.getChild(python ? 'VariableName' : 'VariableDefinition') ||
              n.getChild('PropertyDefinition') ||
              n.getChild('TypeDefinition'),
          )
          const decorated = n.parent?.name === 'DecoratedStatement' ? n.parent : n
          const start = lineAt(decorated.from)
          const declared: Http[] = []
          for (const decorator of decorated.getChildren('Decorator')) {
            const raw = get(decorator)
            const route = raw.match(
              /^@([\w.]+)\.(get|post|put|patch|delete|options|head|route|api_route)\s*\(\s*(?:path\s*=\s*)?["']([^"']*)["']\s*(?=[,)])/i,
            )
            if (!route) continue
            const [, router, verb, url] = route
            let methods = [verb.toUpperCase()]
            if (/^(?:api_)?route$/i.test(verb)) {
              if (/\bmethods\s*=/.test(raw)) {
                const list = raw.match(
                  /\bmethods\s*=\s*[\[(]((?:\s*["'](?:get|post|put|patch|delete|options|head)["']\s*,?\s*)+)[\])]/i,
                )
                if (!list) continue
                methods = [...list[1].matchAll(/["'](\w+)["']/g)].map((m) => m[1].toUpperCase())
              } else methods = ['GET']
            }
            for (const method of methods)
              declared.push({
                method,
                url,
                router,
                line: lineAt(decorator.from),
                handlerLine: line,
                owner: name,
              })
          }
          if (
            appRoute &&
            n.parent?.name === 'ExportDeclaration' &&
            !n.parent.getChild('default') &&
            ['FunctionDeclaration', 'VariableDeclaration'].includes(t) &&
            /^(GET|POST|PATCH|PUT|DELETE|HEAD|OPTIONS)$/.test(name)
          )
            declared.push({ method: name, url: appRoute, owner: name, line, handlerLine: line })
          info.routes.push(...declared)
          const end = lineAt(Math.max(n.from, n.to - 1))
          define(
            name,
            declared.length ? 'route' : declarations[t],
            start,
            end,
            declared.map((r) => r.method + ' ' + r.url).join(' · ') ||
              lines[line - 1]?.trim().slice(0, 190),
          )
        } else if (t.startsWith('JSX')) {
          const name = get(n.getChild('JSXIdentifier'))
          if (/^[A-Z]/.test(name)) info.calls.push({ name, line, render: true })
        } else if (t === 'CallExpression') {
          const name = get(n.firstChild).slice(0, 240)
          if (!/^[\w$]+(?:\.[\w$]+)*$/.test(name) && !name.endsWith('.addEventListener')) return
          if (python && (/^(?:fastapi\.)?APIRouter$/.test(name) || name.endsWith('.include_router'))) {
            // Read keyword arguments directly from the syntax tree. An unknown
            // expression is distinct from an omitted (empty) prefix.
            const args: SyntaxNode[] = []
            for (let part = n.getChild('ArgList')?.firstChild; part; part = part.nextSibling) {
              if (!['(', ')', ',', 'Comment'].includes(part.name)) args.push(part)
            }
            const keyword = (key: string) => {
              const index = args.findIndex((v, i) => get(v) === key && args[i + 1]?.name === 'AssignOp')
              return index < 0 ? null : (args[index + 2] ?? null)
            }
            const expr = keyword('prefix')
            const prefix = expr
              ? (get(expr)
                  .match(/^["']((?:\/[^"'{}\\]*)?)["']$/)?.[1]
                  ?.replace(/\/$/, '') ?? null)
              : ''
            if (name.endsWith('.include_router')) {
              const target = keyword('router') || args[0]
              const child = target && get(target)
              if (child && /^\w+(?:\.\w+)*$/.test(child))
                info.mounts.push({
                  parent: name.slice(0, -'.include_router'.length),
                  child,
                  prefix,
                  line,
                })
            } else if (n.parent?.name === 'AssignStatement') {
              const target = get(n.parent.getChild('VariableName'))
              if (target) {
                info.prefixes.set(target, prefix)
                if (expr) info.prefixLines.set(target, lineAt(expr.from))
              }
            }
          }
          sql?.call(n, name)
          const raw = text.slice(n.from, Math.min(n.to, n.from + 640))
          const argList = n.getChild('ArgList')
          const first = argList?.firstChild?.nextSibling
          const literal = first?.name === 'BinaryExpression' ? first.firstChild : first
          const arg =
            literal && ['String', 'TemplateString'].includes(literal.name)
              ? get(literal).match(/^["'`]([^"'`]*)["'`]$/)?.[1]
              : undefined
          if (arg && first === literal && (name === 'require' || name === 'import'))
            info.imports.push({
              spec: arg,
              line,
              common: name === 'require',
              bindings: name === 'require' && arg.startsWith('.') ? requireBindings(n, get) : [],
            })
          const m = name.match(/^(app|server|router)\.(get|post|put|delete|patch|options|head)$/i)
          if (arg && first === literal && m && !python && arg.startsWith('/')) {
            const args = argsOf(n)
            const handler =
              args.length === 2 ? get(args[1]).match(/^[\w$]+(?:\.[\w$]+)?$/)?.[0] : undefined
            if (handler && shadowed({ read: get }, n, handler.split('.')[0])) return
            info.routes.push({
              method: m[2].toUpperCase(),
              url: arg,
              line,
              owner: handler,
              router: m[1],
            })
            if (!handler) define(m[2].toUpperCase() + ' ' + arg, 'route', line, lineAt(n.to - 1))
          }
          if (!python && /^(?:app|router|server)\.use$/.test(name)) {
            const mount = raw.match(/\.use\(\s*(?:["'](\/[^'"]*)["']\s*,\s*)?([\w$]+)\s*\)/)
            if (mount)
              info.mounts.push({
                parent: name.split('.')[0],
                child: mount[2],
                prefix: (mount[1] || '').replace(/\/$/, ''),
                line,
              })
          }
          if (!python && name.endsWith('.addEventListener') && arg) {
            const h = raw.match(/["']\s*,\s*([\w$]+)\s*[,)]/)
            if (h) info.triggers.push({ event: arg, handler: h[1], line })
          }
          if (
            /^(?:(?:window\.)?fetch|(?:axios|http|requests|client|httpx)\.(?:get|post|put|patch|delete|options|head))$/.test(
              name,
            )
          ) {
            const fetch = name === 'fetch' || name === 'window.fetch'
            let method = fetch ? 'GET' : name.split('.')[1].toUpperCase()
            let methodLine: number | undefined
            if (fetch) {
              const options = first?.nextSibling?.nextSibling
              if (options && options.name !== ')') {
                if (options.name !== 'ObjectExpression') method = '?'
                else
                  for (let p = options.firstChild; p; p = p.nextSibling) {
                    if (
                      p.name === 'Spread' ||
                      get(p).startsWith('...') ||
                      (p.name === 'Property' && get(p).startsWith('['))
                    )
                      method = '?'
                    if (p.name !== 'Property' || !/^["']?method["']?$/.test(get(p.firstChild))) continue
                    method =
                      get(p)
                        .match(/^["']?method["']?\s*:\s*["'](\w+)["']$/)?.[1]
                        ?.toUpperCase() || '?'
                    methodLine = lineAt(p.from)
                  }
              }
            }
            const hasQuery = arg?.includes('?')
            const url = arg?.split(/[?#]/)[0]
            if (url && (!python || !fetch))
              info.requests.push({
                method,
                url,
                line,
                offset: n.from,
                methodLine,
                expectedError: python ? expectedError(n) : undefined,
                browser: !python,
                inline: python ? undefined : inlineEvent(n),
                dynamic: method === '?' || (!hasQuery && first?.name === 'BinaryExpression'),
              })
          }
          info.calls.push({ name, line })
        }
      },
    })
    if (sql) info.sql = sql.resolve()
  }
  if (lang === 'SQL') {
    for (const d of schemaIn(text, lineAt)) {
      if (info.defs.length >= 1500) break
      info.defs.push({ ...d, detail: lines[d.start - 1]?.trim().slice(0, 190) || '' })
    }
  } else if (['systemd', 'INI', 'TOML'].includes(lang)) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*\[+([^\]]+)\]/)
      if (!m) continue
      let end = i + 1
      while (end < lines.length && !/^\s*\[/.test(lines[end])) end++
      define(m[1], 'section', i + 1, end)
    }
  } else if (['C#', 'C', 'C++', 'PHP', 'Swift', 'Kotlin'].includes(lang)) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(
        /^\s*(?:(?:pub|public|private|protected|static|export|async|extern|inline|final|virtual|unsafe)\s+)*(?:(?:func|fn|function|fun)\s+(?:\([^)]*\)\s*)?|(?:[\w*:<>\[\]]+\s+))([A-Za-z_]\w*)\s*\([^;]*\)[^;]*\{?$/,
      )
      if (!m || /^(?:return|if|while|switch|for|else|throw|new)\b/.test(lines[i].trim())) continue
      let depth = 0,
        end = i,
        open = false
      for (; end < lines.length; end++) {
        const clean = lines[end].split('//')[0]
        depth += (clean.match(/\{/g) || []).length - (clean.match(/\}/g) || []).length
        open ||= clean.includes('{')
        if ((open && depth <= 0) || (!open && end >= i + 1)) break
      }
      define(m[1], 'function', i + 1, Math.min(end + 1, lines.length))
    }
  }
  catalogDeclarations(lang, lines, info, define)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      num = i + 1
    if (/^\s*(\/\/|#|--|\/\*)/.test(line)) continue
    for (const u of line.matchAll(
      /\b(https?|rediss?|postgres(?:ql)?|mysql|mongodb):\/\/(?:[^/@\s"'<>]+@)?([\w.-]+)(?::(\d{1,5}))?/gi,
    )) {
      info.endpoints.push({
        host: u[2],
        port: u[3] || '',
        line: num,
        kind: /\bproxy_pass\s+/.test(line) ? 'proxy' : u[1].toLowerCase(),
      })
    }
    const addr = line.match(/(?:^|[{};])\s*server\s+([\w.-]+):(\d+)(?:\s+[^;]*)?;/)
    if (addr) info.endpoints.push({ host: addr[1], port: addr[2], line: num, kind: 'upstream' })
  }
  return info
}

const declarations: Record<string, SymbolType> = {
  FunctionDefinition: 'function',
  FunctionDeclaration: 'function',
  ClassDefinition: 'class',
  ClassDeclaration: 'class',
  MethodDeclaration: 'method',
  VariableDeclaration: 'function',
  InterfaceDeclaration: 'type',
  TypeAliasDeclaration: 'type',
  TypeDefinitionStatement: 'type',
}
