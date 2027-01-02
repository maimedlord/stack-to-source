import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from 'react'
import { EngineClient } from './engine/client'
import { Hub } from './github/Hub'
import { EngineLaunch } from './engine/Resources'
import { Session } from './engine/Session'
import { EngineBar } from './engine/Panel'
import { IndexedReader } from './engine/Reader'
import { useEngine } from './engine/context'
import { projectMap } from './engine/map'
import type { EngineRequest } from './engine/types'
import { createRoot } from 'react-dom/client'
import {
  Boxes,
  Check,
  ChevronDown,
  CircleHelp,
  Settings,
  FileCode2,
  FolderOpen,
  GitBranch,
  Hand,
  Link2,
  LoaderCircle,
  Mouse,
  MousePointer2,
  Search,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  type Link,
  type Model,
  type Pathway,
  type ServiceNote,
  namedServices,
  fileID,
  rootID,
} from './model'
import { type BuildRequest } from './analysis/build'
import { MAX_COUNT, MAX_TOTAL } from './analysis/filter'
import { analyze, demo, readBrowserFiles, selfProject, serverProject } from './workspace'
import { readBrowserDirectory, type ReadOptions, type ReadProgress } from './analysis/importFiles'
import { droppedFolder, pickDirectory, type FolderChoice } from './folders'
import { createScene } from './map/layout'
import type { StepLink } from './map/guided'
import { GuideSettingsProvider, useGuideSettings } from './ui/ZoomSpeed'
import { SettingsDialog } from './ui/JourneySettings'
import { AppearanceProvider } from './ui/AppearanceProvider'
import { usePlayback } from './ui/Playback'
import { Stage, type MapApi } from './map/Stage'
import { Rail, type Side } from './ui/Rail'
import {
  Dialog,
  Help,
  OpenDialog,
  RunningProjects,
  Finder,
  CreateLink,
  CreatePath,
  EditService,
} from './ui/Dialogs'
import { SourceViewer, type SourceTarget } from './ui/Source'
import './style.css'
import './map/map.css'
import { journeyMap, pathConnection, CompactJourney, useJourneyFilters, type Jump } from './ui/Journeys'
import './ui/dialogs.css'
import './ui/journeys.css'
import './ui/timing.css'
import './ui/themes.css'
import './ui/appearance.css'
import './engine/engine.css'
import './github/github.css'
import { Assistant, ActionMenu, type Menu } from './ai/Assistant'
import { AssistantSession, useConversation, useWalkthrough } from './ai/navigation'
import { repoKey, useAI } from './ai/preferences'
import { gapQuestion, type Target } from './ai/evidence'
import './ai/ai.css'

type Modal =
  | { kind: 'help' | 'open' | 'find' | 'settings' | 'engine' | 'github' | 'ai' }
  | { kind: 'source'; target: SourceTarget }
  | { kind: 'newpath'; from?: string; edit?: Pathway }
  | { kind: 'link'; from: string }
  | { kind: 'service'; id: string }
