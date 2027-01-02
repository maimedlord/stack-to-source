import { type Item, type Link, ancestors, contains } from '../model'
import {
  type Scene,
  type Camera,
  type Size,
  type Rect,
  type Point,
  bounds,
  middle,
  transform,
  clamp,
} from './layout'
import { colors } from '../ui/icons'
import { isOpen } from './Nodes'
import { smooth, type ConnectionCue } from './guided'

export type WireMode = 'all' | 'selection' | 'none'
export type WireOptions = { mode: WireMode; labels: boolean; motion: boolean }
export type WirePack = { from: string; to: string; links: Link[]; name: string }
type Route = { start: Point; end: Point; d: string; label: Point; arrow: number; length: number }

function anchors(a: Rect, b: Rect): Route {
  const A = middle(a),
    B = middle(b)
  const dx = B.x - A.x,
    dy = B.y - A.y
  const gapX = Math.abs(dx) - (a.w + b.w) / 2,
    gapY = Math.abs(dy) - (a.h + b.h) / 2
  if (gapX >= -1 && (gapX >= gapY || Math.abs(dx) > Math.abs(dy) * 0.82)) {
    const dir = dx > 0 ? 1 : -1
    const start = { x: A.x + (dir * a.w) / 2, y: A.y + clamp(dy * 0.27, -a.h * 0.27, a.h * 0.27) }
    const end = { x: B.x - (dir * b.w) / 2, y: B.y - clamp(dy * 0.74, -b.h * 0.32, b.h * 0.32) }
    const mx = (start.x + end.x) / 2,
      my = (start.y + end.y) / 2
    return {
      start,
      end,
      d: `M${start.x} ${start.y} C${mx} ${start.y} ${mx} ${end.y} ${end.x} ${end.y}`,
      label: { x: mx, y: my },
      arrow: dir > 0 ? 0 : 180,
      length: gapX,
    }
  }
  const dir = dy > 0 ? 1 : -1
  const start = { x: A.x + clamp(dx * 0.25, -a.w * 0.26, a.w * 0.26), y: A.y + (dir * a.h) / 2 }
  const end = { x: B.x - clamp(dx * 0.25, -b.w * 0.26, b.w * 0.26), y: B.y - (dir * b.h) / 2 }
  const mx = (start.x + end.x) / 2,
    my = (start.y + end.y) / 2
  // Use the side gutter when neighboring rows leave too little vertical space.
  if (
    (gapY < 33 || Math.abs(dx) < Math.min(a.w, b.w) * 0.08) &&
    Math.abs(dx) < Math.min(a.w, b.w) * 0.48 &&
    a.w > 155 &&
    b.w > 155 &&
    (gapY < 35 || a.w > 375)
  ) {
    start.x = a.x + a.w
    start.y = A.y
    end.x = b.x + b.w
    end.y = B.y
    const x = Math.max(start.x, end.x) + clamp(Math.abs(dy) * 0.27, 12, 44)
    return {
      start,
      end,
      d: `M${start.x} ${start.y} C${x} ${start.y} ${x} ${end.y} ${end.x} ${end.y}`,
      label: { x, y: my },
      arrow: 180,
      length: 0,
    }
  }
  return {
    start,
    end,
    d: `M${start.x} ${start.y} C${start.x} ${my} ${end.x} ${my} ${end.x} ${end.y}`,
    label: { x: mx, y: my },
    arrow: dir > 0 ? 90 : -90,
    length: gapY * 1.2,
  }
}

function semanticEndpoint(scene: Scene, view: Camera, id: string) {
  const chain = ancestors(scene.model, id).slice(1)
  let last = chain[0]
  for (let i = 1; i < chain.length; i++) {
    const tile = scene.tiles.get(last.id)
    if (!tile) break
    const rect = transform(tile.box, view)
    if (last.kind === 'file') {
      if (rect.w > 364 && rect.h >= 106) last = chain[i]
      break
    }
    const spread = last.kind === 'service' ? 485 : 530
    if (!isOpen(tile, rect, scene.model) || rect.w < spread || rect.h < 260) break
    last = chain[i]
  }
  return last
}

