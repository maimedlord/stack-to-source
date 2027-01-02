import {
  EvidenceSummary,
  JourneyFilters,
  origins,
  destinations,
  statusLabel,
  deploymentLabel,
} from './JourneyEvidence'
import { journeyStatus } from '../model'
import { CopyButton } from './Source'
import { ZoomSpeedPicker } from './ZoomSpeed'
import { type Playback, GuideControls, PlayButton } from './Playback'
import type { StepLink } from '../map/guided'
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { EvidenceLink } from '../github/Links'
import { useExcerpt } from '../engine/context'
import {
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  CircleAlert,
  Sparkles,
  CodeXml,
  Database,
  Globe,
  MousePointerClick,
  Network,
  Route,
  Server,
  Table2,
  Workflow,
  Search,
  ArrowUpRight,
  Split,
  Settings2,
} from 'lucide-react'
import {
  basename,
  contains,
  fileID,
  type Model,
  type Journey,
  type Hop,
  type Link,
  type Pathway,
  type Proof,
} from '../model'

export type JourneyView = { kind: 'journey'; journey: Journey; branch: number; index: number }
export type Jump = (journey: Journey, index?: number, branch?: number) => void
type ViewProps = {
  playback: Playback
  view: JourneyView
  jump: Jump
  read: (id: string, n: number) => void
}
const kinds = {
  event: ['Browser event', MousePointerClick, 'Event'],
  request: ['HTTP request', Globe, 'HTTP'],
  proxy: ['Reverse proxy', Network, 'HTTP'],
  service: ['Service startup', Settings2, 'Proxy'],
  mount: ['Router mount', Route, 'Mount'],
  handler: ['Route handler', Server, 'Route'],
  call: ['Function call', Workflow, 'Call'],
  sql: ['Database operation', Database, 'SQL'],
  table: ['Database schema', Table2, 'SQL'],
  store: ['Data store', Database, 'Data'],
  response: ['Response', CodeXml, 'Return'],
} as const

// A SQL or ORM operation lives in application code but represents the database hop.
function hopStyle(hop: Hop, model: Model) {
  const role =
    hop.kind === 'sql' || hop.kind === 'table'
      ? 'postgres'
      : hop.kind === 'proxy'
        ? 'gateway'
        : (model.items.get(hop.node)?.role ?? 'normal')
  return {
    '--hop': 'var(--hop-' + role + ')',
    '--hop-text': 'var(--on-role-' + role + ')',
  } as CSSProperties
}

export function hopLabel(a: Pick<Hop, 'kind'>, b: Pick<Hop, 'kind'>) {
  return a.kind === 'service'
    ? 'Start'
    : a.kind === 'proxy'
      ? 'Proxy'
      : (b.kind === 'handler' || b.kind === 'service') && a.kind === 'request'
        ? 'HTTP'
        : kinds[b.kind][2]
}

// A path may include a browser-to-proxy hop that is only present in the
// inferred journey, or an arbitrary pair of stops with no source connection.
export function pathConnection(model: Model, links: Link[], from: string, to: string): StepLink {
  const direct = links.find((l) => l.from === from && l.to === to)
  if (direct) return direct
  for (const journey of model.journeys) {
    for (const { hops } of journey.branches) {
      const index = hops.findIndex((hop, i) => hop.node === from && hops[i + 1]?.node === to)
      if (index >= 0) return { from, to, label: hopLabel(hops[index], hops[index + 1]) }
    }
  }
  const joins = (a: string, b: string) =>
    links.find(
      (l) =>
        contains(model, l.from, a) &&
        contains(model, l.to, b) &&
        !contains(model, l.from, b) &&
        !contains(model, l.to, a),
    )
  return joins(from, to) ?? joins(to, from) ?? { from, to, label: 'Path order', orderOnly: true }
}

// Derive the route overlay from this particular chain. A raw client-to-handler
// link would visually bypass the gateway, and sibling SQL calls are unrelated.
export function journeyMap(view: JourneyView) {
  const { journey, branch } = view
  const hops = journey.branches[branch].hops
  const path: Pathway = {
    id: journey.id,
    name: journey.name,
    steps: [...new Set(hops.flatMap((h) => [h.node, ...h.proof.map((r) => fileID(r.file))]))],
  }
  const links: Link[] = []
  for (let i = 1; i < hops.length; i++) {
    const a = hops[i - 1],
      b = hops[i]
    if (a.node === b.node) continue
    const label = hopLabel(a, b)
    links.push({
      from: a.node,
      to: b.node,
      kind:
        b.kind === 'table'
          ? 'uses'
          : b.kind === 'proxy'
            ? 'proxy'
            : b.kind === 'call'
              ? 'calls'
              : 'configured',
      label,
      evidence: b.proof[0],
      journeyStep: i,
    })
  }
  return { path, links }
}