type Project = {
  model: Model
  req: BuildRequest
  key: number
  resumeJourney?: string
  engine?: EngineClient
}
type Notes = { paths: Pathway[]; links: Link[]; services: ServiceNote[] }
const empty: Notes = { paths: [], links: [], services: [] }
function keyFor(m: Model) {
  if (m.noteKey) return m.noteKey
  const roots = m.items.get(m.root)!.children.join('|')
  let a = 0
  for (let i = 0; i < roots.length; i++) a = (Math.imul(31, a) + roots.charCodeAt(i)) | 0
  return ['stack-to-source-v1', m.title, a].join('/')
}
function getNotes(model: Model) {
  if (model.index) return empty
  try {
    const key = keyFor(model)
    // Keep annotations readable for people who tried the original local preview.
    const previous = key
      .replace(/^stack-to-source-v1\//, 'strata-v1/')
      .replace(/^strata-v1\/Stack to Source\//, 'strata-v1/Strata/')
    const saved = JSON.parse(
      localStorage.getItem(key) ?? localStorage.getItem(previous) ?? 'null',
    ) as Notes | null
    if (saved)
      return {
        services: (saved.services || []).filter(
          (s) => model.items.has(s.id) && typeof s.name === 'string' && typeof s.role === 'string',
        ),
        paths: saved.paths.filter((p) => p.steps.length > 1 && p.steps.every((k) => model.items.has(k))),
        links: saved.links.filter((l) => model.items.has(l.from) && model.items.has(l.to)),
      }
  } catch {
    return empty
  }
  return empty
}
function TopBar({
  model,
  onOpen,
  onSearch,
  onHelp,
  onSettings,
  onAsk,
  choices,
}: {
  model: Model
  onOpen: () => void
  onSearch: () => void
  onHelp: () => void
  onSettings: () => void
  onAsk: () => void
  choices: { title: string; load: () => void; active: boolean }[]
}) {
  const [show, setShow] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!show) return
    function click(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) setShow(false)
    }
    function key(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setShow(false)
        e.stopPropagation()
      }
    }
    window.addEventListener('pointerdown', click, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', click, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [show])
  return (
    <header className="topbar">
      <div className="wordmark" title="Stack to Source">
        <img src="/stack-to-source.svg" alt="" width="27" height="27" />
        <span>
          Stack <span className="wordmark-to">to</span> Source
        </span>
      </div>
      <i className="v-rule" />
      <div className="project" ref={box}>
        <button
          className="project-btn"
          aria-label="Switch project"
          aria-expanded={show}
          onClick={() => setShow(!show)}
        >
          <Boxes size={17} />
          <strong>{model.title}</strong>
          {model.sample && <span className="demo-label">Demo</span>}
          <ChevronDown size={14} />
        </button>
        {show && (
          <div className="popover panel">
            <div className="section-label">Projects</div>
            {choices.map((c, i) => (
              <button
                key={i}
                onClick={() => {
                  setShow(false)
                  if (!c.active) c.load()
                }}
              >
                <GitBranch size={14} />
                <span>{c.title}</span>
                {c.active && <Check size={15} />}
              </button>
            ))}
            <RunningProjects menu />
            <hr />
            <button
              onClick={() => {
                setShow(false)
                onOpen()
              }}
            >
              <FolderOpen size={16} />
              Open repository…
            </button>
          </div>
        )}
      </div>
      <span className="grow" />
      <button className="search-launch" aria-label="Search" onClick={onSearch}>
        <Search size={16} />
        <span>Search files, functions, services…</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="top-actions">
        {!import.meta.env.DEV && (
          <button
            className="btn ask-launch"
            aria-label="Ask AI"
            title="Ask about this map"
            onClick={onAsk}
          >
            <Sparkles size={16} />
            <span>Ask AI</span>
          </button>
        )}
        <button className="btn primary" aria-label="Open repository" onClick={onOpen}>
          <FolderOpen size={16} />
          <span>Open repository</span>
        </button>
        <button
          className="icon-btn settings-launch"
          aria-label="Settings"
          title="Settings · Journey timing, appearance and AI providers"
          onClick={onSettings}
        >
          <Settings size={18} />
        </button>
        <button
          className="icon-btn help"
          aria-label="Help and shortcuts"
          title="Help and shortcuts (?)"
          onClick={onHelp}
        >
          <CircleHelp size={19} />
        </button>
      </div>
    </header>
  )
}
type WorkspaceProps = {
  project: Project
  open: (r: ProjectSource) => void
  attach: (resumeJourney?: string) => void
  choose: (source: FolderChoice) => void
  hasServer: boolean
  busy: boolean
  recent: BuildRequest[]
  error: (s: string) => void
}
function Workspace({ project, open, choose, attach, hasServer, busy, recent, error }: WorkspaceProps) {
  const { model: base, req } = project
  const engine = useEngine()
  const [notes, setNotes] = useState(() => getNotes(base))
  const model = useMemo(() => namedServices(base, notes.services), [base, notes.services])
  const [portrait, setPortrait] = useState(
    () => matchMedia('(max-width: 620px) and (orientation: portrait)').matches,
  )
  useEffect(() => {
    const media = matchMedia('(max-width: 620px) and (orientation: portrait)')
    const update = () => setPortrait(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const scene = useMemo(() => createScene(model, portrait), [model, portrait])
  // Keep filters for this project even while compact mode unmounts the sidebar.
  const journeyFilters = useJourneyFilters(model)
  const [panel, setPanel] = useState<Side>(() => {
    const journey = model.journeys.find((j) => j.id === project.resumeJourney)
    return journey ? { kind: 'journey', journey, index: -1, branch: 0 } : { kind: 'explore' }
  })
  const overlay = useMemo(() => (panel.kind === 'journey' ? journeyMap(panel) : undefined), [panel])
  const [selected, setSelected] = useState<string>()
  const client = engine?.client
  const projectId = useMemo(() => {
    if (client) return client.aiProject
    if (req.repositoryId) return repoKey('indexed:' + req.repositoryId)
    if (req.sample) return repoKey('sample:orbit')
    // The regular browser picker doesn't expose a persistent folder identity.
    // Use its relative file list to separate similar checkouts with the same title.
    const names = req.inputs
      .map((f) => f.path)
      .filter((path) => !path.startsWith('attached/'))
      .sort()
    return repoKey('map:' + keyFor(base) + '\0' + names.join('\0'))
  }, [base, client, req])
  const ai = useAI(projectId)
  const conversation = useConversation()
  const [menu, contextMenu] = useState<Menu>()
  const focused = engine?.view.file ? engine.page.rows[0]?.path : undefined
  const initialLine = engine?.view.line
  useEffect(() => {
    if (!client || panel.kind !== 'journey') return
    const hops = panel.journey.branches[panel.branch].hops
    for (const hop of hops.slice(Math.max(0, panel.index), panel.index + 3)) {
      const ref = hop.proof[0],
        file = model.index?.get(fileID(ref.file))
      if (file?.included) void client.read(file, { line: ref.line }).catch(() => {})
    }
  }, [client, model, panel])
  const [location, setLocation] = useState(rootID)
  const [line, setLine] = useState<{ id: string; n: number }>()
  const [panelModal, setModal] = useState<Modal>()
  const paths = useMemo(
    () => [...model.paths.filter((p) => !p.inferred), ...notes.paths],
    [model, notes],
  )
  const links = useMemo(() => [...model.links, ...notes.links], [model, notes])
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 840 && panel.kind !== 'journey')
  const [full, setFull] = useState(false)
  const camera = useRef<MapApi>(null)
  const { timing, motion, readMs, settingsOpen, openSettings, closeSettings } = useGuideSettings()
  const modal: Modal | undefined = settingsOpen ? { kind: 'settings' } : panelModal
  const count =
    panel.kind === 'journey'
      ? panel.journey.branches[panel.branch].hops.length
      : panel.kind === 'path'
        ? panel.path.steps.length
        : 0
  const small = () => window.innerWidth < 840
  const playback = usePlayback({
    index: 'index' in panel ? panel.index : -1,
    count,
    readMs,
    blocked: !!modal || busy || !!engine?.hasOverlay,
    go(i) {
      if (panel.kind === 'journey') followJourney(panel.journey, i, panel.branch)
      if (panel.kind === 'path') followPath(panel.path, i)
    },
    onPlay() {
      if (small()) setCollapsed(true)
    },
  })
  const [aiMove, moveToEvidence] = useState<{
    id: string
    line?: number
    edge?: StepLink
    from?: string
  }>()
  // The player may collapse the rail or switch to a compact panel. Plan
  // after that layout is committed, including when using instant movement.
  useLayoutEffect(() => {
    if (aiMove) camera.current?.guide(aiMove.id, aiMove.line, aiMove.edge, aiMove.from)
  }, [aiMove])
  const walk = useWalkthrough({
    model,
    blocked: !!modal || busy || !!engine?.hasOverlay || ai.policy === 'off',
    readMs,
    report: error,
    prepare() {
      playback.stop()
      setPanel({ kind: 'explore' })
      setCollapsed(true)
      setFull(false)
    },
    focus(id, n, edge) {
      setSelected(id)
      setLine(n ? { id, n } : undefined)
      moveToEvidence({ id, line: n, edge, from: selected })
    },
  })
  const guide = walk.active ? walk.playback : playback
  const trackMotion = useCallback(
    (moving: boolean) => {
      playback.setMoving(moving)
      walk.playback.setMoving(moving)
    },
    [playback.setMoving, walk.playback.setMoving],
  )
  // A change to the camera's manual handler reinstalls its resize observer.
  // Keep that callback stable as control passes between the two players.
  const manual = useCallback(() => {
    playback.stop()
    walk.stop()
  }, [playback.stop, walk.stop])
  function askAI(target?: Target, question = '') {
    playback.pause()
    walk.stop()
    setFull(false)
    if (window.innerWidth < 1140) setCollapsed(true)
    conversation.open({
      target:
        target ??
        (panel.kind === 'journey'
          ? { journey: panel.journey, branch: panel.branch, step: panel.index }
          : panel.kind === 'wire'
            ? { link: panel.pack.links[0] }
            : panel.kind === 'path'
              ? { path: panel.path.steps }
              : selected
                ? { node: selected, line: line?.id === selected ? line.n : undefined }
                : {}),
      question,
    })
    contextMenu(undefined)
  }
  function closeAssistant() {
    walk.stop()
    conversation.open(undefined)
  }
  function expandExplorer() {
    // On phones the explorer covers the map. Keep it open while the user
    // checks evidence or changes settings, until they choose to resume.
    if (small()) playback.pause()
    setFull(false)
    setCollapsed(false)
  }
  const close = settingsOpen ? closeSettings : () => setModal(undefined)
  function save(n: Notes) {
    setNotes(n)
    if (base.index) return
    try {
      localStorage.setItem(keyFor(base), JSON.stringify(n))
    } catch {
      error('Browser storage is unavailable. These annotations will last until you close this tab.')
    }
  }
  function clear() {
    walk.stop()
    setPanel({ kind: 'explore' })
    setSelected(undefined)
    setLine(undefined)
  }
  function home() {
    clear()
    camera.current?.reset()
    if (small()) setCollapsed(true)
  }
  function inspect(id: string) {
    if (!model.items.has(id)) return
    setSelected(id)
    setPanel({ kind: 'inspect', id })
    if (line?.id !== id) setLine(undefined)
    setCollapsed(false)
    setFull(false)
  }
  function go(id: string, n?: number) {
    walk.stop()
    const entry = model.index?.get(id)
    if (entry?.kind === 'dir' && engine) {
      engine.navigate({ folder: entry.id, all: !entry.included || engine.view.all })
      return
    }
    if (id === rootID) {
      home()
      return
    }
    setSelected(id)
    setLine(n ? { id, n } : undefined)
    if (panel.kind === 'inspect' && panel.id !== id) setPanel({ kind: 'inspect', id })
    if (panel.kind === 'path' && !panel.path.steps.includes(id)) setPanel({ kind: 'explore' })
    camera.current?.go(id, n)
    if (small()) setCollapsed(true)
  }
  useEffect(() => {
    if (!focused) return
    const handle = requestAnimationFrame(() => {
      inspect(fileID(focused))
      go(fileID(focused), initialLine)
    })
    return () => cancelAnimationFrame(handle)
  }, [focused, initialLine])
  function pick(id: string) {
    close()
    inspect(id)
    go(id)
  }
  function read(id: string, n?: number) {
    setModal({ kind: 'source', target: { id, line: n } })
  }
  function locateEvidence(id: string, n: number, edge?: StepLink) {
    setSelected(id)
    setLine({ id, n })
    camera.current?.guide(id, n, edge, selected)
    if (small()) setCollapsed(true)
  }
  const jump: Jump = (journey, index, branch) => {
    walk.stop()
    playback.stop()
    followJourney(journey, index, branch)
  }
  const followJourney: Jump = (journey, index = -1, branch = 0) => {
    const hop = journey.branches[branch].hops[index]
    setPanel({ kind: 'journey', journey, index, branch })
    const ref = hop?.proof[0]
    if (ref) {
      // Only adjacent hops on this branch have a direct journey connection.
      const edge =
        panel.kind === 'journey' &&
        panel.journey === journey &&
        panel.branch === branch &&
        panel.index >= 0 &&
        Math.abs(index - panel.index) === 1
          ? overlay?.links.find((l) => l.journeyStep === Math.max(index, panel.index))
          : undefined
      locateEvidence(fileID(ref.file), ref.line, edge)
    } else {
      setSelected(undefined)
      setLine(undefined)
      camera.current?.guide(rootID, undefined, undefined, selected)
      setCollapsed(false)
      setFull(false)
    }
  }
  function showPath(path: Pathway, index = -1) {
    walk.stop()
    playback.stop()
    followPath(path, index)
  }
  function followPath(path: Pathway, index: number) {
    setPanel({ kind: 'path', path, index })
    setLine(undefined)
    const step = path.steps[index]
    setSelected(step)
    if (step) {
      const edge =
        panel.kind === 'path' &&
        panel.path === path &&
        panel.index >= 0 &&
        Math.abs(index - panel.index) === 1
          ? pathConnection(
              model,
              links,
              path.steps[Math.min(index, panel.index)],
              path.steps[Math.max(index, panel.index)],
            )
          : undefined
      camera.current?.guide(step, undefined, edge, selected)
      if (small()) setCollapsed(true)
    } else camera.current?.guide(rootID, undefined, undefined, selected)
  }
  const openDialog = () => setModal({ kind: 'open' })
  const openHelp = () => setModal({ kind: 'help' })
  const openFinder = () => (engine ? engine.open('files') : setModal({ kind: 'find' }))
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (busy || modal || engine?.hasOverlay || e.defaultPrevented) return
      if ((e.target as Element)?.closest?.('.ai-drawer,.ai-menu') && e.key !== 'Escape') return
      const target = e.target
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      if (target instanceof HTMLSelectElement && e.key !== '[' && e.key !== ']') return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        openFinder()
        return
      }
      if (e.ctrlKey || e.metaKey) return
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault()
        camera.current?.navigate(e.key === 'ArrowRight')
        return
      }
      if (e.altKey) return
      const move = 95
      switch (e.key) {
        case '?':
          openHelp()
          break
        case '/':
          openFinder()
          break
        case 'Escape':
          if (menu) contextMenu(undefined)
          else if (conversation.request) closeAssistant()
          else if (full) setFull(false)
          else if (panel.kind !== 'explore' || selected) clear()
          else if (small()) setCollapsed(true)
          break
        case 'f':
        case 'F':
        case '0':
          home()
          break
        case '+':
        case '=':
          camera.current?.zoom(1.4)
          break
        case '-':
        case '_':
          camera.current?.zoom(1 / 1.4)
          break
        case 'ArrowLeft':
          camera.current?.pan(move, 0)
          break
        case 'ArrowRight':
          camera.current?.pan(-move, 0)
          break
        case 'ArrowUp':
          camera.current?.pan(0, move)
          break
        case 'ArrowDown':
          camera.current?.pan(0, -move)
          break
        case '[':
        case ']':
          if (panel.kind === 'journey') {
            const count = panel.journey.branches[panel.branch].hops.length
            jump(
              panel.journey,
              Math.max(-1, Math.min(count - 1, panel.index + (e.key === '[' ? -1 : 1))),
              panel.branch,
            )
          }
          if (panel.kind === 'path')
            showPath(
              panel.path,
              Math.max(
                -1,
                Math.min(panel.path.steps.length - 1, panel.index + (e.key === '[' ? -1 : 1)),
              ),
            )
          break
        default:
          return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  })
  const choices = [
    { title: 'Orbit Store', load: () => open(demo), active: model.sample },
    {
      title: 'Explore this app',
      load: () => open(selfProject()),
      active: req.title === 'Stack to Source' && req.inputs.some((i) => i.path === 'src/main.tsx'),
    },
    ...recent
      .filter((r) => !r.sample && r.title !== 'Stack to Source')
      .map((r) => ({ title: r.title, load: () => open(r), active: req === r })),
  ]
  const isHidden = full || collapsed
  const sum = useMemo(
    () => [...model.items.values()].filter((s) => s.kind === 'service').length,
    [model],
  )
  const modalLabel =
    modal?.kind === 'github'
      ? 'GitHub repositories'
      : modal?.kind === 'engine'
        ? 'Large repository engine'
        : modal?.kind === 'settings' || modal?.kind === 'ai'
          ? 'Settings'
          : modal?.kind === 'help'
            ? 'Help and shortcuts'
            : modal?.kind === 'open'
              ? 'Open repository'
              : modal?.kind === 'source'
                ? 'Source viewer'
                : modal?.kind === 'newpath'
                  ? 'Feature path'
                  : modal?.kind === 'link'
                    ? 'New connection'
                    : modal?.kind === 'service'
                      ? 'Map service'
                      : 'Search'
  return (
    <div className={'app' + (full ? ' full-map' : '') + (isHidden ? ' rail-hidden' : '')} inert={busy}>
      {!full && (
        <TopBar
          model={model}
          choices={choices}
          onOpen={openDialog}
          onSearch={openFinder}
          onHelp={openHelp}
          onSettings={openSettings}
          onAsk={() => askAI()}
        />
      )}
      {!full && <EngineBar />}
      <div className="app-content">
        {!isHidden && (
          <>
            <div className="small-backdrop" onClick={() => setCollapsed(true)} />
            <Rail
              playback={playback}
              filters={journeyFilters}
              investigate={
                !import.meta.env.DEV && ai.policy !== 'off'
                  ? () => askAI(undefined, gapQuestion)
                  : undefined
              }
              location={location}
              model={model}
              collapse={() => setCollapsed(true)}
              panel={panel}
              inspect={inspect}
              go={go}
              read={read}
              clear={clear}
              selected={selected}
              home={home}
              paths={paths}
              showPath={showPath}
              jump={jump}
              links={links}
              attach={() => {
                playback.pause()
                if (engine) engine.open('files')
                else attach(panel.kind === 'journey' ? panel.journey.id : undefined)
              }}
              newPath={(from, edit) => setModal({ kind: 'newpath', from, edit })}
              removePath={(path) => {
                save({ ...notes, paths: notes.paths.filter((p) => p.id !== path.id) })
                clear()
              }}
              editService={(id) => setModal({ kind: 'service', id })}
              newLink={(from) => setModal({ kind: 'link', from })}
              removeLink={(link) => {
                save({ ...notes, links: notes.links.filter((l) => l !== link) })
                if (panel.kind === 'wire') clear()
              }}
            />
          </>
        )}
        <Stage
          ref={camera}
          moving={guide.moving}
          ask={
            import.meta.env.DEV || ai.policy === 'off'
              ? undefined
              : (x, y, node, n, link) => {
                  playback.pause()
                  walk.playback.pause()
                  contextMenu({ x, y, target: { node, line: n, link } })
                }
          }
          guideOptions={{
            timing,
            motion,
            paused: guide.state === 'paused' || !!modal || !!engine?.hasOverlay,
            onMoving: trackMotion,
            onManual: manual,
          }}
          location={setLocation}
          scene={scene}
          selected={selected}
          activePath={
            walk.active
              ? {
                  id: 'ai',
                  name: 'AI walkthrough',
                  steps: walk.steps.map((s) => s.anchor.node).filter((id) => model.items.has(id)),
                }
              : panel.kind === 'path'
                ? panel.path
                : overlay?.path
          }
          links={overlay?.links ?? links}
          openWire={(pack) => {
            if (panel.kind === 'journey' && pack.links[0].journeyStep !== undefined) {
              jump(panel.journey, pack.links[0].journeyStep, panel.branch)
              return
            }
            setSelected(undefined)
            setPanel({ kind: 'wire', pack })
            setCollapsed(false)
            setFull(false)
          }}
          read={read}
          inspect={inspect}
          line={line}
          choose={go}
          clear={clear}
          collapsed={isHidden}
          expand={expandExplorer}
          full={full}
          toggleFull={() => {
            closeAssistant()
            setFull(!full)
          }}
        />
        {menu && (
          <ActionMenu
            menu={menu}
            model={model}
            extra={ai.provider?.actions ?? []}
            choose={(q) => askAI(menu.target, q)}
            close={() => contextMenu(undefined)}
          />
        )}
        {conversation.request && !full && (
          <Assistant
            project={projectId}
            model={model}
            walk={walk}
            settings={() => setModal({ kind: 'ai' })}
            close={closeAssistant}
            read={(id, n) => {
              if (model.items.has(id)) read(id, n)
              else {
                const step = walk.steps.find(
                  (s) => s.anchor.file && fileID(s.anchor.file) === id && s.anchor.line === n,
                )
                if (step) walk.reveal(step.anchor, true)
              }
            }}
          />
        )}
        {isHidden && !conversation.request && (panel.kind === 'journey' || panel.kind === 'path') && (
          <CompactJourney
            playback={playback}
            view={panel}
            model={model}
            showPath={showPath}
            jump={jump}
            read={read}
            expand={expandExplorer}
          />
        )}
      </div>
      {!full && (
        <footer className="status">
          <div
            className="health"
            title={
              ai.policy === 'review'
                ? 'Remote AI requests require your review'
                : 'Local analysis · No public AI provider requests'
            }
          >
            <i />
            {ai.policy === 'review' ? 'AI · Review required' : 'Local only'}
          </div>
          <i className="v-rule" />
          <div className="stats">
            {sum > 0 && (
              <span>
                <Boxes />
                {sum} {sum === 1 ? 'service' : 'services'}
              </span>
            )}
            <span>
              <FileCode2 />
              {engine
                ? engine.page.rows.length + ' map entries'
                : model.files.size + ' ' + (model.files.size === 1 ? 'file' : 'files')}
            </span>
            <span>
              <Link2 />
              {engine
                ? 'Temporary annotations'
                : links.length + ' ' + (links.length === 1 ? 'reference' : 'references')}
            </span>
          </div>
          {!!model.warnings.length && (
            <button className="warning" onClick={openHelp}>
              <TriangleAlert size={13} />
              {model.warnings.length} notices
            </button>
          )}
          <span className="grow" />
          <div className="status-help">
            <span>
              <Mouse />
              Scroll to zoom
            </span>
            <span>
              <Hand />
              Drag to pan
            </span>
            <span>
              <MousePointer2 />
              Double-click to focus
            </span>
          </div>
          <button className="help-link" title="Controls and shortcuts" onClick={openHelp}>
            <CircleHelp size={15} />
          </button>
        </footer>
      )}
      {modal && (
        <Dialog
          key={modal.kind}
          label={modalLabel}
          close={close}
          wide={modal.kind === 'source'}
          extra={modal.kind === 'ai' ? 'settings ai' : modal.kind}
        >
          {modal.kind === 'github' && <Hub open={open} close={close} />}
          {modal.kind === 'engine' && <EngineLaunch open={open} close={close} />}
          {modal.kind === 'source' && engine && (
            <IndexedReader
              entry={model.index!.get(fileID(model.items.get(modal.target.id)!.file!))!}
              target={modal.target}
              model={model}
              close={close}
              locate={(id, n) => {
                if (panel.kind === 'journey') {
                  playback.stop()
                  locateEvidence(id, n)
                } else {
                  inspect(id)
                  go(id, n)
                }
              }}
            />
          )}
          {modal.kind === 'source' && !engine && (
            <SourceViewer
              target={modal.target}
              model={model}
              onClose={close}
              locate={(id, n) => {
                if (panel.kind === 'journey' && n) {
                  playback.stop()
                  locateEvidence(id, n)
                  return
                }
                inspect(id)
                go(id, n)
              }}
            />
          )}
          {modal.kind === 'find' && <Finder model={model} pick={pick} />}
          {modal.kind === 'open' && (
            <OpenDialog
              github={import.meta.env.DEV ? undefined : () => setModal({ kind: 'github' })}
              large={import.meta.env.DEV ? undefined : () => setModal({ kind: 'engine' })}
              close={close}
              folder={(source) => {
                close()
                choose(source)
              }}
              config={
                engine
                  ? undefined
                  : () => {
                      close()
                      attach()
                    }
              }
              demo={() => {
                close()
                open(demo)
              }}
              self={() => {
                close()
                open(selfProject())
              }}
              server={
                hasServer
                  ? () => {
                      close()
                      open(serverProject())
                    }
                  : undefined
              }
            />
          )}
          {(modal.kind === 'settings' || modal.kind === 'ai') && (
            <SettingsDialog close={close} project={projectId} initialAI={modal.kind === 'ai'} />
          )}
          {modal.kind === 'help' && <Help close={close} model={model} />}
          {modal.kind === 'newpath' && (
            <CreatePath
              model={model}
              start={modal.from}
              existing={modal.edit}
              close={close}
              save={(p) => {
                save({ ...notes, paths: [...notes.paths.filter((x) => x.id !== p.id), p] })
                close()
                showPath(p)
              }}
            />
          )}
          {modal.kind === 'service' && (
            <EditService
              close={close}
              original={base.items.get(modal.id)!}
              note={notes.services.find((s) => s.id === modal.id)}
              save={(note) => {
                const others = notes.services.filter((s) => s.id !== modal.id)
                save({ ...notes, services: note ? [...others, note] : others })
                close()
                inspect(modal.id)
              }}
            />
          )}
          {modal.kind === 'link' && (
            <CreateLink
              model={model}
              from={modal.from}
              close={close}
              save={(l) => {
                save({ ...notes, links: [...notes.links, l] })
                close()
                inspect(l.from)
              }}
            />
          )}
        </Dialog>
      )}
    </div>
  )
}
type ProjectSource =
  | Promise<BuildRequest | EngineRequest | null>
  | BuildRequest
  | EngineRequest
  | ((options: ReadOptions) => Promise<BuildRequest>)