const linkCount = (links: Link[]) => links.reduce((total, link) => total + (link.weight ?? 1), 0)
function wireName(a: Item, b: Item, links: Link[], sample: boolean) {
  if (links[0]?.journeyStep !== undefined) return links[0].label
  if (sample && a.kind === 'service' && b.kind === 'service') {
    if (a.role === 'gateway') return b.role === 'web' ? 'HTTP' : '/api'
    if (b.role === 'postgres') return 'SQL'
    if (b.role === 'redis') return 'RESP'
    if (a.role === 'web') return 'REST'
  }
  if (linkCount(links) > 1) return linkCount(links) + ' links'
  const l = links[0]
  return l.label.length < 23 ? l.label : l.kind
}
export function collectWires(
  scene: Scene,
  v: Camera,
  links: Link[],
  selection?: string,
  emphasis?: Set<string>,
) {
  const { model } = scene
  const endpoints = new Map<string, Item>()
  const resolve = (id: string) => {
    if (!endpoints.has(id)) endpoints.set(id, semanticEndpoint(scene, v, id))
    return endpoints.get(id)!
  }
  const pairs = new Map<string, WirePack>()
  for (const link of links) {
    if (selection && !contains(model, selection, link.from) && !contains(model, selection, link.to))
      continue
    if (emphasis && (!emphasis.has(link.from) || !emphasis.has(link.to))) continue
    const from = resolve(link.from),
      to = resolve(link.to)
    if (
      !from ||
      !to ||
      from === to ||
      contains(model, from.id, to.id) ||
      contains(model, to.id, from.id)
    )
      continue
    const key = from.id + '\0' + to.id
    if (!pairs.has(key)) pairs.set(key, { from: from.id, to: to.id, links: [], name: '' })
    pairs.get(key)!.links.push(link)
  }
  for (const group of pairs.values())
    group.name = wireName(
      model.items.get(group.from)!,
      model.items.get(group.to)!,
      group.links,
      model.sample,
    )
  return [...pairs.values()]
}

// A label between adjacent tiles can hide both the line and the arrowhead.
// In a tight gap, take the line around the pair and put its label on the bend.
function guidedRoute(a: Rect, b: Rect, width: number, size: Size): Route {
  const r = anchors(a, b)
  const A = middle(a),
    B = middle(b)
  const across = Math.abs(A.x - B.x) >= (a.w + b.w) / 2 - 1
  if (r.length >= (across ? width + 24 : 52)) return r
  if (across) {
    const top = Math.min(a.y, b.y)
    // The label extends 45px above the tiles. Keep it below the compact
    // playback controls even when the two tiles differ greatly in height.
    const above = top > (size.w < 550 ? 156 : 100)
    const start = { x: A.x, y: a.y + (above ? 0 : a.h) }
    const end = { x: B.x, y: b.y + (above ? 0 : b.h) }
    const y = above ? top - 32 : Math.max(start.y, end.y) + 32
    const bend = (8 * y - start.y - end.y) / 6
    return {
      start,
      end,
      length: 0,
      arrow: above ? 90 : -90,
      d: `M${start.x} ${start.y} C${start.x} ${bend} ${end.x} ${bend} ${end.x} ${end.y}`,
      label: { x: (A.x + B.x) / 2, y },
    }
  }
  const start = { x: a.x + a.w, y: A.y }
  const end = { x: b.x + b.w, y: B.y }
  const x = Math.min(size.w - width / 2 - 8, Math.max(start.x, end.x) + width / 2 + 11)
  const bend = (8 * x - start.x - end.x) / 6
  return {
    start,
    end,
    length: 0,
    arrow: 180,
    d: `M${start.x} ${start.y} C${bend} ${start.y} ${bend} ${end.y} ${end.x} ${end.y}`,
    label: { x, y: (A.y + B.y) / 2 },
  }
}

