import type { SyntaxNode } from '@lezer/common'
import type { Item, Link, Model, Proof } from '../model'
import { children, enclosing, single, type SourceFile, type Sources } from './source'

// This pass runs only after the normal database and simple response checks.
// It verifies a closed set of Python data operations. Any unrecognized call,
// missing input, cycle, parse error or exhausted budget stops the proof.
const words = (names: string) => new Set(names.split(/\s+/))
const builtins = words(
  'abs all any bool dict enumerate filter float frozenset int isinstance iter len list map max min next range reversed round set slice sorted str sum tuple zip dict.fromkeys',
)
const errors = words(
  'ValueError TypeError IndexError KeyError ArithmeticError ZeroDivisionError OverflowError',
)
const libraries = words(
  'collections.Counter collections.defaultdict itertools.groupby itertools.chain itertools.combinations itertools.pairwise ' +
    'statistics.mean statistics.median statistics.fmean statistics.pstdev statistics.stdev bisect.bisect_left bisect.bisect_right ' +
    'datetime.date datetime.datetime datetime.datetime.now datetime.datetime.fromtimestamp datetime.datetime.fromisoformat datetime.timedelta zoneinfo.ZoneInfo ' +
    'math.log math.log2 math.sqrt math.ceil math.floor math.exp math.sin math.cos math.isfinite math.fsum ' +
    'json.dumps json.loads hashlib.sha256 hashlib.sha512 ' +
    'scipy.spatial.distance.cdist scipy.stats.fisher_exact scipy.stats.hypergeom.sf scipy.stats.norm.cdf scipy.stats.norm.sf',
)
const arrays = words(
  'abs all any arange argmax argmin argsort array asarray broadcast_to clip concatenate count_nonzero cumsum dot exp flatnonzero full ' +
    'linspace log log2 max maximum maximum.reduce mean median min minimum minimum.reduce ones ones_like percentile quantile random.default_rng ' +
    'reshape round sort sqrt stack std sum tile unique var where zeros zeros_like',
)
const numbers = words(
  'all any argmax argmin argsort astype clip cumsum max mean min reshape round std sum var',
)
const random = words('choice dirichlet integers normal random uniform')
const reading = words(
  'get items keys values count index startswith endswith partition removeprefix removesuffix split strip lower upper casefold join encode hexdigest date isoformat timestamp weekday',
)
const writing = words('add append extend setdefault update')
const simpleName = /^[A-Za-z_]\w*$/
const definition = (node: SyntaxNode) =>
  node.parent?.name === 'DecoratedStatement' ? node.parent : node
const assigned = (node: SyntaxNode) => node.getChild('AssignOp')?.nextSibling
const key = (f: SourceFile, n: SyntaxNode) => f.path + '#' + n.from
const identifier = (f: SourceFile, n: SyntaxNode) => f.read(n.getChild('VariableName'))

