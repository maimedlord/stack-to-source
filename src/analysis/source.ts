import type { SyntaxNode } from '@lezer/common'
import { basename, dirname, type Item, type Model, type Proof, fileID } from '../model'
import type { ComposeProjects } from './compose'
import type { Binding } from './http'
import type { Facts } from './parse'

export function normalize(path: string) {
  const parts: string[] = []
  for (const p of path.split('/')) {
    if (p === '..') {
      if (!parts.length) return ''
      parts.pop()
    } else if (p && p !== '.') parts.push(p)
  }
  return parts.join('/')
}

// These small syntax helpers operate on the tree already parsed by the worker.
// An imported application is never evaluated, required or imported as live code.
export function children(n: SyntaxNode | null | undefined) {
  const result: SyntaxNode[] = []
  for (let c = n?.firstChild; c; c = c.nextSibling) {
    if (!['LineComment', 'BlockComment', 'Comment'].includes(c.name)) result.push(c)
  }
  return result
}
export const argsOf = (n: SyntaxNode) =>
  children(n.getChild('ArgList')).filter((c) => !['(', ')', ','].includes(c.name))
export function enclosing(n: SyntaxNode, ...kinds: string[]) {
  for (let p = n.parent; p; p = p.parent) if (kinds.includes(p.name)) return p
}
export const single = <T>(items: T[]): T | undefined => (items.length === 1 ? items[0] : undefined)
export const inFolder = (path: string, dir: string) => !dir || path.startsWith(dir + '/')
export class SourceFile {
  readonly text: string
  readonly file: Item
  readonly bindings = new Map<string, Binding>()
  readonly reexports = new Map<string, Binding>()
  private pythonImports = new Map<
    string,
    { spec: string; line: number; name: string; binding?: Binding }[]
  >()
  readonly nodes = new Map<string, SyntaxNode[]>()
  constructor(
    model: Model,
    readonly path: string,
    readonly facts: Facts,
    readonly symbols: Item[],
  ) {
    this.text = model.files.get(path)!
    this.file = model.items.get(fileID(path))!
    if (this.file.lang === 'Python')
      for (const { spec, bindings, line } of facts.imports) {
        for (const { name, local } of bindings) {
          if (!this.pythonImports.has(local)) this.pythonImports.set(local, [])
          this.pythonImports.get(local)!.push({ spec, name, line })
        }
      }
    const keep = new Set([
      'CallExpression',
      'AssignStatement',
      'ImportStatement',
      'AssignmentExpression',
      'VariableDeclaration',
      'FunctionDefinition',
      'FunctionDeclaration',
      'ClassDefinition',
      'MethodDeclaration',
      'MethodInvocation',
      'LocalVariableDeclaration',
      'JSXAttribute',
      'JSXOpenTag',
      'JSXSelfClosingTag',
      'ReturnStatement',
      'ForStatement',
      'IfStatement',
      'ParamList',
      'String',
      'ObjectExpression',
    ])
    facts.tree?.iterate({
      enter: (ref) => {
        if (!keep.has(ref.name)) return
        if (!this.nodes.has(ref.name)) this.nodes.set(ref.name, [])
        this.nodes.get(ref.name)!.push(ref.node)
      },
    })
  }
  bindImport(local: string, binding: Binding) {
    this.bindings.set(local, binding)
    const entry = this.pythonImports.get(local)?.find((i) => i.line === binding.line)
    if (entry) entry.binding = binding
  }
  // Resolve imports where the reference occurs. A function may reuse an
  // alias from a sibling, and each arm of an if can import its own helper.
  pythonImport(local: string, scope: Item, position: number) {
    const candidates = this.pythonImports.get(local)
    if (!candidates) return
    let depth = -1
    const nearest: typeof candidates = []
    for (const entry of candidates) {
      const owner = this.owner(entry.line)
      if (
        owner !== this.file &&
        owner !== scope &&
        (!owner.span ||
          owner.symbolType === 'class' ||
          !scope.span ||
          owner.span.start > scope.span.start ||
          owner.span.end < scope.span.end)
      )
        continue
      const level = owner === this.file ? 0 : owner.span!.start
      if (level < depth) continue
      if (level > depth) nearest.length = 0
      nearest.push(entry)
      depth = level
    }
    const first = nearest[0]
    if (!first) return
    const line = this.facts.lineAt(position)
    const preceding = nearest.findLast((i) => i.line <= line)
    // Repeated imports (including alternative package paths) can point
    // to the exact same declaration. Prefer a citation before the call.
    if (
      nearest.every((i) =>
        i.binding && first.binding
          ? i.binding.target === first.binding.target && i.binding.name === first.binding.name
          : i.spec === first.spec && i.name === first.name,
      )
    ) {
      if (!preceding && this.owner(first.line) === scope && scope !== this.file) return null
      return preceding ?? first
    }
    // Different targets require a directly enclosing branch. A call after
    // the branches join has no unique binding and must stay unresolved.
    if (!preceding) return null
    const stmt = this.all('ImportStatement').find((n) => this.line(n) === preceding.line)
    const block = stmt?.parent
    if (
      stmt &&
      block?.name === 'Body' &&
      block.parent?.name !== 'FunctionDefinition' &&
      stmt.from <= position &&
      position < block.to &&
      block.from <= position
    )
      return preceding
    return null
  }
  all(name: string) {
    return this.nodes.get(name) || []
  }
  read = (n?: SyntaxNode | null) => (n ? this.text.slice(n.from, n.to) : '')
  line = (n: SyntaxNode) => this.facts.lineAt(n.from)
  proof = (n: SyntaxNode | number, label: string): Proof => ({
    file: this.path,
    line: typeof n === 'number' ? n : this.line(n),
    label,
  })
  symbol(name: string) {
    return single(
      this.symbols.filter((s) => s.name === name && !['table', 'view'].includes(s.symbolType!)),
    )
  }
  local(name: string, line: number) {
    const choices = this.symbols.filter(
      (s) => s.name === name && ['function', 'class', 'route', 'method'].includes(s.symbolType!),
    )
    const scope = (s: Item) =>
      this.symbols
        .filter(
          (parent) =>
            parent.id !== s.id &&
            parent.span!.start < s.span!.start &&
            parent.span!.end >= s.span!.end &&
            ['function', 'class', 'route', 'method'].includes(parent.symbolType!),
        )
        .at(-1)
    const visible = choices
      .map((item) => ({ item, parent: scope(item) }))
      .filter(({ parent }) => !parent || (parent.span!.start <= line && parent.span!.end >= line))
    const nearest = Math.max(...visible.map((v) => v.parent?.span?.start || 0))
    return single(visible.filter((v) => (v.parent?.span?.start || 0) === nearest))?.item
  }
  owner(line: number) {
    let target = this.file
    for (const sym of this.symbols) {
      if (sym.span!.start > line) break
      if (sym.span!.end >= line && !['table', 'view', 'type'].includes(sym.symbolType!)) target = sym
    }
    return target
  }
  context(node: SyntaxNode) {
    const attribute = enclosing(node, 'JSXAttribute', 'FunctionDefinition', 'FunctionDeclaration')
    if (attribute?.name === 'JSXAttribute') {
      const inline = this.symbols.find(
        (s) => s.info === 'Callback prop' && s.span?.start === this.line(attribute),
      )
      if (inline) return inline
    }
    const fn = enclosing(
      node,
      'FunctionDefinition',
      'FunctionDeclaration',
      'MethodDeclaration',
      'VariableDeclaration',
    )
    if (
      fn &&
      (fn.name !== 'VariableDeclaration' ||
        fn.getChild('ArrowFunction') ||
        fn.getChild('FunctionExpression'))
    ) {
      const name = this.read(
        fn.getChild('VariableDefinition') ||
          fn.getChild('VariableName') ||
          fn.getChild('PropertyDefinition'),
      )
      const item = this.symbols.find(
        (s) =>
          s.name === name &&
          s.span?.start === this.line(fn.parent?.name === 'DecoratedStatement' ? fn.parent : fn),
      )
      if (item) return item
    }
    return this.owner(this.line(node))
  }
}
export type Sources = Map<string, SourceFile>
export function resolveSymbol(files: Sources, f: SourceFile, name: string, binding?: Binding) {
  const [base, member, extra] = name.split('.')
  if (extra) return
  const imp = binding ?? f.bindings.get(base)
  if (!imp) return member ? undefined : f.symbol(base)
  const target = files.get(imp.target)
  if (!target) return
  if (member) {
    if (imp.name === '*') return target.symbol(member)
    const method = target.symbol(imp.name + '.' + member)
    return method?.info === 'Exported object method' ? method : undefined
  }
  if (imp.name === 'default') {
    const exported = target.text.match(
      /\bexport\s+default\s+(?:(?:async\s+)?(?:function|class)\s+)?([\w$]+)/,
    )?.[1]
    return target.symbol(exported || base)
  }
  return target.symbol(imp.name)
}
export const testFile = (p: string) =>
  /(?:^|\/)(?:__tests__|tests?|specs?|e2e)(?:\/|$)|(?:^|\/)(?:test_[^/]+|[^/]+_test)\.py$|\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(
    p,
  )
