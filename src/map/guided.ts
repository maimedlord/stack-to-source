import { ancestors, fileID, type Link } from '../model'
import {
  at,
  bounds,
  centerView,
  clamp,
  fit,
  world,
  type Camera,
  type Point,
  type Rect,
  type Scene,
  type Size,
} from './layout'

import { phaseAt, zoomTime, type Travel } from './timing'

export type CameraMotion = 'straight' | 'curved'
export type StepLink = Pick<Link, 'from' | 'to' | 'label'> & { orderOnly?: boolean }
export type ConnectionCue = StepLink & { progress: number }

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

// Show the first distinct tiles below the common parent. Two functions in
// different services should reveal the services, not two microscopic code blocks.
function contextView(scene: Scene, size: Size, link: StepLink, midpoint?: Point) {
  const a = ancestors(scene.model, link.from)
  const b = ancestors(scene.model, link.to)
  const i = a.findIndex((it, j) => it.id !== b[j]?.id)
  if (i < 1 || !b[i] || a[i].kind === 'symbol' || b[i].kind === 'symbol') return
  const edge = { ...link, from: a[i].id, to: b[i].id }
  const left = bounds(scene, edge.from),
    right = bounds(scene, edge.to)
  const pair = union(left, right)
  // Leave a gutter for the arrow on vertically adjacent rows.
  const padX = Math.min(82, size.w * 0.07)
  const gutter = pair.w < left.w + right.w && i > 1 ? Math.max(0, 81 - padX) : 0
  const padY = Math.min(size.w <= 840 ? 130 : 102, size.h * 0.24)
  const frame = fit(pair, { ...size, w: size.w - gutter }, padX, padY)
  const whole = fit(scene.root.box, size, Math.min(54, size.w * 0.048), padY)
  // Keep the familiar whole map when both services are already legible there.
  const view = i === 1 && frame.z < whole.z * 1.6 ? whole : frame
  if (midpoint) {
    // A whole-map center can make the camera veer away from both steps and
    // back. Widen the frame around their midpoint so the pan never turns.
    const halfW = Math.max(midpoint.x - pair.x, pair.x + pair.w - midpoint.x)
    const halfH = Math.max(midpoint.y - pair.y, pair.y + pair.h - midpoint.y)
    const z = Math.min(
      view.z,
      (size.w - 2 * padX - gutter) / (2 * halfW),
      (size.h - 2 * padY) / (2 * halfH),
    )
    return { view: centerView(midpoint, Math.max(z, 0.0001), size), edge }
  }
  // On a short landscape screen the toolbar occupies more of the upper edge.
  view.y += Math.max(0, Math.min(102 - padY, padY - 12))
  return { view, edge }
}

type FileStop = { id: string; view: Camera }

// Use the actual file tile, even when the link references a function or a
// service. The tile may be too small to see at the service-to-service scale.
function fileStop(scene: Scene, size: Size, view: Camera, id?: string): FileStop | undefined {
  const path = id && scene.model.items.get(id)?.file
  if (!path) return
  const tile = scene.tiles.get(fileID(path))
  if (!tile) return
  const { box } = tile
  const mid = { x: size.w / 2, y: size.h / 2 }
  const p = world(view, mid)
  // An interrupted move or manual pan can start away from the last selection.
  if (p.x < box.x || p.x > box.x + box.w || p.y < box.y || p.y > box.y + box.h) return
  const width = Math.min(262, size.w * 0.6)
  // On a narrow screen the selected line can sit near one edge of the tile.
  const scale = Math.min(
    view.z,
    width / box.w,
    (size.h * 0.44) / box.h,
    (size.w * 0.47) / Math.max(p.x - box.x, box.x + box.w - p.x),
  )
  return { id: tile.id, view: at(view, mid, scale) }
}

export type GuidedPlan = {
  from: Camera
  to: Camera
  size: Size
  context?: { view: Camera; edge: StepLink }
  distance: number
  sameFile: boolean
  straight: boolean
  source?: FileStop
  destination?: FileStop
  scale: number
}

export function planMove(
  scene: Scene,
  size: Size,
  from: Camera,
  to: Camera,
  link?: StepLink,
  motion: CameraMotion = 'straight',
  sourceId = link?.from,
  destinationId = link?.to,
): GuidedPlan {
  const mid = { x: size.w / 2, y: size.h / 2 }
  const p = world(from, mid),
    q = world(to, mid)
  const scale = Math.min(from.z, to.z)
  const displacement = Math.hypot(((q.x - p.x) * scale) / size.w, ((q.y - p.y) * scale) / size.h)
  const distance = Math.max(displacement, Math.abs(Math.log2(from.z / to.z)) / 3)
  const source = fileStop(scene, size, from, sourceId)
  const destination = fileStop(scene, size, to, destinationId)
  const sameFile = !!(source && source.id === destination?.id)
  const midpoint = motion === 'straight' ? { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 } : undefined
  const context = link && !sameFile ? contextView(scene, size, link, midpoint) : undefined
  // Even skipped steps pan at a fixed scale, without inventing a link.
  const z = context ? Math.min(context.view.z, scale) : scale / Math.max(1, displacement / 0.85)
  return {
    from,
    to,
    size,
    context,
    distance,
    sameFile,
    straight: motion === 'straight',
    source,
    destination,
    scale: z,
  }
}

export function smooth(t: number) {
  return t * t * (3 - 2 * t)
}

