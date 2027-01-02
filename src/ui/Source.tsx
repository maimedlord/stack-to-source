import { EvidenceLink } from '../github/Links'
import type { SourcePage } from '../engine/types'
import { type ReactNode, Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, ChevronUp, Copy, Crosshair, Search, X } from 'lucide-react'
import { highlightTree, classHighlighter } from '@lezer/highlight'
import { parser as json } from '@lezer/json'
import { parser as css } from '@lezer/css'
import { parser as html } from '@lezer/html'
import { type Model, type Item, fileID } from '../model'
import { parserFor } from '../analysis/parse'
import { NodeIcon } from './icons'

type Segment = { from: number; to: number; cls: string }
type Tokens = { lines: string[]; starts: number[]; parts: Segment[][] }
const cache = new WeakMap<Item, Tokens>()
function tokens(file: Item, text: string): Tokens {
  let previous = cache.get(file)
  if (previous) return previous
  const lang = file.lang!
  const lines = text.split('\n')
  const starts: number[] = [],
    parts: Segment[][] = []
  let offset = 0
  for (const l of lines) {
    starts.push(offset)
    offset += l.length + 1
    parts.push([])
  }
  const parser =
    parserFor(lang) ||
    (lang === 'JSON' ? json : lang === 'CSS' ? css : lang === 'HTML' ? html : undefined)
  if (parser && text.length <= 250000) {
    let n = 0
    highlightTree(parser.parse(text), classHighlighter, (from, to, cls) => {
      while (n + 1 < starts.length && starts[n + 1] <= from) n++
      for (let i = n; i < lines.length && starts[i] < to; i++) {
        parts[i].push({
          from: Math.max(0, from - starts[i]),
          to: Math.min(lines[i].length, to - starts[i]),
          cls,
        })
      }
    })
  } else {
    lines.forEach((line, i) => {
      if (line.length > 1500) return
      for (const m of line.matchAll(
        /(?:#|--|\/\/).*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:select|create|table|primary|key|integer|not|null|text|default|check|from|where|insert|into|values|return|func|fn|struct|var|const|def|class|if|else|import|public|private|upstream|http|server|location|listen|proxy_pass|port|true|false)\b|\b\d+(?:\.\d+)?\b|\[[\w.-]+\]/gi,
      )) {
        parts[i].push({
          from: m.index,
          to: m.index + m[0].length,
          cls: /^(?:#|--|\/\/)/.test(m[0])
            ? 'tok-comment'
            : /^["']/.test(m[0])
              ? 'tok-string'
              : /^\d/.test(m[0])
                ? 'tok-number'
                : 'tok-keyword',
        })
      }
    })
  }
  previous = { lines, starts, parts }
  cache.set(file, previous)
  return previous
}
export function CodeLine({ file, text, n }: { file: Item; text: string; n: number }) {
  const t = tokens(file, text),
    line = t.lines[n - 1] || ''
  let pos = 0
  return (
    <>
      {t.parts[n - 1]?.map(({ from, to, cls }, i) => {
        const pre = line.slice(pos, from)
        pos = to
        return (
          <Fragment key={i}>
            {pre}
            <span className={cls}>{line.slice(from, to)}</span>
          </Fragment>
        )
      })}
      {line.slice(pos) || (!line ? ' ' : '')}
    </>
  )
}
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState('')
  return (
    <button
      title={copied || label}
      className="icon-btn"
      aria-label={copied || label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied('Copied')
        } catch {
          setCopied('Select text to copy')
        }
        window.setTimeout(() => setCopied(''), 1800)
      }}
    >
      {copied === 'Copied' ? <Check size={16} /> : <Copy size={15} />}
      {copied && <small className="copied">{copied}</small>}
    </button>
  )
}
export type SourceTarget = { id: string; line?: number }
export function SourceViewer({
  model,
  target,
  page,
  controls,
  onClose,
  locate,
}: {
  model: Model
  target: SourceTarget
  page?: SourcePage
  controls?: ReactNode
  onClose: () => void
  locate: (id: string, n: number) => void
}) {
  const item = model.items.get(target.id)!
  const sourceFile = model.items.get(fileID(item.file!))!
  // Page-local token identities allow old highlighted text to be collected.
  const file = useMemo(() => (page ? { ...sourceFile } : sourceFile), [sourceFile, page])
  const text = page?.text ?? model.files.get(file.file!)!
  const offset = Math.max(0, (page?.first ?? 1) - 1)
  const lines = useMemo(() => text.split('\n'), [text])
  const [query, setQuery] = useState('')
  const [idx, setIdx] = useState(0)
  const [top, setTop] = useState(0)
  const [height, setHeight] = useState(800)
  const scroll = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const results = useMemo(
    () =>
      query
        ? lines.flatMap((l, i) => (l.toLowerCase().includes(query.toLowerCase()) ? [i + 1] : []))
        : [],
    [lines, query],
  )
  const selected = results[idx] ?? Math.max(1, (target.line ?? item.span?.start ?? 1) - offset)
  const [line, setLine] = useState(selected)
  useEffect(() => {
    const el = scroll.current!
    const observer = new ResizeObserver(() => setHeight(el.clientHeight))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    setLine(selected)
    const el = scroll.current!
    // The dialog must be visible before we can measure its scroll viewport.
    function reveal() {
      el.scrollTop = Math.max(0, (selected - 1) * 23 - el.clientHeight * 0.28)
      setTop(el.scrollTop)
    }
    if (el.clientHeight) reveal()
    else {
      const handle = requestAnimationFrame(reveal)
      return () => cancelAnimationFrame(handle)
    }
  }, [selected, target])
  const from = Math.max(0, Math.floor(top / 23) - 25)
  const to = Math.min(lines.length, from + Math.ceil(height / 23) + 52)
  const next = (offset: number) =>
    setIdx((i) => (results.length ? (i + results.length + offset) % results.length : 0))
  return (
    <div
      className="reader"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          field.current?.select()
        }
      }}
    >
      <header>
        <NodeIcon item={file} size={20} />
        <div className="reader-title">
          <strong>{file.name}</strong>
          <span>{file.file}</span>
        </div>
        <button
          className="btn"
          onClick={() => {
            onClose()
            locate(
              item.kind === 'file' && item.span && line >= item.span.start && line <= item.span.end
                ? item.id
                : file.id,
              line + offset,
            )
          }}
        >
          <Crosshair size={15} />
          Show on map
        </button>
        <CopyButton text={text} label={controls ? 'Copy page' : 'Copy source'} />
        <button
          className="icon-btn"
          aria-label="Close source"
          title="Close source (Esc)"
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </header>
      {controls}
      <div className="reader-tools">
        <Search size={14} />
        <input
          ref={field}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setIdx(0)
          }}
          placeholder={controls ? 'Find on page' : 'Find in file'}
          aria-label={controls ? 'Find on page' : 'Find in file'}
          onKeyDown={(e) => {
            if (e.key === 'Enter') next(e.shiftKey ? -1 : 1)
          }}
        />
        {query && (
          <>
            <small>
              {results.length ? idx + 1 : 0}/{results.length}
            </small>
            <button
              className="icon-btn"
              aria-label="Previous occurrence"
              disabled={!results.length}
              onClick={() => next(-1)}
            >
              <ChevronUp size={15} />
            </button>
            <button
              className="icon-btn"
              aria-label="Next occurrence"
              disabled={!results.length}
              onClick={() => next(1)}
            >
              <ChevronDown size={15} />
            </button>
          </>
        )}
        <span className="grow" />
        <small>
          {file.lang} · {page?.lines ?? lines.length}{' '}
          {controls && !page?.lines ? 'lines on page' : 'lines'}
        </small>
      </div>
      <div
        className="reader-body"
        ref={scroll}
        tabIndex={0}
        onScroll={(e) => setTop(e.currentTarget.scrollTop)}
      >
        <div
          style={{
            height: lines.length * 23 + 42,
            paddingTop: from * 23 + 12,
            minWidth: '100%',
            width: 'max-content',
          }}
        >
          {lines.slice(from, to).map((l, i) => {
            const n = from + i + 1
            const on =
              n === line ||
              (!query &&
                !target.line &&
                item.span &&
                line === selected &&
                n > line &&
                n <= item.span.end)
            return (
              <div
                key={n}
                className={
                  'reader-line' +
                  (on ? ' hot' : query && l.toLowerCase().includes(query.toLowerCase()) ? ' found' : '')
                }
                onClick={() => setLine(n)}
              >
                <span className="line-num">{page?.first === 0 ? '' : n + offset}</span>
                <code>
                  <CodeLine file={file} text={text} n={n} />
                </code>
              </div>
            )
          })}
        </div>
      </div>
      <footer>
        {page?.first === 0 ? 'Page line' : 'Line'} {line + offset}
        <EvidenceLink path={file.file} line={page?.first === 0 ? undefined : line + offset} />
        <span className="grow" />
        Read only
      </footer>
    </div>
  )
}
