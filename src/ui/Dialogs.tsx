import { useEffect, useRef, useState, useMemo, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleHelp,
  CodeXml,
  FilePlus,
  FolderOpen,
  GitBranch,
  Link2,
  Plus,
  Search,
  Server,
  Waypoints,
  X,
} from 'lucide-react'
import {
  type Model,
  type Item,
  type Link,
  type Pathway,
  type ServiceNote,
  type Role,
  reference,
} from '../model'
import { GitHubMark } from '../github/Links'
import { NodeIcon } from './icons'
import { canPickDirectory, type FolderChoice } from '../folders'

type Close = { close: () => void }
export function Dialog({
  label,
  children,
  close,
  wide = false,
  extra = '',
}: Close & { label: string; children: ReactNode; wide?: boolean; extra?: string }) {
  const el = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = el.current!
    d.showModal()
    d.querySelector<HTMLElement>('[data-first]')?.focus()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={el}
      className={(wide ? 'wide ' : '') + extra}
      aria-label={label}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === el.current) close()
      }}
    >
      <div className="modal-inner">{children}</div>
    </dialog>
  )
}
function Heading({ title, desc, close }: Close & { title: string; desc: string }) {
  return (
    <div className="dialog-title">
      <div>
        <h2>{title}</h2>
        <p>{desc}</p>
      </div>
      <button className="icon-btn" aria-label="Close" onClick={close}>
        <X size={18} />
      </button>
    </div>
  )
}
type Viewer = { title: string; port: number }