const moveOrder = [
  'zoomOut',
  'source',
  'leaveFile',
  'panOut',
  'pan',
  'connection',
  'panIn',
  'approachFile',
  'destination',
  'zoomIn',
] as const
type Segment = {
  kind: (typeof moveOrder)[number]
  ms: number
  from: Camera
  to: Camera
  file?: string
  edge?: StepLink
}

export type MoveTrack = { segments: Segment[]; duration: number; target: Camera }

// Each change of scale has its own duration. A deep move can therefore
// stop at both files and still zoom out far enough to reveal the services.
export function timeMove(plan: GuidedPlan, t: Travel): MoveTrack {
  const { from, to, size, context, straight, distance, sameFile } = plan
  const segments: Segment[] = []
  const track = { segments, duration: 0, target: to }
  if (distance < 0.0001) return track
  let current = from
  function add(
    kind: Segment['kind'],
    ms: number,
    end: Camera,
    extra: Pick<Segment, 'file' | 'edge'> = {},
  ) {
    if (ms > 0) {
      segments.push({ kind, ms, from: current, to: end, ...extra })
      track.duration += ms
    }
    // A zero rate means an instant transition, including before a hold.
    current = end
  }
  function zoom(kind: Segment['kind'], end: Camera) {
    add(kind, zoomTime(t, current.z, end.z), end)
  }

  const mid = { x: size.w / 2, y: size.h / 2 }
  const source = t.hold && !sameFile ? plan.source : undefined
  const dest = t.hold && !sameFile ? plan.destination : undefined
  const z = Math.min(plan.scale, source?.view.z ?? Infinity, dest?.view.z ?? Infinity)
  const start = at(from, mid, z)
  const end = at(to, mid, z)
  const overview = context
    ? context.view.z === z
      ? context.view
      : at(context.view, mid, z)
    : { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2, z }

  // Curved motion covers part of the lateral distance during the zoom.
  // Its scale still follows exactly the same clock as straight motion.
  function panPoint(anchor: Camera, high: number) {
    if (straight || high === z) return anchor
    const fraction = (high - z) / (high + z)
    return {
      x: anchor.x + (overview.x - anchor.x) * fraction,
      y: anchor.y + (overview.y - anchor.y) * fraction,
      z,
    }
  }
  const depart = panPoint(start, source?.view.z ?? from.z)
  const arrive = panPoint(end, dest?.view.z ?? to.z)

  if (source) {
    zoom('zoomOut', source.view)
    add('source', t.hold, source.view, { file: source.id })
  }
  zoom(source ? 'leaveFile' : 'zoomOut', depart)
  if (context) {
    add('panOut', t.pan / 2, overview)
    add('connection', t.connection, overview, { edge: context.edge })
    add('panIn', t.pan / 2, arrive)
  } else {
    // No link for skipped steps or a move inside one file. Shorten only
    // the pan on small shifts, never the time needed to change scale.
    const shift = Math.hypot((end.x - start.x) / size.w, (end.y - start.y) / size.h)
    const small = sameFile || (!plan.source && !plan.destination)
    const fraction = shift < 1e-6 ? 0 : small ? Math.min(1, Math.sqrt(shift)) : 1
    add('pan', t.pan * fraction, arrive)
  }
  if (dest) {
    zoom('approachFile', dest.view)
    add('destination', t.hold, dest.view, { file: dest.id })
  }
  zoom('zoomIn', to)
  return track
}

export function guidedFrame(track: MoveTrack, elapsed: number) {
  const point = phaseAt(track.segments, elapsed)
  if (!point) return { from: track.target, to: track.target, amount: 1 }
  const { phase, progress } = point
  return {
    from: phase.from,
    to: phase.to,
    // The camera interpolates scale exponentially. Linear progress in a
    // zoom gives every doubling the same time, even mid-way through it.
    amount: phase.from.z === phase.to.z ? smooth(progress) : progress,
    cue: phase.edge ? { ...phase.edge, progress } : undefined,
    file: phase.file,
  }
}

// A preset can split or join zooms by inserting or removing file holds.
// Keep the current magnification when the rate changes, and advance to
// the next phase when the user disables the active part of the move.
export function retime(previous: MoveTrack, next: MoveTrack, elapsed: number) {
  const current = phaseAt(previous.segments, elapsed)
  if (!current) return next.duration
  const { phase, progress } = current
  const removedHold = phase.file && !next.segments.some((s) => s.kind === phase.kind)
  const direction = removedHold
    ? phase.kind === 'source'
      ? -1
      : 1
    : Math.sign(phase.to.z - phase.from.z)
  const level = Math.log2(phase.from.z) + Math.log2(phase.to.z / phase.from.z) * progress
  let start = 0
  let following = next.duration
  for (const part of next.segments) {
    if (!direction && part.kind === phase.kind) return start + part.ms * progress
    if (direction && Math.sign(part.to.z - part.from.z) === direction) {
      const fraction = (level - Math.log2(part.from.z)) / Math.log2(part.to.z / part.from.z)
      if (fraction >= -1e-9 && fraction <= 1 + 1e-9) return start + part.ms * clamp(fraction, 0, 1)
    }
    if (moveOrder.indexOf(part.kind) > moveOrder.indexOf(phase.kind)) {
      following = Math.min(following, start)
    }
    start += part.ms
  }
  return following
}