// Show the most recent count once per frame, even if the next read stalls.
async function readProject(
  source: ProjectSource,
  signal: AbortSignal,
  show: (state: ReadProgress) => void,
) {
  if (typeof source !== 'function') return source
  let frame = 0
  let latest: ReadProgress
  try {
    return await source({
      signal,
      report(state) {
        latest = state
        if (!frame)
          frame = requestAnimationFrame(() => {
            frame = 0
            if (!signal.aborted) show(latest)
          })
      },
    })
  } finally {
    cancelAnimationFrame(frame)
  }
}

function ImportStatus({ progress }: { progress: string | ReadProgress }) {
  const title =
    typeof progress === 'string'
      ? progress
      : progress.stage === 'scan'
        ? 'Scanning folders'
        : progress.stage === 'filter'
          ? 'Checking selected files'
          : 'Reading source files'
  return (
    <>
      <span>
        <LoaderCircle size={17} />
        {title}
      </span>
      {typeof progress !== 'string' &&
        (progress.stage === 'scan' ? (
          <small>
            {progress.found.toLocaleString()} files found · {progress.skipped.toLocaleString()} folders
            skipped
          </small>
        ) : (
          <>
            <progress aria-label={title} value={progress.done} max={progress.total} />
            <small>
              {progress.done.toLocaleString()} of {progress.total.toLocaleString()} files checked
            </small>
          </>
        ))}
    </>
  )
}

