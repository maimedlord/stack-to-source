import { parser as js } from '@lezer/javascript'
import { parser as py } from '@lezer/python'
import type { SyntaxNode } from '@lezer/common'
import type { SymbolType } from '../model'
import { language } from './filter'

const ts = js.configure({ dialect: 'ts' })
const tsx = js.configure({ dialect: 'ts jsx' })
const jsx = js.configure({ dialect: 'jsx' })
export function parserFor(lang: string) {
  if (lang === 'Python') return py
  if (lang === 'TypeScript') return ts
  if (lang === 'TSX') return tsx
  if (lang === 'JSX' || lang === 'JavaScript') return jsx
}

export type Definition = { name: string; start: number; end: number; type: SymbolType; detail: string }
export type ImportFact = { spec: string; line: number; bindings: { local: string; name: string }[] }
export type Ref = { name: string; line: number; render?: boolean }
export type Http = { method: string; url: string; line: number; owner?: string; router?: string }
type Mount = { parent: string; child: string; prefix: string | null }
export type Facts = {
  defs: Definition[]
  imports: ImportFact[]
  calls: Ref[]
  routes: Http[]
  mounts: Mount[]
  prefixes: Map<string, string | null>
  requests: Http[]
  sql: Ref[]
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

export function analyzeFile(path: string, text: string): Facts {
  const lang = language(path),
    parser = parserFor(lang)
  const lineAt = indexLines(text)
  const lines = text.split('\n')
  const info: Facts = {
    defs: [],
    imports: [],
    calls: [],
    routes: [],
    mounts: [],
    prefixes: new Map(),
    requests: [],
    sql: [],
    endpoints: [],
  }
  const python = lang === 'Python'
  const get = (n: SyntaxNode | null) => (n ? text.slice(n.from, n.to) : '')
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
  if (parser) {
    const tree = parser.parse(text)
    tree.iterate({
      enter(ref) {
        const t = ref.name
        if (
          !declarations[t] &&
          ![
            'CallExpression',
            'ImportStatement',
            'ImportDeclaration',
            'JSXOpenTag',
            'JSXSelfClosingTag',
          ].includes(t)
        )
          return
        const n = ref.node
        const line = lineAt(n.from)
        if (t === 'ImportDeclaration' || t === 'ImportStatement') {
          info.imports.push(...parseImport(get(n), line, python))
          return false
        }
        if (declarations[t]) {
          if (
            t === 'VariableDeclaration' &&
            !(n.getChild('ArrowFunction') || n.getChild('FunctionExpression'))
          )
            return
          const name = get(
            n.getChild(python ? 'VariableName' : 'VariableDefinition') ||
              n.getChild('PropertyDefinition') ||
              n.getChild('TypeDefinition'),
          )
          const decorated = n.parent?.name === 'DecoratedStatement' ? n.parent : n
          const start = lineAt(decorated.from)
          const dec = text.slice(decorated.from, n.from)
          const route = dec.match(
            /@[\w.]+\.(get|post|put|patch|delete|options|head)\s*\(\s*["']([^"']+)/i,
          )
          const router = route?.[0].slice(1).split('.')[0]
          if (route)
            info.routes.push({
              method: route[1].toUpperCase(),
              url: route[2],
              router,
              line: start,
              owner: name,
            })
          const end = lineAt(Math.max(n.from, n.to - 1))
          define(
            name,
            route ? 'route' : declarations[t],
            start,
            end,
            route ? route[1].toUpperCase() + ' ' + route[2] : lines[line - 1]?.trim().slice(0, 190),
          )
        } else if (t.startsWith('JSX')) {
          const name = get(n.getChild('JSXIdentifier'))
          if (/^[A-Z]/.test(name)) info.calls.push({ name, line, render: true })
        } else if (t === 'CallExpression') {
          const name = get(n.firstChild).slice(0, 240)
          if (!/^[\w$]+(?:\.[\w$]+)*$/.test(name)) return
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
                info.mounts.push({ parent: name.slice(0, -'.include_router'.length), child, prefix })
            } else if (n.parent?.name === 'AssignStatement') {
              const target = get(n.parent.getChild('VariableName'))
              if (target) info.prefixes.set(target, prefix)
            }
          }
          const raw = text.slice(n.from, Math.min(n.to, n.from + 640))
          const arg = raw.match(/\(\s*['"`]([^'"`]+)['"`]/)?.[1]
          if (arg && (name === 'require' || name === 'import'))
            info.imports.push({ spec: arg, line, bindings: [] })
          const m = name.match(/^(app|server|router)\.(get|post|put|delete|patch|options|head)$/i)
          if (arg && m && !python && arg.startsWith('/')) {
            const handler = raw.match(/['"`]\s*,\s*([\w$]+)\s*\)/)?.[1]
            info.routes.push({ method: m[2].toUpperCase(), url: arg, line, owner: handler })
            if (!handler) define(m[2].toUpperCase() + ' ' + arg, 'route', line, lineAt(n.to - 1))
          }
          if (
            arg &&
            /^(?:fetch|(?:axios|http|requests|client|httpx)\.(?:get|post|put|patch|delete))$/.test(name)
          ) {
            const method =
              name === 'fetch' ? raw.match(/method\s*:\s*["'](\w+)/i)?.[1] || 'GET' : name.split('.')[1]
            info.requests.push({ method: method.toUpperCase(), url: arg.split('?')[0], line })
          }
          info.calls.push({ name, line })
        }
      },
    })
  }
  if (lang === 'SQL') {
    for (const m of text.matchAll(
      /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\w+\.)?["`]?(\w+)/gim,
    )) {
      const end = text.indexOf(';', m.index)
      define(
        m[2],
        m[1].toUpperCase() === 'TABLE' ? 'table' : 'view',
        lineAt(m.index + m[0].search(/\S/)),
        end < 0 ? lines.length : lineAt(end),
      )
    }
  } else if (['systemd', 'INI', 'TOML'].includes(lang)) {
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^\s*\[+([^\]]+)\]/)
      if (!m) continue
      let end = i + 1
      while (end < lines.length && !/^\s*\[/.test(lines[end])) end++
      define(m[1], 'section', i + 1, end)
    }
  } else if (['Go', 'Rust', 'Java', 'C#', 'C', 'C++', 'PHP', 'Swift', 'Kotlin'].includes(lang)) {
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
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i],
      num = i + 1
    if (/^\s*(\/\/|#|--|\/\*)/.test(line)) continue
    if (parser && !/^\s*(?:from|import)\b/.test(line)) {
      for (const q of line.matchAll(
        /\b(?:FROM|JOIN|UPDATE|INSERT\s+INTO|DELETE\s+FROM)\s+["`]?(\w+)/gi,
      )) {
        if (/^(?:set|where|the|this|a|that|all)$/i.test(q[1])) continue
        info.sql.push({ name: q[1], line: num })
      }
    }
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