const webDir = /^(?:web|website|frontend|client|ui|www)$/i
const serverDir = /^(?:backend|server|api)$/i
// A boundary needs an application entry point or a paired client/server
// layout. A coincidental common path prefix is insufficient to break a tie.
export class Applications {
  private roots = new Set<string>()
  private homes = new Map<string, Proof[]>()
  project(path: string) {
    return this.compose.project(path)
  }
  constructor(
    files: Sources,
    readonly compose: ComposeProjects,
  ) {
    for (const root of compose.roots) if (root) this.roots.add(root)
    const clients = new Set<string>(),
      servers = new Set<string>()
    for (const f of files.values()) {
      if (testFile(f.path)) continue
      const parts = f.path.split('/').slice(0, -1)
      parts.forEach((p, i) => {
        const dir = parts.slice(0, i).join('/')
        if (webDir.test(p)) clients.add(dir)
        if (serverDir.test(p)) servers.add(dir)
      })
      if (
        !f
          .all('CallExpression')
          .some((n) => /^(?:(?:fastapi|flask)\.)?(?:FastAPI|Flask|express)$/.test(f.read(n.firstChild)))
      )
        continue
      let dir = dirname(f.path)
      for (const p of parts)
        if (serverDir.test(p)) {
          dir = parts.slice(0, parts.indexOf(p)).join('/')
          break
        }
      if (basename(dir) === 'src') dir = dirname(dir)
      this.roots.add(dir)
      const homes = f.facts.routes.filter((r) => r.method === 'GET' && r.url === '/')
      for (const r of homes) {
        const owner = f.owner(r.line)
        if (!owner.span) continue
        const src = f.text
          .split('\n')
          .slice(r.line - 1, owner.span.end)
          .join('\n')
        if (
          !/\b(?:FileResponse|send_file|sendFile|render_template)\s*\([^)]*["']index\.html["']/.test(src)
        )
          continue
        const rows = this.homes.get(dir) || []
        rows.push(f.proof(r.line, 'Application root serves the web entry'))
        this.homes.set(dir, rows)
      }
    }
    for (const c of clients) if (servers.has(c)) this.roots.add(c)
    for (const f of files.values())
      if (/(?:^|\/)index\.html$/i.test(f.path) && /<base\s[^>]*href\s*=/i.test(f.text))
        this.homes.delete(this.of(f.path))
  }
  of(path: string) {
    for (let dir = dirname(path); dir; dir = dirname(dir)) if (this.roots.has(dir)) return dir
    return ''
  }
  home(path: string) {
    return single(this.homes.get(this.of(path)) || [])
  }
  local<T>(path: string, items: T[], file: (item: T) => string) {
    const root = this.of(path)
    const project = this.project(path)
    return items.filter((item) => {
      const candidate = file(item)
      if (candidate.startsWith('attached/')) return true
      if (this.project(candidate) !== project) return false
      return (!root && !this.roots.has('')) || this.of(candidate) === root
    })
  }
}