function HighlightedConnection({
  scene,
  view,
  size,
  cue,
  opts,
}: {
  scene: Scene
  view: Camera
  size: Size
  cue: ConnectionCue
  opts: WireOptions
}) {
  const a = transform(bounds(scene, cue.from), view)
  const b = transform(bounds(scene, cue.to), view)
  const source = scene.model.items.get(cue.from)!.name
  const destination = scene.model.items.get(cue.to)!.name
  const label = cue.label.length > 22 ? cue.label.slice(0, 21) + '…' : cue.label
  const width = 22 + label.length * 7.25
  const r = guidedRoute(a, b, width, size)
  const box = (p: Rect) => `M${p.x} ${p.y}h${p.w}v${p.h}h-${p.w}Z`
  const ink = cue.orderOnly ? 'var(--connection, #b0caff)' : 'var(--connection, #77f4d0)'
  const travel = smooth(clamp((cue.progress - 0.09) / 0.82, 0, 1))
  return (
    <g
      className="guided-connection"
      role="img"
      aria-label={source + ' → ' + destination + ' · ' + cue.label}
      color={ink}
    >
      <path
        d={box({ x: 0, y: 0, ...size }) + box(a) + box(b)}
        fillRule="evenodd"
        fill="var(--map-dim, #030910)"
        fillOpacity=".58"
      />
      {[a, b].map((rect, i) => (
        <rect
          key={i}
          x={rect.x}
          y={rect.y}
          width={rect.w}
          height={rect.h}
          rx={Math.min(rect.h / 5, rect.w / 18, 14)}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
      ))}
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={r.d} stroke="currentColor" strokeOpacity=".16" strokeWidth="10" />
        <path
          d={r.d}
          stroke="currentColor"
          strokeWidth="3.2"
          strokeDasharray={cue.orderOnly ? '4 6' : undefined}
        />
        {opts.motion && !cue.orderOnly && (
          <path
            d={r.d}
            pathLength="100"
            stroke="var(--bright, #fff)"
            strokeWidth="5"
            strokeDasharray="12 100"
            strokeDashoffset={-88 * travel}
          />
        )}
        <circle
          cx={r.start.x}
          cy={r.start.y}
          r="4.8"
          fill="var(--map-label, #101923)"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <path
          transform={`translate(${r.end.x} ${r.end.y}) rotate(${r.arrow})`}
          d="M-9 -5 L-1 0 L-9 5"
          stroke="currentColor"
          strokeWidth="3.2"
        />
      </g>
      {opts.labels && (
        <g
          transform={`translate(${clamp(r.label.x, width / 2 + 8, size.w - width / 2 - 8)} ${r.label.y})`}
        >
          <rect x={-width / 2} y="-13" width={width} height="26" rx="7" fill="currentColor" />
          <text className="guided-label" y="4" textAnchor="middle" fill="var(--on-connection, #0a2521)">
            {label}
          </text>
        </g>
      )}
    </g>
  )
}

