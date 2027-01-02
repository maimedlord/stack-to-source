import { EvidenceLink } from '../github/Links'
import { useState, useMemo, useRef, useLayoutEffect, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowDownLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  CodeXml,
  Crosshair,
  FolderTree,
  Link2,
  Map as MapIcon,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings2,
  Trash2,
  Waypoints,
  X,
} from 'lucide-react'
import {
  type Item,
  type Model,
  type Link,
  type Pathway,
  reference,
  contains,
  related,
  fileID,
  rootID,
  ancestors,
} from '../model'
import { type WirePack } from '../map/Wires'
import { accent, NodeIcon, PathIcon } from './icons'
import { CopyButton } from './Source'
import { type Playback, GuideControls } from './Playback'
import {
  type useJourneyFilters,
  JourneyList,
  JourneyPanel,
  ProofCards,
  type JourneyView,
  type Jump,
} from './Journeys'

export type Side =
  | JourneyView
  | { kind: 'explore' }
  | { kind: 'inspect'; id: string }
  | { kind: 'path'; path: Pathway; index: number }
  | { kind: 'wire'; pack: WirePack }
type Props = {
  investigate?: () => void
  playback: Playback
  filters: ReturnType<typeof useJourneyFilters>
  jump: Jump
  model: Model
  panel: Side
  location: string
  collapse: () => void
  clear: () => void
  go: (id: string, line?: number) => void
  selected?: string
  links: Link[]
  paths: Pathway[]
  inspect: (id: string) => void
  read: (id: string, n?: number) => void
  showPath: (p: Pathway, i?: number) => void
  newPath: (from?: string, p?: Pathway) => void
  newLink: (from: string) => void
  editService: (id: string) => void
  removePath: (p: Pathway) => void
  removeLink: (link: Link) => void
  attach: () => void
  home: () => void
}
function Tree({
  props,
  expanded,
  toggle,
  id,
  depth,
}: {
  props: Props
  expanded: Set<string>
  toggle: (k: string) => void
  id: string
  depth: number
}) {
  const { model, go } = props
  const selected = props.selected || props.location
  const item = model.items.get(id)!
  const open = expanded.has(id)
  return (
    <>
      <div
        data-current={selected === id ? 'true' : undefined}
        className={'tree-row' + (selected === id ? ' selected' : '')}
        style={{ paddingLeft: 5 + depth * 15 }}
      >
        {item.children.length > 0 ? (
          <button
            className="caret"
            title={open ? 'Collapse' : 'Expand'}
            aria-expanded={open}
            aria-label={(open ? 'Collapse ' : 'Expand ') + item.name}
            onClick={() => toggle(id)}
          >
            {open ? <ChevronDown /> : <ChevronRight />}
          </button>
        ) : (
          <span className="caret" />
        )}
        <button
          className="tree-label"
          title={reference(model, item)}
          onClick={() => go(id)}
          onDoubleClick={() => props.inspect(id)}
        >
          <NodeIcon item={item} size={16} example={model.sample} open={open} />
          <span>{item.name}</span>
        </button>
        <button
          className="tree-detail"
          title={'Inspect ' + item.name}
          aria-label={'Inspect ' + item.name}
          onClick={() => props.inspect(id)}
        >
          <ArrowUpRight size={14} />
        </button>
      </div>
      {open &&
        item.children.map((child) => (
          <Tree
            key={child}
            id={child}
            props={props}
            expanded={expanded}
            toggle={toggle}
            depth={depth + 1}
          />
        ))}
    </>
  )
}
function RailHead({ label, props, back = false }: { label: string; props: Props; back?: boolean }) {
  return (
    <header className="rail-head">
      {back ? (
        <button className="back" onClick={props.clear}>
          <ArrowLeft size={15} />
          Explorer
        </button>
      ) : (
        <h2>{label}</h2>
      )}
      <button
        className="icon-btn"
        title="Collapse sidebar"
        aria-label="Collapse sidebar"
        onClick={props.collapse}
      >
        <PanelLeftClose size={16} />
      </button>
    </header>
  )
}
function Section({
  title,
  count,
  children,
  action,
}: {
  title: string
  count?: number
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section className="side-section">
      <h3>
        {title}
        {typeof count === 'number' && <span>{count}</span>}
        {action}
      </h3>
      {children}
    </section>
  )
}
function ListItem({ item, props, subtitle }: { item: Item; props: Props; subtitle?: string }) {
  return (
    <button
      className="item-link"
      title={reference(props.model, item)}
      onClick={() => {
        props.go(item.id)
        props.inspect(item.id)
      }}
    >
      <NodeIcon item={item} example={props.model.sample} />
      <span>
        <b>{item.name}</b>
        {subtitle && <small>{subtitle}</small>}
      </span>
      <ChevronRight size={13} />
    </button>
  )
}