// A success path must produce a result. A validation error can terminate
// another arm, but a fall-through is never a verified computation.
export function explicitResult(body: SyntaxNode): boolean {
  const last = children(body).at(-1)
  if (last?.name === 'ReturnStatement') return !!last.firstChild?.nextSibling
  if (last?.name === 'RaiseStatement') return true
  if (
    (last?.name === 'IfStatement' && last.getChild('else')) ||
    (last?.name === 'TryStatement' &&
      last.getChild('except') &&
      !last.getChild('finally') &&
      !last.getChild('else'))
  ) {
    const arms = last.getChildren('Body')
    return arms.length >= 2 && arms.every(explicitResult)
  }
  return false
}
export function routeDecorator(f: SourceFile, d: SyntaxNode) {
  const raw = f.read(d)
  if (!/^@(?:\w+\.)+(?:get|post|patch|delete|put|options|head|route|api_route)\s*\(/i.test(raw))
    return false
  let simple = true
  nodesIn(d, (n) => {
    if (n.type.isError || n.name === 'CallExpression') simple = false
  })
  return simple
}

// Visit just one lexical scope. An inner function is checked when called.
function nodesIn(node: SyntaxNode, visit: (n: SyntaxNode) => void) {
  node.cursor().iterate((ref) => {
    const n = ref.node
    if (n.name === 'TypeDef' || n.name === 'Comment') return false
    visit(n)
    if (['ImportStatement', 'FunctionDefinition', 'ClassDefinition'].includes(n.name)) return false
  })
}
function parameters(f: SourceFile, node: SyntaxNode) {
  const list = children(node.getChild('ParamList'))
  return list
    .filter((n, i) => n.name === 'VariableName' && list[i - 1]?.name !== 'AssignOp')
    .map((n) => f.read(n))
}
function localNames(f: SourceFile, body: SyntaxNode, fn?: SyntaxNode) {
  const names = new Map<string, SyntaxNode[]>()
  function bind(name: string, scope: SyntaxNode) {
    if (!names.has(name)) names.set(name, [])
    names.get(name)!.push(scope)
  }
  if (fn) for (const p of parameters(f, fn)) bind(p, fn)
  function add(n: SyntaxNode, scope = body) {
    if (n.name === 'VariableName') bind(f.read(n), scope)
    else if (['TupleExpression', 'ArrayExpression', 'ParenthesizedExpression'].includes(n.name))
      children(n).forEach((c) => add(c, scope))
  }
  nodesIn(body, (n) => {
    if (n.name === 'AssignStatement' || n.name === 'NamedExpression') {
      if (!assigned(n)) return
      for (const node of children(n)) {
        if (node.name === 'TypeDef' || f.read(node) === ':=') break
        if (node.name === 'AssignOp') {
          if (node.nextSibling?.nextSibling?.name === 'AssignOp') continue
          break
        }
        add(node)
      }
    }
    if (n.name === 'LambdaExpression') for (const p of parameters(f, n)) bind(p, n)
    if (n.name === 'for')
      for (let v = n.nextSibling; v && v.name !== 'in'; v = v.nextSibling)
        add(v, n.parent?.name === 'ForStatement' ? body : n.parent!)
  })
  return names
}

type Scope = {
  f: SourceFile
  body: SyntaxNode
  item?: Item
  names: Map<string, SyntaxNode[]>
  position?: number
  outer?: Scope
  // Only the module expression that initializes a constant may use a static data file.
  module?: boolean
}
type RecordType = { f: SourceFile; node: SyntaxNode; model: boolean }
type Edge = { link: Link; call: SyntaxNode }
type Checked = {
  refs: Proof[]
  via?: Link
  record?: RecordType
  output: 'data' | 'generator' | 'mutation'
}
const unsupported = Symbol('outside the computation subset')
function requireProof(value: unknown): asserts value {
  if (!value) throw unsupported
}

export function computedResponse(
  model: Model,
  sources: Sources,
  calls: Map<string, Link[]>,
  handler: Item,
) {
  if (!handler.file?.endsWith('.py') || !handler.span) return
  const active = new Set<string>(),
    checked = new Map<string, Checked>()
  const data = new Map<string, RecordType | undefined>()
  const records = new Map<string, RecordType>()
  const assignments = new Map<string, SyntaxNode[]>()
  const returns = new Map<string, RecordType>()
  const refs: Proof[] = []
  let work = 0
  const numeric = new Set<string>()
  let samples = false
  let resource = false
  function enter(id: string) {
    requireProof(
      ++work <= 65000 && active.size < 32 && !active.has(id) && checked.size + active.size < 192,
    )
    active.add(id)
  }
  function declared(f: SourceFile, name: string) {
    const id = f.path + '\0' + name
    if (!assignments.has(id))
      assignments.set(
        id,
        f
          .all('AssignStatement')
          .filter((n) => n.parent?.name === 'Script' && f.read(n.firstChild) === name),
      )
    return assignments.get(id)!
  }
  function bound(s: Scope, name: string): Scope | undefined {
    const at = s.position ?? s.body.from
    for (let p: Scope | undefined = s; p; p = p.outer)
      if (p.names.get(name)?.some((range) => range.from <= at && range.to > at)) return p
  }
  // Bind an import in the function where it appears. A later, unrelated
  // function may have a different import with the very same local name.
  function imported(s: Scope, name: string) {
    const { f } = s
    const imp = f.pythonImport(name, s.item ?? f.file, s.position ?? s.body.from)
    requireProof(imp !== null)
    if (!imp) return
    const link = imp.binding
    if (link) {
      return { file: sources.get(link.target), name: link.name, line: link.line }
    }
    return { canonical: imp.spec + (imp.name === '*' ? '' : '.' + imp.name), line: imp.line }
  }
  function reference(s: Scope, raw: string, line: number) {
    const [base, ...path] = raw.split('.')
    const imp = imported(s, base)
    if (imp) {
      requireProof(!declared(s.f, base).length && !s.f.local(base, line))
      if (imp.canonical) return { library: [imp.canonical, ...path].join('.'), line: imp.line }
      const f = imp.file
      const name = imp.name === '*' ? path[0] : imp.name
      requireProof(f && name && path.length === (imp.name === '*' ? 1 : 0))
      return { f, name, item: f.symbol(name), line: imp.line }
    }
    const f = s.f
    const item = f.local(base, line)
    if (!item && !declared(f, base).length && (builtins.has(raw) || errors.has(raw)))
      return { library: raw }
    requireProof(!path.length)
    return { f, name: base, item }
  }
  function library(s: Scope, raw: string) {
    const [base, ...suffix] = raw.split('.')
    if (bound(s, base) || declared(s.f, base).length || s.f.local(base, s.f.line(s.body))) return
    const imp = imported(s, base)
    return imp?.canonical ? [imp.canonical, ...suffix].join('.') : undefined
  }
  function moduleValue(f: SourceFile, name: string): RecordType | undefined {
    const decl = single(declared(f, name))
    requireProof(decl)
    const id = key(f, decl)
    if (data.has(id)) return data.get(id)
    enter(id)
    const expr = assigned(decl)
    requireProof(expr)
    const scope = { f, body: expr, module: true, names: localNames(f, expr) }
    inspect(scope, expr, [], refs)
    if (!['Number', 'String', 'Boolean', 'None'].includes(expr.name))
      refs.push(f.proof(decl, 'Module data · ' + name))
    const t = returns.get(key(f, expr))
    data.set(id, t)
    active.delete(id)
    return t
  }
  // Admit plain data records, checking validation code as well as any
  // instance method actually invoked. Arbitrary constructors are not data.
  function recordType(f: SourceFile, item: Item): RecordType {
    const previous = records.get(item.id)
    if (previous) return previous
    enter(item.id)
    const node = single(f.all('ClassDefinition').filter((n) => identifier(f, n) === item.name))
    requireProof(node && item.span)
    const scope: Scope = { f, body: node, names: new Map() }
    const decorations = definition(node).getChildren('Decorator')
    const bases = children(node.getChild('ArgList')).filter((n) => !['(', ')', ','].includes(n.name))
    let model = false
    if (decorations.length) {
      const d = single(decorations)
      requireProof(
        d &&
          !bases.length &&
          library(scope, identifier(f, d)) === 'dataclasses.dataclass' &&
          !d.getChild('ArgList'),
      )
    } else {
      const base = single(bases)
      requireProof(base)
      const value = reference(scope, f.read(base), f.line(base))
      model =
        value.library === 'pydantic.BaseModel' ||
        !!(value.f && value.item?.symbolType === 'class' && recordType(value.f, value.item).model)
      requireProof(model)
    }
    for (const n of children(node.getChild('Body'))) {
      if (
        n.name === ':' ||
        n.name === 'PassStatement' ||
        (n.name === 'ExpressionStatement' && n.firstChild?.name === 'String')
      )
        continue
      if (n.name === 'AssignStatement') {
        requireProof(n.firstChild?.name === 'VariableName')
        const value = assigned(n)
        if (value) inspect(scope, value, [], refs)
        continue
      }
      const fn = n.name === 'DecoratedStatement' ? n.getChild('FunctionDefinition') : n
      requireProof(fn?.name === 'FunctionDefinition' && !identifier(f, fn).startsWith('__'))
      const name = identifier(f, fn)
      // A user-defined get(), update() or model_dump() can have effects
      // even though the built-in method with the same spelling is safe.
      if (
        n !== fn ||
        name === 'model_dump' ||
        [reading, writing, numbers, random].some((names) => names.has(name))
      ) {
        const method = f.local(name, f.line(fn))
        requireProof((n === fn || model) && method)
        check(method)
      }
    }
    const info = { f, node, model }
    records.set(item.id, info)
    active.delete(item.id)
    return info
  }
  function record(s: Scope, expr: SyntaxNode) {
    const { f } = s
    if (expr.name === 'CallExpression') return returns.get(key(f, expr))
    if (expr.name !== 'VariableName') return
    const name = f.read(expr)
    const local = bound(s, name)
    if (local) {
      const assign = single(
        f
          .all('AssignStatement')
          .filter(
            (n) =>
              f.read(n.firstChild) === name &&
              n.from >= local.body.from &&
              n.to <= expr.from &&
              f.context(n).id === local.item?.id,
          ),
      )
      const value = assign && assigned(assign)
      if (value) return returns.get(key(f, value))
      return
    }
    const source = reference(s, name, f.line(expr))
    if (source.f && source.name) return moduleValue(source.f, source.name)
  }
  function invoke(s: Scope, n: SyntaxNode, edges: Edge[], proof: Proof[]) {
    const { f } = s
    const callee = n.firstChild!
    const raw = f.read(callee)
    const line = f.line(n)
    const parts = raw.split('.')
    const base = parts[0]
    const dotted = parts.every((p) => simpleName.test(p))
    const local = dotted && bound(s, base)
    if (local && parts.length === 1) {
      // A data-dependent choice between two known pure functions.
      const decl = single(
        f
          .all('AssignStatement')
          .filter(
            (a) =>
              f.read(a.firstChild) === base &&
              a.from >= local.body.from &&
              a.to < n.from &&
              f.context(a).id === local.item?.id,
          ),
      )
      const value = decl && assigned(decl)
      requireProof(value?.name === 'ConditionalExpression')
      const [yes, , , , no] = children(value)
      for (const arm of [yes, no])
        requireProof(arm?.name === 'VariableName' && libraries.has(library(s, f.read(arm)) || ''))
      proof.push(f.proof(value, 'Calculation alternatives'))
      return
    }
    // Module members must resolve to an actual import. The spelling of
    // an attribute such as "get" or "sum" alone is never sufficient.
    if (dotted && !local && (parts.length === 1 || imported(s, base) || raw === 'dict.fromkeys')) {
      const ref = reference(s, raw, line)
      if (ref.library) {
        const lib = ref.library
        if (errors.has(lib)) {
          requireProof(n.parent?.name === 'RaiseStatement')
          return
        }
        if (builtins.has(lib)) return
        if (s.module && lib === 'pathlib.Path') {
          requireProof(f.read(n) === 'Path(__file__)')
          return
        }
        if (s.body.name === 'ClassDefinition' && ['pydantic.ConfigDict', 'pydantic.Field'].includes(lib))
          return
        const numpy = lib.startsWith('numpy.') && arrays.has(lib.slice(6))
        requireProof(numpy || libraries.has(lib))
        if (numpy || /^(scipy|math|statistics)\./.test(lib)) {
          numeric.add(numpy ? 'NumPy' : lib.startsWith('scipy.') ? 'SciPy' : lib.split('.')[0])
          if (lib === 'numpy.random.default_rng') {
            samples = true
            proof.push(f.proof(n, 'Random number generator'))
          }
          if (!proof.some((p) => p.label.startsWith('Calculation · ')))
            proof.push(f.proof(n, 'Calculation · ' + lib))
        }
        if (ref.line) proof.push(f.proof(ref.line, 'Library import · ' + base))
        return
      }
      const target = ref.item
      requireProof(ref.f && target && !declared(ref.f, target.name).length)
      if (target.symbolType === 'class') {
        returns.set(key(f, n), recordType(ref.f, target))
        proof.push(f.proof(n, 'Data record · ' + target.name))
        return
      }
      // Calls in module-level expressions have no enclosing function link.
      if (s.item) {
        const link = single(
          (calls.get(s.item.id) || []).filter((l) => l.to === target.id && l.evidence?.line === line),
        )
        requireProof(link)
        edges.push({ link, call: n })
      }
      if (ref.line) proof.push(f.proof(ref.line, 'Helper import · ' + base))
      const result = check(target, s)
      if (result.output === 'mutation') requireProof(n.parent?.name === 'ExpressionStatement')
      if (result.output === 'generator') requireProof(n.parent?.name !== 'ReturnStatement')
      if (result.record) returns.set(key(f, n), result.record)
      return
    }
    requireProof(callee.name === 'MemberExpression' && callee.lastChild?.name === 'PropertyName')
    const receiver = callee.firstChild!
    const method = f.read(callee.lastChild)
    if (reading.has(method)) return
    if (writing.has(method)) {
      let root = receiver
      while (root.name === 'MemberExpression' && root.firstChild) root = root.firstChild
      requireProof(!s.module && root.name === 'VariableName' && bound(s, f.read(root)))
      return
    }
    if (numbers.has(method) || random.has(method)) {
      requireProof(f.facts.imports.some((i) => /^numpy(?:\.|$)/.test(i.spec)))
      return
    }
    if (s.module && method === 'resolve' && f.read(receiver) === 'Path(__file__)') return
    if (s.module && method === 'read_text' && receiver.name === 'VariableName') {
      const source = single(declared(f, f.read(receiver)))
      const parent = enclosing(n, 'CallExpression')
      requireProof(
        source &&
          f.read(assigned(source)).startsWith('Path(__file__)') &&
          parent &&
          library(s, f.read(parent.firstChild)) === 'json.loads',
      )
      resource = true
      proof.push(
        f.proof(source, 'Module resource path'),
        f.proof(n, 'JSON loaded at module initialization'),
      )
      return
    }
    const type = record(s, receiver)
    requireProof(type)
    if (method === 'model_dump' && type.model) return
    const target = type.f.symbols.find(
      (it) =>
        it.name === method &&
        it.span &&
        it.span.start > type.f.line(type.node) &&
        it.span.end <= type.f.facts.lineAt(type.node.to),
    )
    requireProof(target)
    check(target)
    proof.push(f.proof(n, 'Record method · ' + method))
  }
  function variable(s: Scope, n: SyntaxNode) {
    const { f } = s
    const name = f.read(n)
    if (bound(s, name) || n.nextSibling?.name === 'AssignOp' || (s.module && name === '__file__')) return
    let member = n
    while (
      member.parent?.name === 'MemberExpression' &&
      member.parent.firstChild?.from === member.from &&
      member.parent.lastChild?.name === 'PropertyName'
    )
      member = member.parent
    if (member.parent?.name === 'CallExpression' && member.parent.firstChild?.from === member.from) {
      // invoke checks the entire name of a function, and identifiers used
      // as data receivers still need their own evidence.
      if (member === n || imported(s, name) || f.read(member) === 'dict.fromkeys') return
    }
    const imp = imported(s, name)
    const ref = reference(s, imp?.name === '*' && member !== n ? f.read(member) : name, f.line(n))
    if (ref.library) {
      requireProof(
        builtins.has(ref.library) ||
          errors.has(ref.library) ||
          libraries.has(ref.library) ||
          [
            'datetime.timezone.utc',
            'numpy.inf',
            'numpy.nan',
            'numpy.pi',
            'math.pi',
            'numpy.float64',
            'numpy.int64',
          ].includes(library(s, f.read(member)) || ''),
      )
      return
    }
    requireProof(ref.f && ref.name)
    if (ref.item && ref.item.symbolType === 'function') {
      // For example, a key passed to sorted(). Unknown callbacks are unsafe.
      check(ref.item, s)
      return
    }
    moduleValue(ref.f, ref.name)
  }
  function inspect(s: Scope, node: SyntaxNode, edges: Edge[], proof: Proof[]) {
    const { f } = s
    nodesIn(node, (n) => {
      s.position = n.from
      requireProof(++work <= 65000 && !n.type.isError)
      switch (n.name) {
        case 'WithStatement':
        case 'ScopeStatement':
        case 'GlobalStatement':
        case 'NonlocalStatement':
        case 'DeleteStatement':
        case 'ClassDefinition':
        case 'AwaitExpression':
        case 'YieldExpression':
        case 'DecoratedStatement':
        case 'AsyncStatement':
        case 'ExecStatement':
          throw unsupported
        case 'FunctionDefinition': {
          // Nested defaults are evaluated when the definition is reached,
          // even if the function itself is never invoked.
          const params = n.getChild('ParamList')
          if (params)
            nodesIn(params, (p) => requireProof(p.name !== 'CallExpression' && !p.type.isError))
          break
        }
        case 'ImportStatement': {
          const imps = f.facts.imports.filter((i) => i.line === f.line(n))
          requireProof(
            imps.length &&
              imps.every(
                (i) =>
                  i.bindings.length &&
                  i.bindings.every((b) => {
                    const ref = imported(s, b.local)
                    return (
                      ref?.file ||
                      (!!ref?.canonical &&
                        /^(math|statistics|datetime|numpy|scipy|itertools|collections|bisect|functools|json|hashlib)(\.|$)/.test(
                          ref.canonical,
                        ))
                    )
                  }),
              ),
          )
          proof.push(f.proof(n, 'Function-local import'))
          break
        }
        case 'RaiseStatement':
          requireProof(
            errors.has(f.read(n.firstChild?.nextSibling?.firstChild || n.firstChild?.nextSibling)),
          )
          const guard = enclosing(n, 'IfStatement')
          if (guard) proof.push(f.proof(guard, 'Validation condition'))
          proof.push(f.proof(n, 'Validation failure'))
          break
        case 'AssignStatement':
        case 'UpdateStatement': {
          let first = n.firstChild
          while (first?.name === 'MemberExpression') {
            requireProof(first.lastChild?.name !== 'PropertyName')
            first = first.firstChild
          }
          if (first?.name === 'VariableName') requireProof(bound(s, f.read(first)))
          break
        }
        case 'CallExpression':
          invoke(s, n, edges, proof)
          break
        case 'VariableName':
          variable(s, n)
          break
        case 'BinaryExpression':
          if (
            f.read(n.firstChild?.nextSibling) === '|' &&
            children(n).some((c) => c.name.startsWith('Dictionary'))
          )
            proof.push(f.proof(n, 'Combined dictionaries'))
          break
      }
    })
  }

  function check(item: Item, caller?: Scope): Checked {
    const cached = checked.get(item.id)
    if (cached) return cached
    enter(item.id)
    requireProof(item.file?.endsWith('.py') && item.span)
    const f = sources.get(item.file!)!
    const fn = single(
      f
        .all('FunctionDefinition')
        .filter((n) => identifier(f, n) === item.name && f.line(definition(n)) === item.span!.start),
    )
    const body = fn?.getChild('Body')
    requireProof(fn && body)
    const outer =
      caller?.f === f && caller.body.from <= fn.from && caller.body.to >= fn.to ? caller : undefined
    const s: Scope = { f, body, item, names: localNames(f, body, fn), outer }
    for (const d of definition(fn).getChildren('Decorator')) {
      if (item === handler && routeDecorator(f, d)) continue
      const name = library(s, identifier(f, d))
      requireProof(
        name &&
          [
            'functools.lru_cache',
            'functools.cache',
            'pydantic.model_validator',
            'pydantic.field_validator',
          ].includes(name),
      )
      requireProof(!d.getChild('ArgList')?.getChild('CallExpression'))
    }
    const params = fn.getChild('ParamList')
    const evidence: Proof[] = []
    const edges: Edge[] = []
    if (params) {
      if (item === handler)
        for (const p of params.getChildren('VariableName')) {
          if (p.prevSibling?.name === 'AssignOp') continue
          const type = p.nextSibling
          if (type?.name === 'TypeDef')
            requireProof(/^:\s*(?:str|int|float|bool|list|dict)(?:\s*\|\s*None)?\s*$/.test(f.read(type)))
          else
            requireProof(
              type?.name === 'AssignOp' &&
                ['Number', 'String', 'Boolean'].includes(type.nextSibling?.name || ''),
            )
        }
      inspect(s, params, edges, evidence)
    }
    inspect(s, body, edges, evidence)
    const results: SyntaxNode[] = []
    const yields: SyntaxNode[] = []
    nodesIn(body, (n) => {
      if (n.name === 'ReturnStatement') results.push(n)
      if (n.name === 'YieldStatement') yields.push(n)
    })
    if (item === handler) requireProof(!yields.length && results.length)
    if (!yields.length && results.length) requireProof(explicitResult(body))
    const result = results.at(-1)?.firstChild?.nextSibling
    requireProof(result || (item !== handler && (yields.length || outer)))
    const value =
      result &&
      (result.name === 'BinaryExpression' && f.read(result.firstChild?.nextSibling) === '|'
        ? result.firstChild
        : result)
    // Follow only direct result producers. Sibling computations are cited
    // separately rather than drawn as if they called each other.
    const via =
      results.length === 1
        ? edges.find((e) => e.call.from === value?.from && e.call.to === value.to)?.link
        : undefined
    const summary: Checked = {
      via,
      output: yields.length ? 'generator' : results.length ? 'data' : 'mutation',
      record: results.length === 1 && result ? returns.get(key(f, result)) : undefined,
      refs: [
        ...results.map((n) => f.proof(n, 'Return from ' + item.name)),
        ...yields.map((n) => f.proof(n, 'Values yielded by ' + item.name)),
        ...edges.map(({ link, call }) =>
          f.proof(call, item.name + ' calls ' + model.items.get(link.to)!.name),
        ),
        ...evidence,
      ],
    }
    checked.set(item.id, summary)
    active.delete(item.id)
    return summary
  }
  try {
    const root = check(handler)
    const trail: Link[] = []
    let result = root
    while (result.via) {
      trail.push(result.via)
      result = checked.get(result.via.to)!
    }
    requireProof(result.output === 'data' && result.refs.length)
    const support = [
      ...result.refs,
      ...root.refs,
      ...refs,
      ...Array.from(checked.values()).flatMap((c) => c.refs),
    ]
    const highlights = [
      'JSON loaded at module initialization',
      'Random number generator',
      'Calculation · scipy',
      'Calculation · numpy',
      'Combined dictionaries',
    ].flatMap((label) => support.filter((r) => r.label.startsWith(label)).slice(0, 1))
    return {
      trail,
      refs: [result.refs[0], ...highlights, ...support],
      detail: [
        'The result is computed in memory.',
        samples && 'The calculation uses a local random number generator.',
        resource && 'The inputs include JSON loaded at module initialization.',
        numeric.size > 0 && 'The numerical operations use ' + Array.from(numeric).join(', ') + '.',
        'Checked ' +
          checked.size +
          ' local function' +
          (checked.size === 1 ? '' : 's') +
          ' in source. No database operation was found.',
      ]
        .filter(Boolean)
        .join(' '),
    }
  } catch (reason) {
    if (reason !== unsupported) throw reason
    return
  }
}
