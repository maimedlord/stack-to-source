import {
  useEffect,
  useRef,
  useState,
  useMemo,
  useImperativeHandle,
  useLayoutEffect,
  type Ref,
  type MouseEvent,
} from 'react'
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Fullscreen,
  Layers,
  Maximize,
  Minimize,
  Minus,
  Network,
  PanelLeftOpen,
  Plus,
  Scan,
  ZoomIn,
} from 'lucide-react'
import { ancestors, type Link, type Pathway, fileID } from '../model'
import { type Scene, type Rect, world, transform, sheet, blockRect } from './layout'
import { useCamera, type Controller, type GuideOptions } from './useCamera'
import { isOpen, Nodes, relationTargets } from './Nodes'
import { Wires, type WireOptions, type WirePack } from './Wires'
import { MiniMap } from './MiniMap'

export type MapApi = {
  go: Controller['go']
  guide: Controller['guide']
  reset: Controller['reset']
  zoom: Controller['zoom']
  navigate: Controller['navigate']
  pan: Controller['pan']
}
type StageProps = {
  scene: Scene
  guideOptions: GuideOptions
  moving: boolean
  ref: Ref<MapApi>
  selected?: string
  activePath?: Pathway
  links: Link[]
  choose: (id: string) => void
  inspect: (id: string) => void
  read: (id: string, n?: number) => void
  clear: () => void
  openWire: (pack: WirePack) => void
  ask?: (x: number, y: number, id?: string, line?: number, link?: Link) => void
  line?: { id: string; n: number }
  collapsed: boolean
  expand: () => void
  full: boolean
  toggleFull: () => void
  location: (id: string) => void
}
function breadcrumbs(scene: Scene, camera: Controller) {
  const { view, size } = camera
  const p = world(view, { x: size.w / 2, y: size.h / 2 })
  const inBounds = (b: Rect) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h
  const result = [scene.root.id]
  let current = scene.root
  while (current.children.length) {
    const child = current.children.find((c) => inBounds(c.box))
    if (!child) break
    const b = transform(child.box, view)
    if (b.w < size.w * 0.56 && b.h < size.h * 0.76) break
    if (camera.scale < 1.19) break
    result.push(child.id)
    current = child
    if (!isOpen(child, b, scene.model)) break
  }
  const item = scene.model.items.get(current.id)!
  if (item.kind === 'file' && item.children.length) {
    const rect = transform(current.box, view)
    if (rect.w >= 365 && rect.h >= 110) {
      const parts = sheet(scene.model, item, current.box)
      const match = parts.blocks.find((b) => inBounds(blockRect(current.box, parts, b.index)))
      if (match?.symbol) result.push(match.symbol)
    }
  }
  return result
}
const initOpts: WireOptions = { mode: 'all', labels: true, motion: true }
function WireMenu({ opts, setOpts }: { opts: WireOptions; setOpts: (o: WireOptions) => void }) {
  const [show, setShow] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!show) return
    const outside = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setShow(false)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShow(false)
        e.stopPropagation()
      }
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [show])
  return (
    <div className="wire-control" ref={wrap}>
      <button
        className={'panel connection-btn' + (show ? ' open' : '')}
        aria-expanded={show}
        aria-label="Connections"
        onClick={() => setShow(!show)}
      >
        <Network size={15} />
        <span>
          {opts.mode === 'all'
            ? 'Connections'
            : opts.mode === 'none'
              ? 'Links hidden'
              : 'Selected links'}
        </span>
        <ChevronDown size={13} />
      </button>
      {show && (
        <div className="popover panel">
          <div className="section-label">Show connections</div>
          {(['all', 'selection', 'none'] as const).map((mode, i) => (
            <button
              key={mode}
              onClick={() => {
                setOpts({ ...opts, mode })
                setShow(false)
              }}
            >
              {['All', 'Selection only', 'None'][i]}
              {opts.mode === mode && <Check size={15} />}
            </button>
          ))}
          <hr />
          {(['labels', 'motion'] as const).map((key, i) => (
            <button
              key={key}
              role="switch"
              aria-checked={opts[key]}
              onClick={() => setOpts({ ...opts, [key]: !opts[key] })}
            >
              {['Labels', 'Flow animation'][i]}
              <i className={'toggle ' + (opts[key] ? 'checked' : '')} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
export function Stage(props: StageProps) {
  const { scene, links, activePath, selected } = props
  const camera = useCamera(scene, props.guideOptions)
  const { cancelGuide } = camera
  useLayoutEffect(() => {
    if (!activePath) cancelGuide()
  }, [activePath, cancelGuide])
  const { size, view, elem, scale } = camera
  useImperativeHandle(
    props.ref,
    () => ({
      go: camera.go,
      guide: camera.guide,
      zoom: camera.zoom,
      navigate: camera.navigate,
      pan: camera.pan,
      reset: camera.reset,
    }),
    [camera],
  )
  const [opts, setOpts] = useState(initOpts)
  const emphasis = useMemo(() => {
    if (!activePath) return
    const ids = new Set<string>()
    for (const step of activePath.steps) for (const a of ancestors(scene.model, step)) ids.add(a.id)
    return ids
  }, [scene, activePath])
  const adjacent = useMemo(() => relationTargets(scene.model, selected, links), [scene, selected, links])
  const crumb = breadcrumbs(scene, camera)
  const here = crumb.at(-1)!
  useEffect(() => {
    props.location(here)
  }, [here, props.location])
  const gap = 23 * 2 ** (Math.log2(view.z) % 1)
  const dots = gap < 19 ? gap * 2 : gap > 38 ? gap / 2 : gap
  const pct = scale * 100
  const text =
    pct > 9999
      ? (pct / 100).toLocaleString('en', { maximumFractionDigits: pct > 1e5 ? 0 : 1 }) + '×'
      : Math.round(pct) + '%'
  const click = (e: MouseEvent<HTMLElement>, dbl = false) => {
    const target = e.target as Element
    if (target.closest('[data-hud]') || camera.moved.current) return
    const node = target.closest<HTMLElement>('[data-node]')
    if (!node) {
      if (!dbl) props.clear()
      return
    }
    const id = node.dataset.node!
    if (!dbl) {
      props.inspect(id)
      return
    }
    const n = target.closest<HTMLElement>('[data-line]')?.dataset.line
    const item = scene.model.items.get(id)!
    if (n && item.file) {
      props.read(item.kind === 'file' ? id : fileID(item.file), Number(n))
      return
    }
    props.choose(id)
  }
  return (
    <main
      className={'stage' + (camera.dragging ? ' dragging' : '')}
      ref={elem}
      aria-label="Interactive system map"
      aria-busy={props.moving && !props.guideOptions.paused}
      tabIndex={0}
      onPointerDown={camera.down}
      onPointerMove={camera.move}
      onPointerUp={camera.up}
      onPointerCancel={camera.up}
      onPointerLeave={(e) => {
        if (e.buttons === 0) camera.up(e)
      }}
      onClick={(e) => click(e)}
      onDoubleClick={(e) => click(e, true)}
      onContextMenu={(e) => {
        const target = e.target as Element
        if (!props.ask || target.closest('[data-hud]')) return
        e.preventDefault()
        const id = target.closest<HTMLElement>('[data-node]')?.dataset.node
        const line = target.closest<HTMLElement>('[data-line]')?.dataset.line
        props.ask(e.clientX, e.clientY, id, line ? Number(line) : undefined)
      }}
      onKeyDown={(e) => {
        const node = (e.target as Element).closest<HTMLElement>('[data-node]')
        if (!node || (e.target as Element).closest('[data-hud]')) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          props.inspect(node.dataset.node!)
          if (e.key === 'Enter') props.choose(node.dataset.node!)
        }
      }}
    >
      <div
        className="dot-grid"
        style={{
          backgroundSize: dots + 'px ' + dots + 'px',
          backgroundPosition: (view.x % dots) + 'px ' + (view.y % dots) + 'px',
        }}
      />
      {size.w > 1 && (
        <>
          <div className="plane">
            <Nodes
              scene={scene}
              size={size}
              view={view}
              selected={selected}
              emphasis={emphasis}
              related={adjacent}
              openSource={props.read}
              focusedLine={props.line}
              fileHold={camera.fileHold}
            />
          </div>
          {camera.fileHold ? (
            <div className="held-path" data-file={camera.fileHold} dir="ltr">
              <span>{scene.model.items.get(camera.fileHold)?.file}</span>
            </div>
          ) : (
            <Wires
              scene={scene}
              view={view}
              size={size}
              links={links}
              selected={!activePath ? selected : undefined}
              emphasis={emphasis}
              opts={opts}
              cue={camera.cue}
              open={props.openWire}
              ask={props.ask ? (x, y, link) => props.ask!(x, y, undefined, undefined, link) : undefined}
            />
          )}
        </>
      )}
      <div className="stage-top" data-hud="">
        <div className="nav-hud">
          {props.collapsed && (
            <button
              className="icon-btn"
              title="Show explorer"
              aria-label="Show explorer"
              onClick={props.expand}
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <button
            className="icon-btn"
            title="Previous view (Alt+Left)"
            aria-label="Previous view"
            disabled={!camera.nav.back}
            onClick={() => camera.navigate(false)}
          >
            <ArrowLeft size={16} />
          </button>
          <button
            className="icon-btn"
            title="Next view (Alt+Right)"
            aria-label="Next view"
            disabled={!camera.nav.next}
            onClick={() => camera.navigate(true)}
          >
            <ArrowRight size={16} />
          </button>
          <i className="v-rule" />
          <nav className="breadcrumbs" aria-label="Map location">
            {crumb.map((k, i) => (
              <span
                key={k}
                className={i < crumb.length - (size.w > 965 ? 4 : 3) && i > 0 ? 'cr-trim' : ''}
              >
                {i > 0 && <ChevronRight size={13} />}
                <button
                  onClick={() => props.choose(k)}
                  title={i === 0 ? 'System map' : scene.model.items.get(k)!.name}
                >
                  {i === 0 ? (
                    <>
                      <Layers size={15} />
                      <span>System map</span>
                    </>
                  ) : (
                    scene.model.items.get(k)!.name
                  )}
                </button>
              </span>
            ))}
          </nav>
        </div>
        <div className="stage-tools">
          <WireMenu opts={opts} setOpts={setOpts} />
          <button
            className="panel square"
            onClick={props.toggleFull}
            aria-label={props.full ? 'Exit focus mode' : 'Focus mode'}
            title={props.full ? 'Exit focus mode (Esc)' : 'Focus mode'}
          >
            {props.full ? <Minimize size={16} /> : <Maximize size={16} />}
          </button>
        </div>
      </div>
      <div className="zoom-bar panel" data-hud="">
        <button
          className="icon-btn"
          title="Zoom out (−)"
          aria-label="Zoom out"
          onClick={() => camera.zoom(1 / 1.4)}
        >
          <Minus size={16} />
        </button>
        <button
          className="percent"
          title="Return to 100%"
          aria-label="Reset zoom"
          onClick={() => camera.reset()}
        >
          {text}
        </button>
        <button
          className="icon-btn"
          title="Zoom in (+)"
          aria-label="Zoom in"
          onClick={() => camera.zoom(1.4)}
        >
          <Plus size={16} />
        </button>
        <i className="v-rule" />
        <button
          className="icon-btn"
          title="Fit system (F)"
          aria-label="Fit system"
          onClick={() => {
            props.clear()
            camera.reset()
          }}
        >
          <Scan size={17} />
        </button>
      </div>
      {size.w > 540 && <MiniMap scene={scene} camera={camera} />}
      {scale < 0.47 && (
        <button data-hud="" className="recenter panel" onClick={camera.reset}>
          <ZoomIn size={14} />
          Fit system
        </button>
      )}
      {scale > 1.1 &&
        !scene.root.children.some((c) => {
          const b = transform(c.box, view)
          return b.x + b.w > 0 && b.x < size.w && b.y + b.h > 0 && b.y < size.h
        }) && (
          <button data-hud="" className="recenter panel" onClick={camera.reset}>
            <Fullscreen size={15} />
            Return to map
          </button>
        )}
      {selected && !activePath && scale > 1.1 && (
        <div className="focused-hint" data-hud="">
          <button className="panel" onClick={() => props.inspect(selected)}>
            <span>{scene.model.items.get(selected)?.name}</span>
            {props.line && <span> · L{props.line.n}</span>}
          </button>
        </div>
      )}
    </main>
  )
}