import { ConnectionEvidence } from '../engine/ConnectionEvidence'
import { useEngine, useExcerpt } from '../engine/context'
function Evidence({ link, props, base }: { link: Link; props: Props; base?: string }) {
  const { model, read } = props
  const [open, setOpen] = useState(false)
  const a = model.items.get(link.from)!,
    b = model.items.get(link.to)!
  const out = base ? contains(model, base, link.from) : true
  const target = out ? b : a
  const ev = link.evidence
  const text = useExcerpt(model, ev?.file, ev?.line)
  return (
    <div className="evidence">
      <div className="direction">
        {out ? <ArrowUpRight size={13} /> : <ArrowDownLeft size={13} />}
        <span>
          {link.label}
          {(link.weight ?? 1) > 1 ? ' × ' + link.weight : ''}
        </span>
        {link.kind === 'manual' && (
          <button
            className="icon-btn"
            onClick={() => props.removeLink(link)}
            title="Remove manual connection"
            aria-label="Remove manual connection"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>
      {!base && <ListItem item={a} props={props} />}
      <ListItem
        item={target}
        props={props}
        subtitle={
          target.file?.split('/').at(-1) !== target.name ? target.file?.split('/').at(-1) : undefined
        }
      />
      {link.note && <small>{link.note}</small>}
      {!ev && model.index && <ConnectionEvidence link={link} model={model} />}
      {ev && (
        <button
          className="evidence-line"
          title={'Read ' + ev.file + ' at line ' + ev.line}
          onClick={() => read(fileID(ev.file), ev.line)}
        >
          <span>
            <CodeXml size={13} />
            {ev.file.split('/').at(-1)}:{ev.line}
          </span>
          {text && <code>{text}</code>}
        </button>
      )}
      {ev && <EvidenceLink path={ev.file} line={ev.line} />}
      {link.supporting?.length ? (
        <details className="related-lines" onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>
            {link.supporting.length} supporting {link.supporting.length === 1 ? 'line' : 'lines'}
          </summary>
          {open && (
            <div className="hop-proof review-lines">
              <ProofCards model={model} read={read} refs={link.supporting} />
            </div>
          )}
        </details>
      ) : null}
    </div>
  )
}
function References({ links, props, base }: { links: Link[]; props: Props; base?: string }) {
  const [limit, setLimit] = useState(25)
  return (
    <>
      {links.slice(0, limit).map((link, i) => (
        <Evidence key={i} link={link} props={props} base={base} />
      ))}
      {links.length > limit && (
        <button className="btn full" onClick={() => setLimit(limit + 25)}>
          Show more
        </button>
      )}
    </>
  )
}

function Inspector({ props, item }: { props: Props; item: Item }) {
  const { model, go, read } = props
  const engine = useEngine()
  const indexed = model.index?.get(item.id)
  const links = related(model, item.id, props.links)
  const location = reference(model, item)
  const span = item.span
  return (
    <>
      <div className="inspection" style={accent(item.role)}>
        <div className="inspection-title">
          <span className="brand-badge">
            <NodeIcon item={item} example={model.sample} size={22} />
          </span>
          <span>{item.symbolType || item.kind}</span>
          <CopyButton text={location} label="Copy reference" />
        </div>
        <h2>{item.name}</h2>
        {item.kind === 'service' ? (
          <p>
            {item.info}
            {item.port && ' · Port ' + item.port}
          </p>
        ) : (
          <p className="mono">{location}</p>
        )}
        {indexed && (
          <p className="eng-entry">
            {indexed.kind === 'dir'
              ? indexed.total.toLocaleString() + ' entries'
              : indexed.state + ' · ' + indexed.bytes.toLocaleString() + ' bytes'}{' '}
            · {indexed.tag}
          </p>
        )}
        {span && item.kind === 'symbol' && <code className="signature">{item.info}</code>}
        <div className="split">
          <button className="btn" onClick={() => go(item.id)}>
            <Crosshair size={14} />
            {indexed?.kind === 'dir' ? 'Open folder' : 'Focus'}
          </button>
          {item.file && (
            <button className="btn" onClick={() => read(item.id)}>
              <CodeXml size={15} />
              Source
            </button>
          )}
        </div>
        {engine && indexed?.kind === 'file' && (
          <button className="text-btn" onClick={() => engine.navigate({ file: indexed.id })}>
            <Crosshair size={14} />
            Map related files
          </button>
        )}
        {!model.sample && (item.kind === 'folder' || item.kind === 'service') && (
          <button className="text-btn" onClick={() => props.editService(item.id)}>
            <Settings2 size={14} />
            {item.kind === 'service' ? 'Edit service' : 'Map as service'}
          </button>
        )}
        <button className="text-btn" onClick={() => props.newPath(item.id)}>
          <Waypoints size={14} />
          Start feature path
        </button>
      </div>
      <JourneyList model={model} jump={props.jump} focus={item.id} />
      {item.children.length > 0 && (
        <Section title={item.kind === 'file' ? 'Symbols' : 'Contents'} count={item.children.length}>
          {item.children.map((id) => (
            <ListItem key={id} item={model.items.get(id)!} props={props} />
          ))}
        </Section>
      )}
      <Section
        title="Connections"
        count={links.reduce((n, l) => n + (l.weight ?? 1), 0)}
        action={
          <button
            className="icon-btn"
            title="Add connection"
            aria-label="Add connection"
            onClick={() => props.newLink(item.id)}
          >
            <Plus size={15} />
          </button>
        }
      >
        {!links.length && <p className="side-empty">No direct references found.</p>}
        <References props={props} links={links} base={item.id} />
      </Section>
    </>
  )
}
function Feature({ path, index, props }: { path: Pathway; index: number; props: Props }) {
  const [confirm, setConfirm] = useState(false)
  const editable = !props.model.paths.some((p) => p.id === path.id)
  const current = props.model.items.get(path.steps[index])
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = list.current
    if (!el || el.scrollHeight <= el.clientHeight) return
    const active = el.querySelector('.path-step.active')
    if (active) active.scrollIntoView({ block: 'nearest' })
    else el.scrollTop = 0
  }, [index])
  return (
    <>
      <div className="inspection">
        <div className="inspection-title">
          <PathIcon path={path} size={20} />
          <span>{path.inferred ? 'Source path' : 'Feature path'}</span>
          {editable && (
            <>
              <button
                title="Edit path"
                className="icon-btn"
                aria-label="Edit path"
                onClick={() => props.newPath(undefined, path)}
              >
                <Pencil size={14} />
              </button>
              <button
                title="Delete path"
                className="icon-btn"
                aria-label="Delete path"
                onClick={() => setConfirm(true)}
              >
                <Trash2 size={14} />
              </button>
            </>
          )}
        </div>
        <h2>{path.name}</h2>
        {path.inferred && <p>Matched by HTTP method and route. These stops follow static references.</p>}
        {confirm && (
          <div className="split">
            <button className="btn" onClick={() => setConfirm(false)}>
              Cancel
            </button>
            <button className="btn danger" onClick={() => props.removePath(path)}>
              Delete
            </button>
          </div>
        )}
        <GuideControls
          playback={props.playback}
          kind="path"
          index={index}
          count={path.steps.length}
          go={(i) => props.showPath(path, i)}
        />
      </div>
      <div className="path-steps" ref={list}>
        {path.steps.map((k, i) => {
          const it = props.model.items.get(k)!
          return (
            <button
              key={i}
              className={'path-step' + (index === i ? ' active' : '')}
              aria-current={index === i ? 'step' : undefined}
              onClick={() => props.showPath(path, i)}
            >
              <em>{i + 1}</em>
              <span>
                <b>{it.name}</b>
                <small>
                  {it.kind === 'symbol' ? it.file!.split('/').at(-1) + ' · L' + it.span?.start : it.info}
                </small>
              </span>
            </button>
          )
        })}
      </div>
      {current?.file && (
        <div className="path-actions">
          <button className="btn full" onClick={() => props.read(current.id)}>
            <CodeXml size={15} />
            Read source
          </button>
        </div>
      )}
    </>
  )
}
function Nearby({ props }: { props: Props }) {
  const { model, links, location } = props
  const item = model.items.get(location)!
  const list = useMemo(() => {
    if (!item.file) return []
    const chosen = new Map<string, { node: Item; subtitle: string }>()
    for (const link of related(model, location, links)) {
      const out = contains(model, location, link.from)
      const other = model.items.get(out ? link.to : link.from)!
      const title = out ? '→ ' : '← '
      chosen.set(other.id, {
        node: other,
        subtitle: title + link.label + ' · ' + (other.file?.split('/').at(-1) || other.name),
      })
    }
    return [...chosen.values()]
  }, [item, location, model, links])
  if (!list.length) return null
  return (
    <Section
      title="Connections here"
      count={list.length}
      action={
        <button
          className="icon-btn"
          title="Inspect all connections"
          aria-label="Inspect all connections"
          onClick={() => props.inspect(location)}
        >
          <ArrowUpRight size={15} />
        </button>
      }
    >
      {list.slice(0, 4).map(({ node, subtitle }) => (
        <ListItem key={node.id} item={node} subtitle={subtitle} props={props} />
      ))}
    </Section>
  )
}