export function Wires({
  scene,
  view,
  size,
  links,
  selected,
  emphasis,
  opts,
  cue,
  open,
  ask,
}: {
  scene: Scene
  view: Camera
  size: Size
  links: Link[]
  selected?: string
  emphasis?: Set<string>
  opts: WireOptions
  cue?: ConnectionCue
  open: (pack: WirePack) => void
  ask?: (x: number, y: number, link: Link) => void
}) {
  if (opts.mode === 'none' || (opts.mode === 'selection' && !selected && !emphasis)) return null
  const groups = collectWires(scene, view, links, selected, emphasis)
  const strength = cue ? smooth(Math.min(1, cue.progress * 5, (1 - cue.progress) * 5)) : 0
  const placed: Rect[] = []
  const dense = groups.length > 7 && !selected && !emphasis
  let drawn = 0
  return (
    <svg className="wires" width={size.w} height={size.h} aria-label="Connections">
      {groups
        .sort((a, b) => linkCount(b.links) - linkCount(a.links))
        .map((group) => {
          if (drawn >= (selected || emphasis ? 24 : 8)) return null
          const key = group.from + '→' + group.to
          const a = transform(bounds(scene, group.from), view),
            b = transform(bounds(scene, group.to), view)
          if (
            Math.max(a.x + a.w, b.x + b.w) < -80 ||
            Math.min(a.x, b.x) > size.w + 80 ||
            Math.max(a.y + a.h, b.y + b.h) < -80 ||
            Math.min(a.y, b.y) > size.h + 80
          )
            return null
          const r = anchors(a, b)
          const inside = (q: Rect) => q.x < 0 && q.y < 0 && q.x + q.w > size.w && q.y + q.h > size.h
          if (inside(a) || inside(b)) return null
          if (
            dense &&
            linkCount(group.links) <= 1 &&
            (a.h < 22 ||
              b.h < 22 ||
              Math.hypot(r.end.x - r.start.x, r.end.y - r.start.y) > size.w * 0.43)
          )
            return null
          if (Math.hypot(r.end.x - r.start.x, r.end.y - r.start.y) < 6) return null
          const from = scene.model.items.get(group.from)!,
            to = scene.model.items.get(group.to)!
          const broad = from.kind === 'service' && to.kind === 'service'
          const role =
            to.role === 'redis' || to.role === 'postgres' || to.role === 'queue' ? to.role : from.role
          const color = emphasis ? 'var(--connection, #62e2be)' : colors[role]
          const opacity = broad || selected || emphasis ? 1 : dense ? 0.55 : 0.76
          const w = group.name.length * 6.9 + 19
          const box = { x: r.label.x - w / 2, y: r.label.y - 10, w, h: 20 }
          const showLabel =
            opts.labels &&
            !dense &&
            r.length > w + 6 &&
            (broad || groups.length <= 4 || selected || emphasis) &&
            !placed.some(
              (o) =>
                box.x + box.w + 4 > o.x &&
                box.x < o.x + o.w + 4 &&
                box.y + box.h + 4 > o.y &&
                box.y < o.y + o.h + 4,
            )
          if (showLabel) placed.push(box)
          drawn++
          const detailed = !!(selected || emphasis)
          const weight = broad || detailed ? 1.75 : 1.25
          const radius = broad ? 3.7 : 2.7
          return (
            <g
              className="wire"
              key={key}
              onContextMenu={(e) => {
                if (ask) {
                  e.preventDefault()
                  e.stopPropagation()
                  ask(e.clientX, e.clientY, group.links[0])
                }
              }}
              opacity={opacity * (1 - strength)}
              style={{ color }}
            >
              <g className="wire-ink" fill="none" stroke="currentColor">
                <path d={r.d} strokeWidth={weight} strokeOpacity={detailed ? 0.99 : 0.75} />
                {opts.motion && broad && (
                  <path
                    d={r.d}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    pathLength="100"
                    strokeDasharray="5 95"
                    className="pulse"
                  />
                )}
                <circle
                  cx={r.start.x}
                  cy={r.start.y}
                  r={radius}
                  strokeWidth={1.8}
                  fill="var(--map-label, #12161d)"
                />
                <g transform={`translate(${r.end.x} ${r.end.y}) rotate(${r.arrow})`}>
                  <path
                    d={broad ? 'M-8 -4 L-1 0 L-8 4' : 'M-6 -3 L-1 0 L-6 3'}
                    strokeWidth={weight}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              </g>
              <path
                d={r.d}
                fill="none"
                stroke="transparent"
                strokeWidth="13"
                data-hud=""
                className="wire-hit"
                onClick={() => open(group)}
              >
                <title>
                  {from.name} → {to.name} · {linkCount(group.links)} references
                </title>
              </path>
              {showLabel && (
                <g
                  data-hud=""
                  className="wire-label"
                  transform={`translate(${r.label.x} ${r.label.y})`}
                  onClick={() => open(group)}
                >
                  <rect
                    x={-w / 2}
                    width={w}
                    y={-11}
                    height={22}
                    rx="6"
                    fill="var(--map-label, #11161e)"
                    stroke="currentColor"
                    strokeOpacity=".32"
                  />
                  <rect
                    x={-w / 2}
                    width={w}
                    y={-11}
                    height={22}
                    rx="6"
                    fill="currentColor"
                    opacity=".065"
                  />
                  <text x={0} y={3.9} fill="currentColor" textAnchor="middle">
                    {group.name}
                  </text>
                </g>
              )}
            </g>
          )
        })}
      {cue && (
        <g opacity={strength}>
          <HighlightedConnection scene={scene} view={view} size={size} cue={cue} opts={opts} />
        </g>
      )}
    </svg>
  )
}