export function RunningProjects({ menu = false }: { menu?: boolean }) {
  const [projects, setProjects] = useState<Viewer[]>([])
  useEffect(() => {
    if (import.meta.env.DEV) return
    const controller = new AbortController()
    fetch('/api/viewers', {
      signal: controller.signal,
      headers: { 'X-Stack-To-Source-Local': '1' },
      cache: 'no-store',
    })
      .then(async (res) => {
        if (!res.ok) return
        const viewers = await res.json()
        if (!controller.signal.aborted && Array.isArray(viewers))
          setProjects(
            viewers.filter(
              (v) =>
                typeof v?.title === 'string' &&
                v.title &&
                Number.isInteger(v.port) &&
                v.port >= 1024 &&
                v.port <= 65535 &&
                v.port !== Number(location.port),
            ),
          )
      })
      .catch(() => {
        /* Older and static viewers still support folder selection. */
      })
    return () => controller.abort()
  }, [])
  if (!projects.length) return null
  return (
    <>
      <div className="section-label">Running locally</div>
      {projects.map(({ port, title }) => (
        <a
          key={port}
          className={menu ? 'viewer' : 'choice compact viewer'}
          href={'http://127.0.0.1:' + port + '/'}
          target="_blank"
          rel="noopener noreferrer"
          title={title + ' · Port ' + port + ' · Opens in a new tab'}
        >
          <Server size={menu ? 14 : 19} />
          {menu ? (
            <span>
              {title} · {port}
            </span>
          ) : (
            <span>
              <b>{title}</b>
              <small>Port {port} · Opens in a new tab</small>
            </span>
          )}
          <ArrowUpRight size={15} />
        </a>
      ))}
    </>
  )
}
export function OpenDialog({
  close,
  folder,
  large,
  github,
  config,
  demo,
  self,
  server,
}: Close & {
  folder: (source: FolderChoice) => void
  large?: () => void
  github?: () => void
  config?: () => void
  demo: () => void
  self: () => void
  server?: () => void
}) {
  const [dragging, setDragging] = useState(false)
  const native = canPickDirectory()
  return (
    <>
      <Heading
        title="Open repository"
        desc="Choose a project to analyze on this computer."
        close={close}
      />
      <div
        className="choices"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
          setDragging(true)
        }}
        onDragLeave={(e) => {
          if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
            setDragging(false)
        }}
        onDrop={(e) => {
          e.preventDefault()
          setDragging(false)
          folder(e.dataTransfer)
        }}
      >
        <button
          className={'choice featured' + (dragging ? ' dropping' : '')}
          data-first=""
          onClick={() => folder(native ? 'picker' : 'standard')}
        >
          <FolderOpen size={23} />
          <span>
            <b>{dragging ? 'Drop to open' : 'Choose a folder'}</b>
            <small>
              {native
                ? 'Or drop one here. Dependency and build folders are skipped.'
                : 'For large projects, drop a folder here to skip dependencies early.'}
            </small>
          </span>
          <ChevronRight size={16} />
        </button>
        {github && (
          <button className="choice" onClick={github}>
            <GitHubMark size={21} />
            <span>
              <b>Open from GitHub</b>
              <small>Paste a URL, browse GitHub or manage downloads</small>
            </span>
            <ChevronRight size={16} />
          </button>
        )}
        {large && (
          <button className="choice" onClick={large}>
            <Server size={21} />
            <span>
              <b>Large repository engine</b>
              <small>Optional local index · Stream files and explore every folder</small>
            </span>
            <ChevronRight size={16} />
          </button>
        )}
        {config && (
          <button className="choice" onClick={config}>
            <FilePlus size={21} />
            <span>
              <b>Attach service files</b>
              <small>Add configuration to the current system</small>
            </span>
            <ChevronRight size={16} />
          </button>
        )}
        {server && (
          <button className="choice" onClick={server}>
            <Server size={21} />
            <span>
              <b>Reload server project</b>
              <small>Rescan configured Linux paths</small>
            </span>
            <ChevronRight size={16} />
          </button>
        )}
        <RunningProjects />
        <div className="section-label">Explore an example</div>
        <button className="choice compact" onClick={demo}>
          <GitBranch size={19} />
          <span>
            <b>Orbit Store</b>
            <small>Five services with three feature paths</small>
          </span>
          <ChevronRight size={16} />
        </button>
        <button className="choice compact" onClick={self}>
          <CodeXml size={20} />
          <span>
            <b>Explore this app</b>
            <small>Inspect the code behind this map</small>
          </span>
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="dialog-note">
        Regular picker files stay in this tab. It skips hidden files and common secret filenames.
        {native && (
          <div className="standard-picker">
            <button type="button" onClick={() => folder('standard')}>
              Use standard picker
            </button>
            <span>Lists all files first</span>
          </div>
        )}
      </div>
    </>
  )
}
function score(item: Item, q: string) {
  const name = item.name.toLowerCase(),
    full = (item.file || item.info).toLowerCase()
  if (!q) return item.kind === 'service' ? 2 : item.kind === 'folder' ? 1 : 0
  if (name === q) return 100
  if (name.startsWith(q)) return 80
  if (name.includes(q)) return 60
  if (full.includes(q)) return 40
  if (item.info.toLowerCase().includes(q)) return 20
  if (
    q.includes(' ') &&
    q.split(/\s+/).every((p) => (name + ' ' + full + ' ' + item.info.toLowerCase()).includes(p))
  )
    return 18
  return -1
}
const noExclusions: string[] = []
export function Finder({
  model,
  pick,
  excluded = noExclusions,
  compact = false,
}: {
  model: Model
  pick: (id: string) => void
  excluded?: string[]
  compact?: boolean
}) {
  const [q, setQ] = useState(''),
    [index, setIndex] = useState(0)
  const all = useMemo(() => [...model.items.values()].filter((v) => v.kind !== 'system'), [model])
  const results = useMemo(
    () =>
      all
        .flatMap((item) => {
          const n = score(item, q.trim().toLowerCase())
          return n >= 0 && !excluded.includes(item.id) ? [{ item, n }] : []
        })
        .sort((a, b) => b.n - a.n)
        .slice(0, 75),
    [all, q, excluded],
  )
  const list = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    list.current?.querySelector('.chosen')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  function choose(id: string) {
    pick(id)
    setIndex(0)
    setQ('')
    field.current?.focus()
  }
  return (
    <div className={'finder' + (compact ? ' compact' : '')}>
      <div className="find-input">
        <Search size={compact ? 16 : 19} />
        <input
          ref={field}
          data-first=""
          aria-label="Search the map"
          placeholder="Search files, functions, services…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value)
            setIndex(0)
            if (list.current) list.current.scrollTop = 0
          }}
          onKeyDown={(e) => {
            if (!results.length) return
            if (['ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) e.preventDefault()
            if (e.key === 'ArrowDown') setIndex((i) => (i + 1) % results.length)
            if (e.key === 'ArrowUp') setIndex((i) => (i + results.length - 1) % results.length)
            if (e.key === 'Enter') choose(results[Math.min(index, results.length - 1)].item.id)
          }}
        />
        {q ? (
          <button
            className="icon-btn"
            aria-label="Clear search"
            onClick={() => {
              setQ('')
              setIndex(0)
              field.current?.focus()
            }}
          >
            <X size={15} />
          </button>
        ) : (
          !compact && <kbd>Esc</kbd>
        )}
      </div>
      <div className="results" ref={list}>
        {!q && !compact && <div className="section-label">In {model.title}</div>}
        {!results.length && <div className="empty">No matches. Try a file name, method or route.</div>}
        {results.map(({ item }, i) => (
          <button
            key={item.id}
            className={'result ' + (i === index ? 'chosen' : '')}
            onClick={() => choose(item.id)}
          >
            <NodeIcon item={item} size={17} example={model.sample} />
            <span>
              <b>{item.name}</b>
              <small>{item.kind === 'service' ? item.info : reference(model, item)}</small>
            </span>
            <small>{item.symbolType || item.kind}</small>
            {compact ? <Plus size={14} /> : <ArrowUpRight size={14} />}
          </button>
        ))}
      </div>
      {!compact && (
        <div className="find-footer">
          <kbd>↑</kbd>
          <kbd>↓</kbd> Navigate <kbd>Enter</kbd> Locate on map
        </div>
      )}
    </div>
  )
}
import { useEngine } from '../engine/context'
function AnnotationStorage() {
  const engine = useEngine()
  return <small>{engine ? 'This map view only' : 'Saved in this browser'}</small>
}
export function CreatePath({
  model,
  save,
  close,
  start,
  existing,
}: Close & { model: Model; save: (p: Pathway) => void; start?: string; existing?: Pathway }) {
  const [name, setName] = useState(existing?.name || '')
  const [steps, setSteps] = useState<string[]>(existing?.steps || (start ? [start] : []))
  const swap = (i: number, offset: number) => {
    const list = [...steps]
    ;[list[i], list[i + offset]] = [list[i + offset], list[i]]
    setSteps(list)
  }
  return (
    <>
      <Heading
        title={existing ? 'Edit feature path' : 'New feature path'}
        desc="Pick stops in the order you want to explore them."
        close={close}
      />
      <div className="editor">
        <input
          data-first=""
          className="text-input"
          placeholder="Feature name"
          maxLength={62}
          aria-label="Feature name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="edit-steps">
          {steps.map((id, i) => (
            <div className="edit-row" key={id}>
              <em>{i + 1}</em>
              <NodeIcon item={model.items.get(id)!} example={model.sample} />
              <b title={reference(model, model.items.get(id)!)}>{model.items.get(id)!.name}</b>
              <button
                className="icon-btn"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => swap(i, -1)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                className="icon-btn"
                aria-label="Move down"
                disabled={i === steps.length - 1}
                onClick={() => swap(i, 1)}
              >
                <ArrowDown size={14} />
              </button>
              <button
                className="icon-btn"
                aria-label="Remove stop"
                onClick={() => setSteps(steps.filter((k) => k !== id))}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
        <Finder compact model={model} pick={(id) => setSteps([...steps, id])} excluded={steps} />
        <div className="actions">
          <AnnotationStorage />
          <button
            className="btn primary"
            disabled={!name.trim() || steps.length < 2}
            onClick={() =>
              save({
                id: existing?.id || crypto.randomUUID(),
                name: name.trim(),
                steps,
                color: existing?.color || '#65e2bb',
              })
            }
          >
            <Waypoints size={15} />
            Save path
          </button>
        </div>
      </div>
    </>
  )
}
export function CreateLink({
  model,
  from,
  save,
  close,
}: Close & { model: Model; from: string; save: (l: Link) => void }) {
  const [label, setLabel] = useState('Uses')
  const [dest, setDest] = useState('')
  return (
    <>
      <Heading
        title="Add a connection"
        desc={'From ' + reference(model, model.items.get(from)!)}
        close={close}
      />
      <div className="editor">
        <label>
          Connection label
          <input
            className="text-input"
            aria-label="Connection label"
            maxLength={36}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <label>Destination</label>
        {dest ? (
          <div className="edit-row">
            <Link2 size={16} />
            <b>{reference(model, model.items.get(dest)!)}</b>
            <button className="icon-btn" aria-label="Change destination" onClick={() => setDest('')}>
              <X size={16} />
            </button>
          </div>
        ) : (
          <Finder compact model={model} excluded={[from]} pick={setDest} />
        )}
        <div className="actions">
          <AnnotationStorage />
          <button
            className="btn primary"
            disabled={!dest || !label.trim()}
            onClick={() =>
              save({ from, to: dest, kind: 'manual', label: label.trim(), note: 'Added manually' })
            }
          >
            <Check size={16} />
            Save connection
          </button>
        </div>
      </div>
    </>
  )
}
export function EditService({
  close,
  original,
  note,
  save,
}: Close & { original: Item; note?: ServiceNote; save: (n?: ServiceNote) => void }) {
  const [name, setName] = useState(note?.name || original.name)
  const [port, setPort] = useState(note ? note.port || '' : original.port || '')
  const [role, setRole] = useState<Role>(note?.role || original.role)
  const options: [Role, string][] = [
    ['normal', 'General service'],
    ['web', 'Web client'],
    ['gateway', 'Gateway'],
    ['api', 'API server'],
    ['queue', 'Message queue'],
    ['worker', 'Background worker'],
    ['postgres', 'PostgreSQL'],
    ['redis', 'Redis'],
    ['config', 'Configuration'],
  ]
  const invalid = !!port && (!/^\d{1,5}$/.test(port) || Number(port) > 65535 || Number(port) < 1)
  return (
    <>
      <Heading
        title={original.kind === 'folder' ? 'Map folder as a service' : 'Edit service'}
        desc={'Source · ' + (original.kind === 'folder' ? original.info : original.name)}
        close={close}
      />
      <div className="editor service-editor">
        <label>
          Display name
          <input
            data-first=""
            className="text-input"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="edit-pair">
          <label>
            Role
            <select
              className="text-input"
              value={role}
              onChange={(e) => setRole(e.target.value as Role)}
            >
              {options.map(([k, t]) => (
                <option value={k} key={k}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label>
            Port (optional)
            <input
              className="text-input"
              inputMode="numeric"
              maxLength={5}
              aria-invalid={invalid}
              placeholder="8080"
              value={port}
              onChange={(e) => setPort(e.target.value)}
            />
          </label>
        </div>
        {invalid && <small className="warning">Enter a port from 1 to 65535.</small>}
        <p>Only the map changes. Use Connections in the inspector to add any missing links.</p>
        <div className="actions">
          {note ? (
            <button className="text-btn" onClick={() => save()}>
              Restore original
            </button>
          ) : (
            <AnnotationStorage />
          )}
          <button
            className="btn primary"
            disabled={!name.trim() || invalid}
            onClick={() => save({ id: original.id, name: name.trim(), role, port: port || undefined })}
          >
            <Check size={15} />
            Save service
          </button>
        </div>
      </div>
    </>
  )
}
export function Help({ close, model }: Close & { model: Model }) {
  return (
    <>
      <Heading
        title="Exploring the map"
        desc="Point at any part of a system and scroll closer. Its files, functions and code appear in place."
        close={close}
      />
      <div className="help-body">
        <div className="key-grid">
          {[
            ['Scroll / pinch', 'Zoom toward the pointer'],
            ['Drag / arrows', 'Move around the map'],
            ['Click', 'Inspect a component or a line'],
            ['Double-click', 'Focus a component'],
            ['Ctrl K or /', 'Search by name, path or route'],
            ['+  −', 'Zoom in and out'],
            ['0 or F', 'Fit the whole system'],
            ['Alt ← / →', 'View history'],
            ['[   ]', 'Previous or next step'],
            ['Esc', 'Close or clear the selection'],
          ].map(([key, desc]) => (
            <div key={key}>
              <kbd>{key}</kbd>
              <span>{desc}</span>
            </div>
          ))}
        </div>
        <h3>
          <CircleHelp size={16} />
          How to read connections
        </h3>
        <p>
          Open a request in <b>Request journeys</b> to follow its route. Choose a destination, then
          select a step to see the lines that support it. A partial journey lists missing or ambiguous
          evidence. The map uses files and records no live traffic.
        </p>
        <p>
          For a <b>Conditional</b> request, choose a method to see which inputs select it and whether a
          handler matches. For a <b>Computed response</b>, open the final step to inspect the
          calculations and their source files.
        </p>
        <p>
          Choose <b>Start journey</b> to step through the request yourself or <b>Play journey</b> to
          follow it automatically. Pause on a connection or open a source reference, then resume when
          ready. The same controls work in feature paths. A dashed <b>Path order</b> line shows the
          reading order you chose when there is no direct connection on the map.
        </p>
        <p>
          The <b>Straight</b> camera keeps each step centered while zooming. Choose <b>Curved</b> to pan
          during the zoom. <b>Zoom speed</b> sets the time per level and <b>Read time</b> sets how long
          playback waits after arrival.
        </p>
        <p>
          If your browser requests reduced motion, the map jumps between steps. Select a speed other than{' '}
          <b>Instant</b>, then choose <b>Enable zooms</b> to animate journeys, feature paths and the
          timing preview. Choose <b>Follow system</b> to undo this preference.
        </p>
        <p>
          Open <b>Settings → Journey timing</b> to preview different depths and adjust zooming in and out
          separately. One level doubles or halves magnification. Increase <b>Hold per file</b> for more
          time to spot each file among its neighbors.
        </p>
        <p>
          Edits save automatically as <b>Custom</b> in this browser. Choose <b>Restore defaults</b> to
          clear those edits and return to 0.8 seconds per level each way and 2 seconds to read the code.
        </p>
        <p>
          In <b>Settings → Appearance</b>, choose a theme or edit service colors, connections, selected
          files and source highlights. Each theme remembers its colors in this browser. Import or export
          a theme as JSON to use it elsewhere.
        </p>
        <p>
          Imports and calls are best supported in Python and JS/TS. Other formats may show fewer details.
          {model.index
            ? 'The large repository engine loads map sections and source pages on demand. Open the index for coverage, scope, limits and memory use. Double-click a folder to open it or use Files to include an excluded folder. Annotations last for the current map view.'
            : 'Regular imports support up to 3,500 files, 512 KiB per file and 24 MiB per map. For larger projects use Open repository → Large repository engine in the built local viewer.'}
        </p>
        {!import.meta.env.DEV && (
          <>
            <p>
              Use <strong>Open repository → Open from GitHub</strong> to browse public projects, download
              a revision or reopen a saved ZIP. Look for <strong>View on GitHub</strong> in the source
              reader and journey evidence to visit the exact commit and line.
            </p>
            <a className="help-guide" href="/guide" target="_blank" rel="noopener noreferrer">
              Open the illustrated guide <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </>
        )}
        <a
          className="help-guide"
          href="https://youtu.be/2LROQz5KriY"
          target="_blank"
          rel="noopener noreferrer"
        >
          Watch the Parcel Harbor walkthrough on YouTube <ArrowUpRight size={15} aria-hidden="true" />
        </a>
        <div className="credits">
          <a href="https://github.com/maimedlord" rel="noopener noreferrer" target="_blank">
            Created by Alex Haas <ArrowUpRight size={13} aria-hidden="true" />
          </a>
          <a href="mailto:mralexhaas@gmail.com">mralexhaas@gmail.com</a>
          <a
            href="https://github.com/maimedlord/stack-to-source"
            rel="noopener noreferrer"
            target="_blank"
          >
            Stack to Source by maimedlord and contributors <ArrowUpRight size={13} aria-hidden="true" />
          </a>
          <a
            href={import.meta.env.DEV ? '/LICENSE' : '/license.txt'}
            target="_blank"
            rel="noopener noreferrer"
          >
            License
          </a>
          {!import.meta.env.DEV && (
            <a href="/third-party-notices.txt" target="_blank" rel="noopener noreferrer">
              Third-party notices
            </a>
          )}
        </div>
        {model.warnings.length > 0 && (
          <div className="warnings">
            {model.warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