function App() {
  const [project, setProject] = useState<Project>()
  const [recent, setRecent] = useState<BuildRequest[]>([])
  const [hasServer, setHasServer] = useState(false)
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState<string | ReadProgress>('Preparing map')
  const directory = useRef<HTMLInputElement>(null),
    config = useRef<HTMLInputElement>(null)
  const job = useRef<AbortController | null>(null)
  const activeEngine = useRef<EngineClient | undefined>(undefined)
  const counter = useRef(0)
  const resume = useRef<string | undefined>(undefined)
  const load = useCallback(async (source: ProjectSource, resumeJourney?: string, forget = false) => {
    job.current?.abort()
    const controller = new AbortController()
    job.current = controller
    const { signal } = controller
    setMessage('')
    setProgress('Reading source files')
    try {
      const req = (await readProject(source, signal, setProgress)) ?? demo
      if (signal.aborted) return
      if ('engine' in req) {
        setProgress('Opening local index')
        if (activeEngine.current) {
          const prior = activeEngine.current
          activeEngine.current = undefined
          setProject(undefined)
          await prior.close(
            forget,
            !!req.restart && !!req.snapshot && req.snapshot.ticket === prior.config.snapshot?.ticket,
          )
        }
        const engine = await new EngineClient(req).connect()
        if (signal.aborted) {
          await engine.close()
          return
        }
        activeEngine.current = engine
        const model = projectMap(
          req.title,
          {
            rows: [],
            crumbs: [],
            symbols: [],
            edges: [],
            offset: 0,
            pageSize: 120,
            more: false,
            clipped: false,
          },
          {},
        )
        setProject({ engine, model, req: { title: req.title, inputs: [] }, key: ++counter.current })
        return
      }
      setProgress('Mapping ' + req.inputs.length.toLocaleString() + ' files')
      const model = await analyze(req, controller.signal)
      if (controller.signal.aborted) return
      void activeEngine.current?.close().catch(() => {})
      activeEngine.current = undefined
      setProject({ model, req, key: ++counter.current, resumeJourney })
      setRecent((old) => [req, ...old.filter((r) => r.title !== req.title)].slice(0, 5))
    } catch (err) {
      if (!controller.signal.aborted && !(err instanceof DOMException && err.name === 'AbortError'))
        setMessage(err instanceof Error ? err.message : 'Could not load project.')
    } finally {
      if (!controller.signal.aborted) setProgress('')
    }
  }, [])
  useEffect(() => {
    const boot = serverProject().then((r) => {
      setHasServer(!!r)
      return r
    })
    load(boot)
    return () => job.current?.abort()
  }, [load])
  const cancelImport = useCallback(() => {
    job.current?.abort()
    setProgress('')
  }, [])
  const busy = !!progress && !!project
  useEffect(() => {
    if (!busy) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancelImport()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [busy, cancelImport])
  const choose = (source: FolderChoice) => {
    if (source === 'standard') {
      directory.current?.click()
      return
    }
    load(async (options) => {
      const root = await (source === 'picker' ? pickDirectory() : droppedFolder(source))
      return readBrowserDirectory(root, options)
    })
  }
  const processFiles = (e: ChangeEvent<HTMLInputElement>, extras: boolean) => {
    const input = e.currentTarget
    const files = input.files
    if (!files?.length) {
      setMessage('The browser returned no files. Try dropping a folder into Open repository.')
      return
    }
    // The browser owns this list. Iterate it in chunks instead of duplicating
    // every File object before we can paint the first progress update.
    load(
      async (options) => {
        const result = await readBrowserFiles(files, extras, options)
        if (!extras || !project) return result
        const prev = project.req
        const combined = new Map(prev.inputs.map((i) => [i.path, i]))
        for (const f of result.inputs) combined.set(f.path, f)
        const encoder = new TextEncoder()
        const bytes = [...combined.values()].reduce((n, f) => n + encoder.encode(f.text).byteLength, 0)
        if (combined.size > MAX_COUNT || bytes > MAX_TOTAL)
          throw Error(
            'These files would exceed the map limit of 3,500 files or 24 MiB. Choose fewer files.',
          )
        return {
          ...prev,
          noteKey: keyFor(project.model),
          inputs: [...combined.values()],
          warnings: [...(prev.warnings || []), ...(result.warnings || [])],
        }
      },
      extras ? resume.current : undefined,
    ).finally(() => {
      if (input.files === files) input.value = ''
    })
  }
  const workspace = (shown: Project) => (
    <Workspace
      key={shown.key}
      project={shown}
      open={load}
      choose={choose}
      attach={(id) => {
        resume.current = id
        config.current?.click()
      }}
      hasServer={hasServer}
      busy={!!progress}
      recent={recent}
      error={setMessage}
    />
  )
  return (
    <>
      <input
        type="file"
        hidden
        multiple
        aria-label="Select repository folder"
        ref={(el) => {
          directory.current = el
          el?.setAttribute('webkitdirectory', '')
        }}
        onChange={(e) => processFiles(e, false)}
      />
      <input
        type="file"
        hidden
        multiple
        aria-label="Select service files"
        ref={config}
        onChange={(e) => processFiles(e, true)}
      />
      {project && (
        <AssistantSession key={project.key}>
          {project.engine ? (
            <Session
              key={project.key}
              client={project.engine}
              report={setMessage}
              restart={(options, forget) =>
                load({ ...project.engine!.config, options, restart: true }, undefined, forget)
              }
              leave={() => void load(demo)}
            >
              {(scene) =>
                workspace({
                  ...project,
                  model: scene.model,
                  key: scene.key,
                  resumeJourney: scene.page.journey?.id,
                })
              }
            </Session>
          ) : (
            workspace(project)
          )}
        </AssistantSession>
      )}
      {progress && (
        <div className="loading" role="status">
          <img src="/stack-to-source.svg" alt="Stack to Source" />
          <ImportStatus progress={progress} />
          {project && (
            <button className="btn" onClick={cancelImport}>
              Cancel
            </button>
          )}
        </div>
      )}
      {message && (
        <div className="toast panel" role="alert">
          <TriangleAlert size={18} />
          <span>{message}</span>
          {project ? (
            <button className="icon-btn" onClick={() => setMessage('')} aria-label="Dismiss">
              <X size={15} />
            </button>
          ) : (
            <button className="btn" onClick={() => load(demo)}>
              Open demo
            </button>
          )}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <AppearanceProvider>
    <GuideSettingsProvider>
      <App />
    </GuideSettingsProvider>
  </AppearanceProvider>,
)