export function useJourneyFilters(model: Model, focus = false) {
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(6)
  const [origin, setOrigin] = useState(
    !focus && model.journeys.some((j) => j.origin === 'browser') ? 'browser' : '',
  )
  const [application, setApplication] = useState('*')
  const [status, setStatus] = useState('')
  return {
    query,
    setQuery,
    limit,
    setLimit,
    origin,
    setOrigin,
    application,
    setApplication,
    status,
    setStatus,
  }
}
export function JourneyList({
  model,
  jump,
  focus,
  filters,
}: {
  model: Model
  jump: Jump
  focus?: string
  filters?: ReturnType<typeof useJourneyFilters>
}) {
  const local = useJourneyFilters(model, !!focus)
  const {
    query,
    setQuery,
    limit,
    setLimit,
    origin,
    setOrigin,
    application,
    setApplication,
    status,
    setStatus,
  } = filters || local
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    return model.journeys.flatMap((j) => {
      if (
        !focus &&
        ((origin && j.origin !== origin) || (application !== '*' && j.application !== application))
      )
        return []
      const branch = j.branches.findIndex(
        (b) =>
          (!term ||
            j.name.toLowerCase().includes(term) ||
            j.site.file.toLowerCase().includes(term) ||
            j.application.toLowerCase().includes(term) ||
            b.name.toLowerCase().includes(term) ||
            b.hops.some(
              (h) =>
                h.title.toLowerCase().includes(term) ||
                h.proof.some((p) => p.file.toLowerCase().includes(term)),
            )) &&
          (!focus ||
            b.hops.some(
              (h) => contains(model, focus, h.node) || h.proof.some((r) => fileID(r.file) === focus),
            )),
      )
      return branch < 0 ? [] : [{ j, branch }]
    })
  }, [model, focus, query, origin, application])
  const items = filtered.filter(({ j }) => focus || !status || journeyStatus(j) === status)
  const showFilters =
    !focus &&
    (model.journeys.some((j) => journeyStatus(j) === 'conditional') ||
      model.journeys.length > 6 ||
      new Set(model.journeys.map((j) => j.origin)).size > 1 ||
      new Set(model.journeys.map((j) => j.application)).size > 1)
  if (focus && !items.length) return null
  if (!model.journeys.length) return null
  const duplicates = new Set<string>()
  const names = new Set<string>()
  for (const { j } of items) {
    if (names.has(j.name)) duplicates.add(j.name)
    names.add(j.name)
  }
  return (
    <section className="side-section journey-list" aria-label="Request journeys">
      <h3>
        Request journeys <span>{items.length}</span>
      </h3>
      {showFilters && (
        <JourneyFilters
          all={model.journeys}
          visible={filtered.map((x) => x.j)}
          origin={origin}
          status={status}
          application={application}
          onOrigin={(s) => {
            setOrigin(s)
            setLimit(6)
            setStatus('')
          }}
          onApplication={(s) => {
            setApplication(s)
            setLimit(6)
            setStatus('')
          }}
          onStatus={(s) => {
            setStatus(s)
            setLimit(6)
          }}
        />
      )}
      {!focus && model.journeys.length > 6 && (
        <label className="journey-search">
          <Search size={13} />
          <input
            aria-label="Filter journeys"
            placeholder="Route, function, table…"
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value)
              setLimit(6)
            }}
          />
        </label>
      )}
      {items.slice(0, limit).map(({ j, branch }) => {
        const path = j.branches[branch]
        const origin = j.site
        const code = origin.file + ':' + origin.line
        const extra = duplicates.has(j.name)
        return (
          <button
            className="path-link journey-link"
            key={j.id}
            aria-label={j.name + (extra ? ' in ' + code : '')}
            title={
              j.name +
              ' · ' +
              origin.file +
              ':' +
              origin.line +
              ' · ' +
              path.name +
              ' · ' +
              origins[j.origin] +
              ' · ' +
              destinations[journeyStatus(j)]
            }
            onClick={() => jump(j, -1, branch)}
          >
            <b className={'method ' + j.method}>{j.method}</b>
            <span>
              {j.url}
              {(extra || showFilters) && (
                <small>
                  {[j.application, origins[j.origin], basename(code)].filter(Boolean).join(' · ')}
                </small>
              )}
            </span>
            {journeyStatus(j) === 'partial' ? (
              <CircleAlert className="gap-mark" size={13} aria-label="Partial" />
            ) : journeyStatus(j) === 'conditional' ? (
              <Split size={14} aria-label="Conditional method" />
            ) : (
              <ChevronRight size={14} />
            )}
          </button>
        )
      })}
      {items.length > limit && (
        <button className="text-btn more-journeys" onClick={() => setLimit(limit + 12)}>
          Show {Math.min(12, items.length - limit)} more
        </button>
      )}
      {items.length === 0 && <p className="side-empty">No matching requests.</p>}
    </section>
  )
}
function Excerpt({ model, p }: { model: Model; p: Proof }) {
  const content = useExcerpt(model, p.file, p.line)
  return content.replace(/([a-z][\w+.-]*:\/\/)[^/\s'"]+@/gi, '$1…@')
}
export function ProofCards({
  refs,
  model,
  read,
}: {
  refs: Proof[]
  model: Model
  read: ViewProps['read']
}) {
  return refs.map((p, i) => (
    <Fragment key={i}>
      <button
        className="evidence-line"
        title={'Open ' + p.file + ' at line ' + p.line}
        aria-label={'Read ' + p.label + ' in ' + p.file + ' at line ' + p.line}
        onClick={() => read(fileID(p.file), p.line)}
      >
        <span>
          {p.label}
          <ArrowUpRight size={13} />
        </span>
        <small>
          {p.file}:{p.line}
        </small>
        <code>
          <Excerpt model={model} p={p} />
        </code>
      </button>
      <EvidenceLink path={p.file} line={p.line} />
    </Fragment>
  ))
}
type EvidenceProps = { model: Model; read: ViewProps['read'] }

function EvidenceFile({ refs, model, read }: EvidenceProps & { refs: Proof[] }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="proof-file" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={13} />
        <span>{refs[0].file}</span>
        <small>{refs.length}</small>
      </summary>
      {open && <ProofCards refs={refs} model={model} read={read} />}
    </details>
  )
}
function Evidence({ hop, model, read }: EvidenceProps & { hop: Hop }) {
  // Keep the result and its immediate inputs visible. A calculation may
  // have hundreds of references, so only render more code on demand.
  const grouped = hop.kind === 'response' && hop.proof.length > 10
  const visible = grouped ? hop.proof.slice(0, 4) : hop.proof
  const files = new Map<string, Proof[]>()
  for (const p of hop.proof.slice(visible.length)) {
    if (!files.has(p.file)) files.set(p.file, [])
    files.get(p.file)!.push(p)
  }
  return (
    <div className="hop-proof">
      <p>{hop.detail}</p>
      <ProofCards refs={visible} model={model} read={read} />
      {grouped && (
        <>
          <div className="section-label">More evidence by file</div>
          {[...files].map(([file, refs]) => (
            <EvidenceFile
              key={file}
              refs={refs.sort((a, b) => a.line - b.line)}
              model={model}
              read={read}
            />
          ))}
        </>
      )}
    </div>
  )
}
function methodOptions(j: Journey) {
  const choices = new Map<string, number>()
  j.branches.forEach((b, i) => {
    if (b.when && !choices.has(b.when.method)) choices.set(b.when.method, i)
  })
  return [...choices].map(([method, index]) => {
    const { condition, missingHandler } = j.branches[index].when!
    const paths = j.branches.filter((b) => b.when?.method === method)
    const count = paths.filter((b) => b.status === 'database').length
    const outcome = missingHandler
      ? 'No handler'
      : paths.some((b) => b.status === 'partial')
        ? 'Partial'
        : count
          ? count + ' table ' + (count === 1 ? 'path' : 'paths')
          : 'Response'
    return { method, condition, index, outcome }
  })
}
export function journeyText({ journey, branch }: JourneyView) {
  const selected = journey.branches[branch]
  const { name, hops, gaps, review, when } = selected
  const reference = (p: Proof) => '   - ' + p.label + ' · ' + p.file + ':' + p.line
  return [
    journey.name + ' → ' + name,
    'Inferred from source and configuration in Stack to Source.',
    [
      origins[journey.origin],
      journey.application,
      statusLabel(journey.branches[branch]),
      deploymentLabel(journey, selected),
    ]
      .filter(Boolean)
      .join(' · '),
    ...(when
      ? [
          'Selected when ' + when.condition + '.',
          ...methodOptions(journey).map((m) => m.method + ' when ' + m.condition + ' · ' + m.outcome),
        ]
      : []),
    ...(when?.notes ?? journey.deploymentNotes),
    '',
    ...hops.flatMap((hop, i) => [
      i + 1 + '. ' + kinds[hop.kind][0] + ' · ' + hop.title,
      ...hop.proof.map(reference),
    ]),
    ...(gaps.length ? ['', 'Gaps', ...gaps.map((g) => '- ' + g)] : []),
    ...(review?.length ? ['', 'Source lines to review', ...review.map(reference)] : []),
  ].join('\n')
}
export function JourneyPanel({
  playback,
  model,
  view,
  jump,
  read,
  attach,
  investigate,
}: ViewProps & { model: Model; attach: () => void; investigate?: () => void }) {
  const { journey: j, index, branch } = view
  const current = j.branches[branch]
  const { hops, gaps } = current
  const list = useRef<HTMLDivElement>(null)
  const active = hops[index]
  const next = (ix: number) => jump(j, ix, branch)
  const amount = hops.reduce((v, h) => v + h.proof.length, 0)
  const branchName = (b: typeof current) => {
    if (!j.branches.some((other) => other !== b && other.name === b.name)) return b.name
    const line = b.hops.find((h) => h.kind === 'sql')?.proof[0]
    return line ? b.name + ' · ' + basename(line.file) + ':' + line.line : b.name
  }
  const summary =
    current.status === 'response'
      ? 'Response found'
      : hops.some((h) => h.kind === 'table')
        ? 'Schema found'
        : hops.some((h) => h.kind === 'sql')
          ? 'SQL found'
          : hops.some((h) => h.kind === 'handler')
            ? 'Handler found'
            : hops.some((h) => h.kind === 'service')
              ? 'Service found'
              : hops.some((h) => h.kind === 'proxy')
                ? 'Proxy found'
                : 'Request only'
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const node = el.querySelector<HTMLElement>('.hop.current')
    el.scrollTop = node ? node.offsetTop - 8 : 0
  }, [j, branch, index])
  return (
    <div className="journey-panel">
      <div className="journey-head">
        <div className="journey-title">
          <Route size={15} />
          Request journey <small>Static</small>
          <CopyButton text={journeyText(view)} label="Copy journey references" />
        </div>
        <h2 title={j.name}>
          <b className={'method ' + (current.when?.method ?? j.method)}>
            {current.when?.method ?? j.method}
          </b>
          <span>{j.url}</span>
        </h2>
        {j.branches.length > 1 ? (
          <label className="branch-choice">
            <Split size={15} />
            <select
              aria-label="Journey destination"
              value={branch}
              onChange={(e) => {
                const i = Number(e.target.value)
                const hops2 = j.branches[i].hops
                const target = active
                  ? hops2[index]?.kind === active.kind
                    ? index
                    : hops2.findIndex((h) => h.kind === active.kind)
                  : -1
                jump(j, target < 0 && active ? hops2.length - 1 : target, i)
              }}
            >
              {j.branches.map((b, i) => (
                <option key={i} value={i}>
                  {branchName(b)} ({i + 1} of {j.branches.length})
                  {b.status === 'partial' ? ' · Partial' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <div className="one-branch">
            {current.status === 'response' ? <CodeXml size={14} /> : <Database size={14} />}
            {current.name}
          </div>
        )}
        <GuideControls playback={playback} kind="journey" index={index} count={hops.length} go={next} />
      </div>
      <div className="journey-body" ref={list}>
        {current.when && (
          <div className="method-options" role="group" aria-label="Conditional HTTP method">
            {methodOptions(j).map((m) => (
              <button
                key={m.method}
                aria-pressed={current.when?.method === m.method}
                title={m.method + ' when ' + m.condition + ' · ' + m.outcome}
                onClick={() => jump(j, -1, m.index)}
              >
                <b className={'method ' + m.method}>{m.method}</b>
                <span>{m.condition}</span>
                <small>{m.outcome}</small>
              </button>
            ))}
            <p>
              Objects and arrays are truthy. Values such as <code>false</code>, <code>null</code>,{' '}
              <code>0</code> and <code>""</code> are falsy.
            </p>
          </div>
        )}
        <EvidenceSummary
          key={j.id + ':' + branch}
          journey={j}
          branch={current}
          jump={next}
          attach={attach}
        />
        {investigate && current.status === 'partial' && (
          <button className="btn ai-investigate" onClick={investigate}>
            <Sparkles size={14} /> Investigate gaps with AI
          </button>
        )}
        {gaps.length > 0 ? (
          <details className="journey-gaps" key={'gaps:' + j.id + ':' + branch} open={index < 0}>
            <summary>
              <CircleAlert size={14} />
              Partial journey · {gaps.length} {gaps.length === 1 ? 'gap' : 'gaps'}
              <ChevronRight size={13} />
            </summary>
            {gaps.map((note) => (
              <p key={note}>{note}</p>
            ))}
            {current.review?.length ? (
              <div className="hop-proof review-lines">
                <ProofCards model={model} read={read} refs={current.review} />
              </div>
            ) : null}
            {!current.when?.missingHandler && (
              <button className="text-btn" onClick={attach}>
                <Settings2 size={13} />
                {model.index ? 'Browse indexed configuration' : 'Attach configuration'}
              </button>
            )}
          </details>
        ) : null}
        <div className="journey-summary">
          <span>{summary}</span>
          <span>
            {amount} source {amount === 1 ? 'reference' : 'references'}
          </span>
        </div>
        <div className="path-steps journey-steps">
          {hops.map((h, i) => {
            const [kind, Icon] = kinds[h.kind],
              ref = h.proof[0]
            return (
              <div
                key={i}
                style={hopStyle(h, model)}
                className={'hop ' + h.kind + (i === index ? ' current' : '')}
              >
                <button
                  className={'hop-button' + (index === i ? ' active' : '')}
                  aria-current={index === i ? 'step' : undefined}
                  title={h.detail}
                  onClick={() => next(i)}
                >
                  <i>
                    <Icon size={15} />
                  </i>
                  <span>
                    <small>
                      {i + 1} · {kind}
                    </small>
                    <strong>{h.title}</strong>
                  </span>
                  <code title={ref.file + ':' + ref.line}>
                    {basename(ref.file)}:{ref.line}
                  </code>
                </button>
                {i === index && <Evidence model={model} read={read} hop={h} />}
              </div>
            )
          })}
        </div>
        <p className="journey-footnote">Inferred from source files. No live traffic is recorded.</p>
      </div>
    </div>
  )
}
export function CompactJourney({
  playback,
  view,
  jump,
  read,
  expand,
  showPath,
  model,
}: Omit<ViewProps, 'view'> & {
  view: JourneyView | { kind: 'path'; path: Pathway; index: number }
  expand: () => void
  model: Model
  showPath: (path: Pathway, index: number) => void
}) {
  const { index } = view
  const branch = view.kind === 'journey' ? view.journey.branches[view.branch] : undefined
  const step = branch?.hops[index]
  const item = view.kind === 'path' ? model.items.get(view.path.steps[index]) : undefined
  const count = view.kind === 'path' ? view.path.steps.length : branch!.hops.length
  const name = view.kind === 'path' ? view.path.name : view.journey.name
  const r = step?.proof[0] ?? (item?.file ? { file: item.file, line: item.span?.start ?? 1 } : undefined)
  const go = (index: number) =>
    view.kind === 'path' ? showPath(view.path, index) : jump(view.journey, index, view.branch)
  const kind = view.kind === 'path' ? 'Feature path' : 'Request journey'
  return (
    <div
      className="compact-journey panel"
      style={step ? hopStyle(step, model) : undefined}
      aria-label={kind + ' controls'}
    >
      <button
        className="icon-btn"
        title="Previous step"
        aria-label="Previous step"
        disabled={index < 0}
        onClick={() => go(index - 1)}
      >
        <ArrowLeft size={16} />
      </button>
      <button
        className="compact-name"
        title={view.kind === 'path' ? 'Show path' : 'Show journey'}
        onClick={expand}
      >
        <small>
          {index >= 0 ? index + 1 + ' / ' + count + ' · ' + (step ? kinds[step.kind][0] : name) : kind}
        </small>
        <b>{step?.title || item?.name || name}</b>
      </button>
      <PlayButton playback={playback} kind={view.kind} compact />
      <ZoomSpeedPicker compact />
      {r && (
        <button
          className="icon-btn"
          aria-label="Read step source"
          onClick={() => read(fileID(r.file), r.line)}
        >
          <CodeXml size={16} />
        </button>
      )}
      <button
        className="icon-btn"
        aria-label="Next step"
        disabled={index === count - 1}
        onClick={() => go(index + 1)}
      >
        <ArrowRight size={16} />
      </button>
    </div>
  )
}
