import { useEffect, useState, type ReactNode } from 'react'
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Boxes,
  ChevronRight,
  Database,
  FileCode2,
  Folder,
  Home,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings2,
  Waypoints,
  X,
} from 'lucide-react'
import { useEngine } from './context'
import { describeError } from './client'
import { scopes, type EngineOptions } from './options'
import { size } from './Reader'
import { Resources } from './Resources'
import type { Architecture, EngineTab, Entry, Inventory, JourneyRow, Page } from './types'
import { EvidenceLink } from '../github/Links'
import { phase, stepProgress, PressureNote } from './Scan'

const num = (n: number) => n.toLocaleString()
function PauseIndex() {
  const { status, action } = useEngine()!
  return status.active ? (
    <button className="btn" onClick={() => action('pause', { paused: !status.paused })}>
      {status.paused ? <Play size={14} /> : <Pause size={14} />}
      {status.paused ? 'Resume' : 'Pause'}
    </button>
  ) : (
    <button className="btn" onClick={() => action('refresh')}>
      <RefreshCw size={14} />
      Refresh index
    </button>
  )
}
export function EngineBar() {
  const ctx = useEngine()
  if (!ctx) return null
  const { open, view, page, status, back, navigate } = ctx
  const count = status.count
  const progress = stepProgress(status)
  const current =
    page.journey?.name ||
    view.service?.replace(/^svc:/, '') ||
    (view.file ? page.rows[0]?.name : page.crumbs.at(-1)?.name)
  const detail =
    phase(status) + ' · ' + num(count.discovered) + ' files found · ' + num(count.indexed) + ' analyzed'
  return (
    <nav className="eng-bar" aria-label="Repository index">
      <button
        title={detail}
        className={
          'eng-status ' +
          status.phase +
          (status.active && !status.paused && status.monitor.pressure !== 'critical' ? ' working' : '')
        }
        onClick={() => open('progress')}
      >
        <Database size={14} />
        {phase(status)}{' '}
        <span>
          {progress
            ? progress.percent + '%'
            : num(status.phase === 'inventory' ? count.discovered : count.indexed)}
        </span>
      </button>
      <button onClick={() => navigate({})} title="Repository overview" aria-label="Repository overview">
        <Home size={15} />
      </button>
      {back && (
        <button onClick={back} title="Previous map" aria-label="Previous map">
          <ArrowLeft size={15} />
        </button>
      )}
      {current && (
        <span className="eng-current" title={current}>
          {current}
        </span>
      )}
      {page.offset > 0 && (
        <button
          aria-label="Previous map page"
          onClick={() => navigate({ ...view, offset: Math.max(0, page.offset - page.pageSize) })}
        >
          <ArrowLeft size={14} />
        </button>
      )}
      {page.more && (
        <button
          aria-label="Next map page"
          onClick={() => navigate({ ...view, offset: page.offset + page.pageSize })}
        >
          More <ArrowRight size={14} />
        </button>
      )}
      {page.clipped && (
        <button
          className="eng-limit"
          title="Some symbols or connections are outside this view. Search the index for more."
          onClick={() => open('files')}
        >
          Limited view
        </button>
      )}
      <span className="grow" />
      <button title="Files" aria-label="Files" onClick={() => open('files')}>
        <Folder size={14} />
        <b className="eng-caption">Files</b>
        <span>{num(count.discovered)}</span>
      </button>
      <button title="Services" aria-label="Services" onClick={() => open('services')}>
        <Boxes size={14} />
        <b className="eng-caption">Services</b>
        <span>{num(count.services)}</span>
      </button>
      <button title="Journeys" aria-label="Journeys" onClick={() => open('journeys')}>
        <Waypoints size={15} />
        <b className="eng-caption">Journeys</b>
        <span>{num(count.journeys)}</span>
      </button>
      <button aria-label="Engine settings" title="Engine settings" onClick={() => open('resources')}>
        <Settings2 size={15} />
      </button>
    </nav>
  )
}
function Progress({ cancel }: { cancel: () => void }) {
  const { status, open, action, client } = useEngine()!
  const { count: c, options: o } = status
  const step = stepProgress(status)
  const details: [string, number, EngineTab][] = [
    ['Files found', c.discovered, 'files'],
    ['Analyzed', c.indexed, 'files'],
    ['Services', c.services, 'services'],
    ['Relationships', c.relationships, 'services'],
    ['Browser journeys', c.browser, 'journeys'],
    ['Browser → database', c.verified, 'journeys'],
  ]
  return (
    <div className="eng-progress">
      <div className="eng-actions">
        <strong>{phase(status)}</strong>
        <span>
          {scopes[o.scope]} · {o.persist ? 'Saved index' : 'Private session'}
        </span>
        <span className="grow" />
        <PauseIndex />
        {status.active && (
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
        )}
      </div>
      {status.active && <progress max={step?.total} value={step?.done} aria-label={phase(status)} />}
      <PressureNote status={status} />
      {status.active && (
        <p>Results are provisional. You can explore available files while indexing continues.</p>
      )}
      <div className="eng-metrics">
        {details.map(([label, n, tab]) => (
          <button key={label} onClick={() => open(tab)}>
            <small>{label}</small>
            <b>{num(n)}</b>
          </button>
        ))}
      </div>
      <div className="eng-actions">
        <b>Coverage</b>
        <span className="grow" />
        <span>
          {num(c.symbols)} symbols · {num(c.references)} references
        </span>
      </div>
      <p>
        {num(c.folders)} folders · {num(c.eligible)} in scope · {num(c.readable)} text only (
        {num(c.streamed)} streamed) · {num(c.binary)} binary · {num(c.metadata)} links or special
      </p>
      <p>
        {num(c.excluded)} outside scope · {num(c.protected)} protected · {num(c.oversized)} oversized ·{' '}
        {num(c.limited)} partial analyses · {num(c.errors)} read or analysis errors
      </p>
      <p>
        {num(c.reused)} reused · {num(c.changed)} new or changed · {num(c.removed)} removed ·{' '}
        {num(c.reusedWindows)} analysis groups reused
      </p>
      {!status.discovering && (
        <button className="btn" disabled={status.active} onClick={() => action('discover')}>
          Find journeys now
        </button>
      )}
      {(c.partitioned || c.failedWindows > 0 || c.limitedWindows > 0) && (
        <p className="eng-caution">
          {c.partitioned &&
            'Analysis was split into related file groups. Connections across groups can be missed. '}
          {!!c.failedWindows && num(c.failedWindows) + ' analysis groups failed. '}
          {!!c.limitedWindows &&
            num(c.limitedWindows) + ' groups had analysis notices or reached a limit.'}
        </p>
      )}
      <div className="eng-actions">
        <b>Resources</b>
        <span className="grow" />
        <button className="text-btn" onClick={() => open('resources')}>
          Manage resources
        </button>
      </div>
      <p>
        {num(status.memory)} MiB server process memory · {num(o.memory)} MiB indexing budget ·{' '}
        {status.monitor.workers} of {o.workers} workers allowed · {(status.elapsed / 1000).toFixed(1)} s
      </p>
      <p>
        Memory includes other sessions in this viewer. The budget guides workers and SQLite. Browser
        memory is separate.
      </p>
      {status.assessment?.ai && (
        <p className="ai-capacity">
          Local AI ·{' '}
          {status.assessment.ai.unknown
            ? 'Unknown model size'
            : status.assessment.ai.additional + ' MiB additional reserve'}{' '}
          at assessment. Restart the index to apply new provider settings.
        </p>
      )}
      {status.indexBytes !== undefined && status.assessment && (
        <p>
          Index size {size(status.indexBytes)} · Estimated {size(status.assessment.indexSize * 1048576)}
        </p>
      )}
      {status.monitor.events.length > 0 && (
        <details className="eng-adjustments">
          <summary>Recent resource adjustments</summary>
          {status.monitor.events.map((event, i) => (
            <p key={i}>
              {new Date(event.at).toLocaleTimeString()} · {event.message}
            </p>
          ))}
        </details>
      )}
      <p>
        {client.config.snapshot
          ? 'This revision is pinned. Check for updates in GitHub → Downloads.'
          : o.watch
            ? 'Watching for changes every 30 seconds.'
            : 'Manual refresh.'}{' '}
        {o.persist
          ? 'The saved index contains sensitive project metadata.'
          : 'The temporary index is discarded when this session ends.'}
      </p>
    </div>
  )
}
function useQuery<T>(action: string, args: object): { value?: T; error?: string } {
  const { client, status } = useEngine()!
  const [result, set] = useState<{ value?: T; error?: string; key: string }>()
  const key = JSON.stringify(args)
  const tick = status.active ? Math.floor(status.elapsed / 2000) : -1
  useEffect(() => {
    let live = true
    const timeout = setTimeout(() => {
      client.request<T>(action, JSON.parse(key)).then(
        (value) => {
          if (live) set({ value, key })
        },
        (e) => {
          if (live) set({ error: describeError(e), key })
        },
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [client, key, action, status.epoch, tick])
  return result?.key === key ? result : {}
}
function Pager({ page, change }: { page: Page<unknown>; change: (offset: number) => void }) {
  if (!page.more && !page.offset) return null
  return (
    <div className="eng-actions eng-pages">
      <button
        className="btn"
        disabled={!page.offset}
        onClick={() => change(Math.max(0, page.offset - 48))}
      >
        <ArrowLeft size={14} />
        Previous
      </button>
      <span>
        {num(page.offset + 1)}–{num(page.offset + page.rows.length)}
      </span>
      <button
        className="btn"
        disabled={!page.more}
        onClick={() => change(page.offset + page.rows.length)}
      >
        Next
        <ArrowRight size={14} />
      </button>
    </div>
  )
}
function Results<T>({
  result,
  render,
  empty,
}: {
  result: { value?: T; error?: string }
  render: (value: T) => ReactNode
  empty?: boolean
}) {
  if (result.error)
    return (
      <p role="alert" className="eng-error">
        {result.error}
      </p>
    )
  if (!result.value) return <p role="status">Loading…</p>
  return (
    <>
      {render(result.value)}
      {empty && <p className="eng-empty">No matching entries in the current index.</p>}
    </>
  )
}
function Filters({
  query,
  filter,
  update,
  choices,
  placeholder,
}: {
  query: string
  filter: string
  update: (text: string, choice: string) => void
  choices: Record<string, string>
  placeholder: string
}) {
  return (
    <div className="eng-filters">
      <Search size={15} />
      <input
        placeholder={placeholder}
        aria-label={placeholder}
        type="search"
        value={query}
        onChange={(e) => update(e.target.value, filter)}
      />
      <select aria-label="Filter" value={filter} onChange={(e) => update(query, e.target.value)}>
        {Object.entries(choices).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
    </div>
  )
}
function Files() {
  const { read, include, navigate, status, view } = useEngine()!
  const [folder, setFolder] = useState(view.folder ?? 0)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [offset, setOffset] = useState(0)
  const [menu, setMenu] = useState<Entry>()
  const result = useQuery<Inventory>('catalog', { folder, query, filter, offset })
  function enter(id: number) {
    setFolder(id)
    setOffset(0)
    setQuery('')
    setFilter('all')
    setMenu(undefined)
  }
  return (
    <>
      <Filters
        query={query}
        filter={filter}
        update={(q, f) => {
          setQuery(q)
          setFilter(f)
          setOffset(0)
          setMenu(undefined)
        }}
        placeholder="Search the repository"
        choices={{
          all: 'Paths',
          symbols: 'Symbols',
          references: 'References',
          excluded: 'Outside scope',
          large: 'Large files',
          binary: 'Binary',
          protected: 'Protected',
          issues: 'Needs review',
        }}
      />
      <Results
        result={result}
        empty={!result.value?.rows.length}
        render={(list) => (
          <>
            <div className="eng-trail">
              <button onClick={() => enter(0)}>Root</button>
              {filter === 'all' &&
                !query &&
                list.crumbs.map((crumb) => (
                  <button key={crumb.id} onClick={() => enter(crumb.id)}>
                    <ChevronRight size={13} />
                    {crumb.name}
                  </button>
                ))}
              <span className="grow" />
              {filter === 'all' && !query && (
                <button onClick={() => navigate({ folder, all: true })}>Map all entries</button>
              )}
            </div>
            <p className="eng-tip">
              Right-click a file or folder for analysis options. Select a file to read it.
            </p>
            <div className="eng-list">
              {list.rows.map((f, index) => {
                const dir = f.kind === 'dir',
                  direct = status.overrides.includes(f.path)
                const selectable = f.kind === 'file' && !['binary', 'oversized'].includes(f.state)
                const canInclude =
                  (dir || f.kind === 'file') && f.tag !== 'protected' && (!f.included || direct)
                const Icon = f.tag === 'protected' ? Lock : dir ? Folder : FileCode2
                return (
                  <div
                    key={f.id + '-' + index}
                    className="eng-file"
                    onContextMenu={(e) => {
                      e.preventDefault()
                      setMenu(f)
                    }}
                  >
                    <div className="eng-line">
                      <button
                        className="eng-row"
                        disabled={!dir && !selectable}
                        title={f.path}
                        onClick={() => (dir ? enter(f.id) : read(f, f.line))}
                      >
                        <Icon size={16} />
                        <span>
                          <b>{f.match || f.name}</b>
                          <small>
                            {f.match ? f.type + ' · ' : ''}
                            {query || filter !== 'all'
                              ? f.path + (f.line ? ' · L' + f.line : '')
                              : dir
                                ? num(f.total) + ' entries'
                                : size(f.bytes)}
                          </small>
                        </span>
                        <em>
                          {dir ? (direct ? 'included' : f.included ? f.tag : 'excluded') : f.state}
                        </em>
                      </button>
                      <button
                        className="btn"
                        onClick={() =>
                          navigate(
                            dir ? { folder: f.id, all: !f.included } : { file: f.id, line: f.line },
                          )
                        }
                      >
                        Map
                      </button>
                      <button
                        className="icon-btn"
                        aria-label={'Options for ' + f.name}
                        onClick={() => setMenu(menu?.id === f.id ? undefined : f)}
                      >
                        •••
                      </button>
                    </div>
                    {menu?.id === f.id && (
                      <div className="eng-actions eng-menu">
                        <span>
                          {f.tag} · {f.included ? 'In scope' : 'Outside scope'}
                        </span>
                        {canInclude ? (
                          <button
                            className="btn"
                            disabled={status.active}
                            onClick={() => {
                              setMenu(undefined)
                              include(f)
                            }}
                          >
                            {direct ? 'Remove inclusion' : 'Include in analysis'}
                          </button>
                        ) : f.tag === 'protected' ? (
                          <span>Individual reveal only</span>
                        ) : null}
                        <button className="text-btn" onClick={() => setMenu(undefined)}>
                          Close
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            <Pager page={list} change={setOffset} />
          </>
        )}
      />
    </>
  )
}
function Services() {
  const [offset, setOffset] = useState(0)
  const { navigate } = useEngine()!
  const result = useQuery<Architecture>('architecture', { offset })
  return (
    <Results
      result={result}
      render={(list) => (
        <>
          <h3>Technology signals</h3>
          <div className="eng-tags">
            {list.technologies.map((t) => (
              <span key={t.name} title={t.n + ' matching files'}>
                {t.name} · {num(t.n)}
              </span>
            ))}
          </div>
          <p>
            Signals come from names and imports in the selected scope. Confirm deployments in the source.
          </p>
          <h3>Mapped services</h3>
          <div className="eng-list">
            {list.rows.map((row) => (
              <button
                key={row.id}
                className="eng-row"
                disabled={!row.total}
                onClick={() => navigate({ service: row.id })}
              >
                <Boxes size={16} />
                <span>
                  <b>{row.name}</b>
                  <small>
                    {row.role}
                    {row.port ? ' · ' + row.port : ''}
                  </small>
                </span>
                <em>{num(row.total)} files</em>
                <ChevronRight size={14} />
              </button>
            ))}
          </div>
          {!list.rows.length && <p>No services mapped yet.</p>}
          <Pager page={list} change={setOffset} />
        </>
      )}
    />
  )
}
function Journeys() {
  const { status, navigate, action } = useEngine()!
  const [offset, setOffset] = useState(0)
  const [filter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const result = useQuery<Page<JourneyRow>>('journeys', { offset, query, filter })
  if (!status.discovering)
    return (
      <>
        <p>Background discovery is off. Run it for this session when indexing finishes.</p>
        <button className="btn primary" disabled={status.active} onClick={() => action('discover')}>
          Find journeys now
        </button>
      </>
    )
  return (
    <>
      <Filters
        query={query}
        filter={filter}
        placeholder="Search requests or files"
        update={(q, f) => {
          setQuery(q)
          setFilter(f)
          setOffset(0)
        }}
        choices={{
          all: 'All journeys',
          browser: 'Browser',
          verified: 'Browser → database',
          response: 'Response',
          conditional: 'Conditional',
          partial: 'Partial',
        }}
      />
      <p>
        {num(status.count.browser)} browser journeys · {num(status.count.verified)} with database
        evidence.{' '}
        {status.active ? 'Discovery is still running.' : 'Choose a request to explore its evidence.'}
      </p>
      {status.count.partitioned && (
        <p className="eng-caution">
          Results reflect bounded analysis groups. Some cross-group matches may be missing.
        </p>
      )}
      <Results
        result={result}
        empty={!result.value?.rows.length}
        render={(list) => (
          <>
            <div className="eng-list">
              {list.rows.map((row) => (
                <button key={row.id} className="eng-row" onClick={() => navigate({ journey: row.id })}>
                  <Waypoints size={16} />
                  <span>
                    <b>{row.name}</b>
                    <small>
                      {row.origin} · {row.site}:{row.line}
                    </small>
                  </span>
                  <em className={row.status}>{row.status}</em>
                  <ChevronRight size={14} />
                </button>
              ))}
            </div>
            <Pager page={list} change={setOffset} />
          </>
        )}
      />
    </>
  )
}
const tabs = [
  ['progress', 'Index', Activity],
  ['files', 'Files', Folder],
  ['services', 'Services', Boxes],
  ['journeys', 'Journeys', Waypoints],
  ['resources', 'Settings', Settings2],
] as const
export function EnginePanel({
  restart,
  leave,
}: {
  restart: (o: EngineOptions, forget?: boolean) => Promise<void>
  leave: () => void
}) {
  const { tab, status, open, client } = useEngine()!
  return (
    <>
      <div className="dialog-title">
        <div>
          <h2>{status.title}</h2>
          <EvidenceLink />
          <p>Large repository engine · {status.options.persist ? 'Saved index' : 'Private session'}</p>
        </div>
        <button className="icon-btn" onClick={() => open()} aria-label="Close repository index">
          <X size={18} />
        </button>
      </div>
      <nav className="eng-tabs" aria-label="Index sections">
        {tabs.map(([key, label, Icon]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => open(key)}>
            <Icon size={14} />
            {label}
          </button>
        ))}
      </nav>
      <div className="eng-body" key={tab}>
        {status.error && (
          <p className="eng-error" role="alert">
            {status.error}
          </p>
        )}
        {tab === 'progress' && client.config.snapshot && (
          <p className="gh-snapshot">
            {client.config.snapshot.saved.location === 'temporary'
              ? 'Temporary download · Removed at session end'
              : 'Saved ZIP · Open repository → Open from GitHub → Downloads'}
            {client.config.snapshot.saved.skipped
              ? ' · ' + client.config.snapshot.saved.skipped + ' links skipped'
              : ''}
          </p>
        )}
        {tab === 'progress' && <Progress cancel={leave} />}
        {tab === 'files' && <Files />}
        {tab === 'services' && <Services />}
        {tab === 'journeys' && <Journeys />}
        {tab === 'resources' && (
          <Resources
            initial={status.options}
            handle={!!client.config.handle}
            client={client}
            apply={(options) => restart(options)}
            forget={
              status.options.persist
                ? () => restart({ ...status.options, persist: false }, true)
                : undefined
            }
          />
        )}
      </div>
      <div className="eng-bottom">
        <span>
          {phase(status)} · {num(status.count.discovered)} files
        </span>
        <button className="text-btn" onClick={leave}>
          End session
        </button>
      </div>
    </>
  )
}
