import { parser as html } from '@lezer/html'
import type { SyntaxNode } from '@lezer/common'
import { dirname, type Proof } from '../model'
import { normalize, single, type SourceFile, type Sources } from './source'
import type { Facts } from './parse'
import type { EventBinding } from './journeys'
import type { Linker } from './build'

export type Template = {
  handlers: { event: string; name: string; line: number }[]
  includes: { path: string; line: number; kind: string }[]
  attributes: { from: number; to: number; event: string; line: number }[]
}
const blank = (s: string) => s.replace(/[^\r\n]/g, ' ')

// Mask markup and template expressions without shifting a single offset.
// Ignore inert scripts, content outside a script and remote script bodies.
export function scripts(text: string, facts: Facts) {
  if (!/<script\b|\bon\w+\s*=|javascript:|{%\s*(?:extends|include)\b/i.test(text)) return
  const data: Template = { handlers: [], includes: [], attributes: [] }
  facts.template = data
  const source = text.replace(/{#[\s\S]*?#}|<!--[\s\S]*?-->/g, blank)
  const masked = source.replace(/{{[^{}]*}}|{%[^%]*%}/g, blank)
  const read = (n?: SyntaxNode | null) => (n ? masked.slice(n.from, n.to) : '')
  const spans: { from: number; to: number }[] = []
  html.parse(masked).iterate({
    enter(ref) {
      if (ref.name !== 'Element') return
      const element = ref.node
      const open = element.getChild('OpenTag') || element.getChild('SelfClosingTag')
      if (!open) return
      const tag = read(open.getChild('TagName')).toLowerCase()
      if (['noscript', 'template'].includes(tag)) return false
      const attrs = new Map(
        open.getChildren('Attribute').map((a) => [read(a.getChild('AttributeName')).toLowerCase(), a]),
      )
      if (tag === 'script') {
        const body = element.getChild('ScriptText')
        const type = attrs.get('type')
        if (
          !body ||
          attrs.has('src') ||
          (type &&
            !/^type\s*=\s*(['"]?)(?:(?:text|application)\/(?:java|ecma)script|module)?\1$/i.test(
              text.slice(type.from, type.to),
            ))
        )
          return false
        spans.push(body)
        return false
      }
      for (const [key, attr] of attrs) {
        const value = attr.getChild('AttributeValue')
        if (!value) continue
        const code = read(value).slice(1, -1)
        const href = key === 'href' && tag === 'a' ? code.match(/^\s*javascript:\s*/i) : null
        if (!href && !/^on(?:click|submit|change|input|load|mouseover|keydown|focus|blur)$/.test(key))
          continue
        const event = href ? 'click' : key.slice(2)
        const start = value.from + 1 + (href?.[0].length || 0)
        const name = masked.slice(start, value.to - 1).match(/^\s*(?:return\s+)?([\w$]+)\s*\(/)?.[1]
        if (!name) continue
        const line = facts.lineAt(attr.from)
        if (name === 'fetch') {
          const span = { from: start, to: value.to - 1, event, line }
          data.attributes.push(span)
          spans.push(span)
        } else data.handlers.push({ event, line, name })
      }
    },
  })
  for (const m of source.matchAll(/{%\s*(extends|include)\s+["']([\w./-]+\.html?)["']\s*%}/gi))
    data.includes.push({ kind: m[1], path: m[2], line: facts.lineAt(m.index!) })
  if (!spans.length) return
  const parts: string[] = []
  let end = 0
  for (const span of spans) {
    const gap = blank(masked.slice(end, span.from))
    parts.push(end ? gap.replace(/ /, ';') : gap, masked.slice(span.from, span.to))
    end = span.to
  }
  return parts.join('')
}

// A Jinja fragment and a base template share a page only when literal
// include/extends statements connect them. Never search globally by name.
export function templateEvents(files: Sources, events: EventBinding[], link: Linker) {
  const pages = [...files.values()].filter((f) => !!f.facts.template)
  const includes = new Map<string, { file: SourceFile; proof: Proof }[]>()
  for (const f of pages) {
    const dir = f.path.match(/^(.*?\/?templates)\//)?.[1] || dirname(f.path)
    const outgoing: { file: SourceFile; proof: Proof }[] = []
    for (const ref of f.facts.template!.includes) {
      if (ref.path.includes('..') || ref.path.startsWith('/')) continue
      const target = files.get(normalize(dir + '/' + ref.path))
      if (!target) continue
      link(f.file, target.file, 'imports', ref.kind, f.path, ref.line)
      outgoing.push({ file: target, proof: f.proof(ref.line, 'Template ' + ref.kind) })
    }
    includes.set(f.path, outgoing)
  }
  const bound = new Set<string>()
  for (const page of pages) {
    const queue = [{ file: page, refs: [] as Proof[] }],
      visited = new Set<string>()
    for (let i = 0; i < queue.length && queue.length <= 64; i++) {
      const { file, refs } = queue[i]
      if (visited.has(file.path) || refs.length >= 8) continue
      visited.add(file.path)
      for (const child of includes.get(file.path) || [])
        if (!visited.has(child.file.path)) queue.push({ file: child.file, refs: [...refs, child.proof] })
    }
    if (queue.length > 64) continue
    const unique = [...new Map(queue.map((n) => [n.file.path, n])).values()]
    for (const { file, refs } of unique)
      for (const action of file.facts.template?.handlers || []) {
        const key = file.path + ':' + action.line + ':' + action.name
        const fn = single(
          unique.flatMap((n) =>
            n.file.symbols
              .filter((s) => s.name === action.name && s.symbolType === 'function')
              .map((s) => ({ target: s, source: n })),
          ),
        )
        if (!fn || bound.has(key + fn.target.id)) continue
        bound.add(key + fn.target.id)
        events.push({
          owner: file.file,
          target: fn.target,
          event: action.event,
          line: action.line,
          file: file.path,
          refs: [...refs, ...fn.source.refs],
        })
      }
  }
}