export function Rail(props: Props) {
  const engine = useEngine()
  const { panel, model, filters } = props
  const [manual, setManual] = useState(new Set<string>())
  const [overrides, setOverrides] = useState(new Set<string>())
  const scroll = useRef<HTMLDivElement>(null)
  const tracking = props.selected || props.location
  const follow = useMemo(
    () =>
      new Set(
        ancestors(model, tracking)
          .filter((it) => it.id !== rootID && it.children.length > 0)
          .map((it) => it.id),
      ),
    [model, tracking],
  )
  const expanded = new Set([...manual, ...follow].filter((id) => !overrides.has(id)))
  useLayoutEffect(() => {
    setOverrides(new Set())
    const el = scroll.current
    if (!el || panel.kind !== 'explore') return
    // The camera can still be moving when the user returns to the tree.
    // Don't scroll a hovered control out from under the pointer mid-click.
    if (!props.selected && el.querySelector('.tree-row:hover')) return
    if (tracking === rootID) {
      el.scrollTop = 0
      return
    }
    const row = el.querySelector<HTMLElement>('[data-current="true"]')
    if (row) {
      const tree = el.querySelector<HTMLElement>('.tree')
      const container = tree && tree.scrollHeight > tree.clientHeight ? tree : el
      const rect = row.getBoundingClientRect(),
        bounds = container.getBoundingClientRect()
      if (rect.top < bounds.top || rect.bottom > bounds.bottom - 36)
        container.scrollTop += rect.top - bounds.top - bounds.height * 0.5 + 18
    }
  }, [tracking, panel.kind, props.selected])
  function toggle(k: string) {
    const opened = new Set(manual),
      closed = new Set(overrides)
    if (expanded.has(k)) {
      opened.delete(k)
      closed.add(k)
    } else {
      opened.add(k)
      closed.delete(k)
    }
    setManual(opened)
    setOverrides(closed)
  }
  const root = model.items.get(rootID)!
  const explore = panel.kind === 'explore'
  return (
    <aside
      className={
        'rail' + (panel.kind === 'journey' ? ' journey-rail' : panel.kind === 'path' ? ' path-rail' : '')
      }
      aria-label="Explorer"
    >
      <RailHead label="Explorer" props={props} back={!explore} />
      <div className="rail-scroll" ref={scroll} key={panel.kind === 'inspect' ? panel.id : panel.kind}>
        {panel.kind === 'journey' && (
          <JourneyPanel
            playback={props.playback}
            model={model}
            view={panel}
            jump={props.jump}
            read={props.read}
            attach={props.attach}
            investigate={props.investigate}
          />
        )}
        {explore && (
          <>
            <nav
              className={
                'tree' + (!props.selected && model.items.get(props.location)?.file ? ' tracking' : '')
              }
              aria-label="System tree"
            >
              <button
                className={'overview-row' + (tracking === rootID ? ' selected' : '')}
                onClick={props.home}
              >
                <MapIcon size={16} />
                System overview
              </button>
              <div className="tree-content">
                {root.children.map((id) => (
                  <Tree key={id} id={id} props={props} expanded={expanded} toggle={toggle} depth={0} />
                ))}
              </div>
            </nav>
            {!props.selected && props.location !== rootID && <Nearby props={props} />}
            {engine ? (
              <button className="eng-journeys-link" onClick={() => engine.open('journeys')}>
                <Waypoints size={15} />
                Journeys <strong>{engine.status.count.journeys.toLocaleString()}</strong>
                <ChevronRight size={14} />
              </button>
            ) : (
              <JourneyList model={model} jump={props.jump} filters={filters} />
            )}
            <Section
              title="Feature paths"
              action={
                <button
                  className="icon-btn"
                  title="New feature path"
                  aria-label="New feature path"
                  onClick={() => props.newPath()}
                >
                  <Plus size={16} />
                </button>
              }
            >
              {props.paths.map((p) => (
                <button
                  key={p.id}
                  className="path-link"
                  title={p.inferred ? 'Source path · ' + p.name : p.name}
                  onClick={() => props.showPath(p)}
                >
                  <PathIcon path={p} size={16} />
                  <span>{p.name}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
              {!props.paths.length && (
                <button className="text-btn add-path" onClick={() => props.newPath()}>
                  <Waypoints size={15} />
                  Create a path
                </button>
              )}
            </Section>
          </>
        )}
        {panel.kind === 'inspect' && <Inspector props={props} item={model.items.get(panel.id)!} />}
        {panel.kind === 'path' && <Feature props={props} path={panel.path} index={panel.index} />}
        {panel.kind === 'wire' && (
          <>
            <div className="inspection">
              <div className="inspection-title">
                <Link2 size={18} />
                <span>Connection</span>
              </div>
              <h2>
                {model.items.get(panel.pack.from)?.name} → {model.items.get(panel.pack.to)?.name}
              </h2>
            </div>
            <Section
              title="References"
              count={panel.pack.links.reduce((n, l) => n + (l.weight ?? 1), 0)}
            >
              <References props={props} links={panel.pack.links} />
            </Section>
          </>
        )}
      </div>
      {explore ? (
        <div className="rail-foot">
          <button onClick={engine ? () => engine.open('resources') : props.attach}>
            <Settings2 size={16} />
            {engine ? 'Engine settings' : 'Attach configuration'}
            <Plus size={15} />
          </button>
        </div>
      ) : (
        <div className="rail-foot">
          <button onClick={props.clear}>
            <FolderTree size={16} />
            Back to explorer
            <X size={14} />
          </button>
        </div>
      )}
    </aside>
  )
}
