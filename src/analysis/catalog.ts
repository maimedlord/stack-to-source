import { basename, dirname, type Item, type SymbolType } from '../model'
import type { Facts, Define } from './parse'
import { normalize, single, type SourceFile, type Sources } from './source'
import type { Linker } from './build'

type Use = { name: string; line: number }
export type Catalog = {
  imports: (Use & { relative?: boolean })[]
  refs: Use[]
  namespace?: string
}
const supported = ['Ruby', 'Dart', 'Terraform', 'PHP', 'C++', 'H', 'HPP', 'C']
const padded = (s: string) => s.replace(/./g, ' ')

// Small, bounded indexes for languages without a syntax tree. Mask literals
// and comments first so braces and examples inside them do not create code.
function maskLines(lines: string[], lang: string) {
  const ruby = lang === 'Ruby',
    tf = lang === 'Terraform',
    php = lang === 'PHP'
  let block = '',
    heredoc = ''
  return lines.map((line) => {
    if (heredoc) {
      if (line.trim() === heredoc) heredoc = ''
      return ''
    }
    if (ruby && /^=begin\b/.test(line)) block = '=end'
    if (block === '=end') {
      if (/^=end\b/.test(line)) block = ''
      return ''
    }
    let s = '',
      start = 0
    for (let i = 0; i < line.length;) {
      if (block) {
        const at = line.indexOf(block, i)
        if (at < 0) return s
        i = at + block.length
        s += padded(line.slice(start, i))
        start = i
        block = ''
        continue
      }
      const c = line[i]
      if (
        ((ruby || tf || php) && c === '#' && !(php && line[i + 1] === '[')) ||
        (!ruby && line.startsWith('//', i))
      )
        return s + line.slice(start, i)
      if (!ruby && line.startsWith('/*', i)) {
        s += line.slice(start, i)
        start = i
        block = '*/'
        i += 2
        continue
      }
      if ((tf || ruby) && line.startsWith('<<', i)) {
        const doc = line.slice(i).match(/^<<[-~]?\s*['"]?([A-Z_]\w*)['"]?\s*$/)
        if (doc) {
          heredoc = doc[1]
          return s + line.slice(start, i)
        }
      }
      if (c === '"' || c === "'") {
        s += line.slice(start, i)
        start = i
        if (lang === 'Dart' && line.startsWith(c.repeat(3), i)) {
          block = c.repeat(3)
          i += 3
          continue
        }
        i++
        while (i < line.length) {
          if (line[i] === '\\') i += 2
          else if (line[i++] === c) break
        }
        s += padded(line.slice(start, i))
        start = i
        continue
      }
      i++
    }
    return s + line.slice(start)
  })
}

type Mark = { name: string; type: SymbolType; start: number; end: number; depth: number }
export function catalogDeclarations(lang: string, lines: string[], facts: Facts, define: Define) {
  if (!supported.includes(lang)) return
  const code = maskLines(lines, lang)
  const catalog: Catalog = { imports: [], refs: [] }
  facts.catalog = catalog
  const marks: Mark[] = [],
    stack: Mark[] = []
  const ref = (name: string, line: number) => {
    if (catalog.refs.length < 12000) catalog.refs.push({ name, line })
  }
  let depth = 0
  let locals = false
  for (const [i, raw] of code.entries()) {
    const s = raw.trim(),
      original = lines[i].trim(),
      line = i + 1
    if (!s) continue
    const mark = (name: string, type: SymbolType, opens = true) => {
      const m = { name, type, start: line, end: line, depth }
      if (marks.length >= 1500) return
      marks.push(m)
      if (opens) stack.push(m)
    }
    const addImport = (name: string, relative = false) => catalog.imports.push({ name, line, relative })
    if (lang === 'Terraform') {
      const pair =
        depth === 0 &&
        /^(?:data|resource)\b/.test(s) &&
        original.match(/^(data|resource)\s+"([\w-]+)"\s+"([\w-]+)"\s*\{/)
      const unit =
        depth === 0 &&
        /^(?:variable|output|module|provider)\b/.test(s) &&
        original.match(/^(variable|output|module|provider)\s+"([\w-]+)"\s*\{/)
      if (pair) mark((pair[1] === 'data' ? 'data.' : '') + pair[2] + '.' + pair[3], 'section')
      else if (unit) mark((unit[1] === 'variable' ? 'var' : unit[1]) + '.' + unit[2], 'section')
      else if (depth === 0 && /^locals\s*\{/.test(s)) locals = true
      if (locals && depth === 1) {
        const assignment = s.match(/^([\w-]+)\s*=/)
        if (assignment) mark('local.' + assignment[1], 'section', false)
      }
      if (stack.at(-1)?.name.startsWith('module.') && /^source\s*=/.test(s)) {
        const value = original.match(/^source\s*=\s*"(\.{1,2}(?:\/[\w./-]*)?)"/)
        if (value) addImport(value[1] + '/main.tf', true)
      }
      for (const m of raw.matchAll(/(?<![\w.-])(?:data\.)?[a-zA-Z_][\w-]*\.[a-zA-Z_][\w-]*/g))
        ref(m[0], line)
    } else if (lang === 'Ruby') {
      const req =
        /^require(?:_relative)?\b/.test(s) &&
        original.match(/^require(_relative)?\s*(?:\(\s*)?['"]([\w./-]+)['"]/)
      if (req) addImport(req[2].endsWith('.rb') ? req[2] : req[2] + '.rb', !!req[1])
      const decl = s.match(/^(class|module)\s+([A-Z]\w*(?:::[A-Z]\w*)*)/)
      const fn = s.match(/^(?:(?:private|protected|public)\s+)?def\s+(?:self\.)?([a-zA-Z_]\w*[!?=]?)/)
      const endless = !!fn && /^def\s+[\w.?!]+(?:\([^)]*\))?\s+=\s/.test(s)
      if (decl) mark(decl[2], decl[1] === 'class' ? 'class' : 'section')
      if (fn) mark(fn[1], 'method', !endless)
      if (
        !endless &&
        (fn ||
          /^(?:class|module|if|unless|case|begin|for|while|until)\b/.test(s) ||
          /\bdo(?:\s*\|[^|]*\|)?$/.test(s) ||
          /=\s*(?:if|unless|case|begin)\b/.test(s))
      )
        depth++
      if (/^(?:end\b)|;\s*end\b/.test(s)) depth = Math.max(0, depth - 1)
      if (!fn)
        for (const call of raw.matchAll(/(?<![\w.:])([A-Za-z_]\w*[!?]?)\s*\(/g)) ref(call[1], line)
    } else if (lang === 'Dart') {
      const imp =
        /^(?:import|export|part)\b/.test(s) &&
        original.match(/^(?:import|export|part)\s+['"]([\w./:-]+\.dart)['"]\s*(?:show\s+[\w, ]+)?;/)
      if (imp) addImport(imp[1], !imp[1].startsWith('package:'))
      const type = s.match(
        /^(?:(?:abstract|final|base|interface|sealed)\s+)*(?:class|mixin|enum|extension)\s+(\w+)/,
      )
      const fn =
        !/^(return|throw|new|const|final|else|await|case)\b/.test(s) &&
        s.match(
          /^(?:(?:static|external)\s+)?[\w$<>?,.]+(?:\s+\w+>)?\s+([\w$]+)(?:<[\w, ]+>)?\s*\([^;]*\)\s*(?:async\*?|sync\*?)?\s*(=>|\{)/,
        )
      if (type) mark(type[1], 'class', s.includes('{'))
      else if (fn) mark(fn[1], depth ? 'method' : 'function', fn[2] === '{')
      for (const call of raw.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\(/g))
        if (!fn || call[1] !== fn[1]) ref(call[1], line)
    } else if (lang === 'PHP') {
      if (!depth) {
        const namespace = s.match(/^namespace\s+([\w\\]+)\s*;/)
        if (namespace) catalog.namespace = namespace[1]
        const use = s.match(/^use\s+([\w\\]+)(?:\s+as\s+\w+)?\s*;/)
        if (use) addImport(use[1])
        const cls = s.match(/^(?:(?:final|abstract|readonly)\s+)*(?:class|interface|trait|enum)\s+(\w+)/)
        if (cls) mark(cls[1], 'class', s.includes('{') || code[i + 1]?.trim() === '{')
      }
    } else {
      const include = /^#\s*include\b/.test(s) && original.match(/^#\s*include\s*"([\w./-]+)"/)
      if (include) addImport(include[1])
      const ns = s.match(/^(?:inline\s+)?namespace\s+(\w+(?:::\w+)*)\s*\{/)
      if (ns) mark(ns[1], 'section')
      const specialization = s.match(/^template\s+(?:\w+\s+)*?([\w:]+)(?:<[^>()]*>)?\s*\(/)
      if (specialization) mark(specialization[1], 'section', false)
    }
    if (lang !== 'Ruby')
      for (const c of raw) depth = Math.max(0, depth + (c === '{' ? 1 : c === '}' ? -1 : 0))
    while (stack.length && stack[stack.length - 1].depth >= depth) {
      const m = stack.at(-1)!
      if (m.start === line && lang === 'PHP' && !s.includes('{')) break
      stack.pop()!.end = line
    }
    if (!depth) locals = false
  }
  for (const m of marks) define(m.name, m.type, m.start, m.end)
  facts.defs.sort((a, b) => a.start - b.start || b.end - a.end)
}

function candidates(
  f: SourceFile,
  entry: Use & { relative?: boolean },
  packages: Map<string, string[]>,
) {
  const { name, relative } = entry,
    dir = dirname(f.path)
  if (relative) return [normalize(dir + '/' + name)]
  if (f.file.lang === 'Dart') {
    const pkg = name.match(/^package:(\w+)\/([\w./-]+)$/)
    if (!pkg || pkg[2].includes('..')) return []
    const root = single(packages.get(pkg[1]) || [])
    return root !== undefined ? [normalize(root + '/lib/' + pkg[2])] : []
  }
  const paths = new Set<string>()
  if (f.file.lang !== 'Ruby') paths.add(normalize(dir + '/' + name))
  const folder = f.file.lang === 'Ruby' ? 'lib' : 'include'
  for (let base = dir; ; base = dirname(base)) {
    paths.add(normalize(base + '/' + folder + '/' + name))
    if (!base) break
  }
  return [...paths]
}

export function catalogLinks(files: Sources, link: Linker) {
  const packages = new Map<string, string[]>(),
    symbols = new Map<string, Item[]>()
  for (const f of files.values()) {
    if (basename(f.path) === 'pubspec.yaml') {
      const name = f.text.match(/^name:\s*['"]?(\w+)['"]?\s*(?:#.*)?$/m)?.[1]
      if (name) packages.set(name, [...(packages.get(name) || []), dirname(f.path)])
    }
    const catalog = f.facts.catalog
    if (!catalog) continue
    for (const s of f.symbols) {
      const key =
        f.file.lang === 'Terraform'
          ? dirname(f.path) + '#' + s.name
          : catalog.namespace && s.symbolType === 'class'
            ? catalog.namespace + '\\' + s.name
            : undefined
      if (key) symbols.set(key, [...(symbols.get(key) || []), s])
    }
  }
  for (const f of files.values()) {
    const catalog = f.facts.catalog
    if (!catalog) continue
    const imports: { target: SourceFile; site: Use }[] = []
    for (const site of catalog.imports) {
      const cls = f.file.lang === 'PHP' ? single(symbols.get(site.name) || []) : undefined
      const target =
        f.file.lang === 'PHP'
          ? cls?.file
            ? files.get(cls.file)
            : undefined
          : single(candidates(f, site, packages).flatMap((name) => files.get(name) || []))
      if (!target) continue
      link(f.file, target.file, 'imports', 'imports', f.path, site.line)
      imports.push({ target, site })
    }
    const types = new Map<string, { item: Item; site?: Use }[]>()
    if (f.file.lang === 'Dart' || f.file.lang === 'Ruby') {
      for (const { target, site } of [
        { target: f, site: undefined },
        ...(f.file.lang === 'Dart' ? imports : []),
      ]) {
        for (const item of target.symbols) {
          if (site && (!['class', 'function'].includes(item.symbolType!) || item.name.startsWith('_')))
            continue
          if (!site && item.symbolType === 'section') continue
          const list = types.get(item.name) || []
          list.push({ item, site })
          types.set(item.name, list)
        }
      }
    }
    for (const ref of catalog.refs) {
      const owner = f.owner(ref.line)
      if (f.file.lang === 'Terraform') {
        const target = single(symbols.get(dirname(f.path) + '#' + ref.name) || [])
        if (target) link(owner, target, 'uses', 'Terraform reference', f.path, ref.line)
        continue
      }
      const match = single(types.get(ref.name) || [])
      if (!match) continue
      if (!match.site && match.item.symbolType === 'method') {
        const scope = (at: number) =>
          f.symbols
            .filter((s) => s.symbolType === 'class' && s.span!.start <= at && s.span!.end >= at)
            .at(-1)
        if (scope(ref.line) !== scope(match.item.span!.start)) continue
      }
      link(
        owner,
        match.item,
        'calls',
        'calls',
        f.path,
        ref.line,
        undefined,
        match.site ? [f.proof(match.site.line, 'Type import')] : undefined,
      )
    }
  }
}
