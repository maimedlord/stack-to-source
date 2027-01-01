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

import { fullMove, moveTime, phaseAt, type Travel } from './timing'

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

type Segment = {
  kind: string
  ms: number
  from: Camera
  to: Camera
  file?: string
  edge?: StepLink
  fly?: boolean
}

export type MoveTrack = { segments: Segment[]; duration: number; target: Camera }

// Build once per move or timing change. A timed hold happens at file scale.
// For deeply nested files, split the zoom budget around that hold so a
// connection can still pull all the way back to the two services.
export function timeMove(plan: GuidedPlan, t: Travel): MoveTrack {
  const { from, to, size, context, straight, distance, sameFile } = plan
  const segments: Segment[] = []
  const track = { segments, duration: 0, target: to }
  const full = moveTime(t)
  if (!full || distance < 0.0001) return track
  let current = from
  function add(
    kind: string,
    ms: number,
    end: Camera,
    extra: Partial<Pick<Segment, 'file' | 'edge' | 'fly'>> = {},
  ) {
    if (ms > 0) {
      segments.push({ kind, ms, from: current, to: end, ...extra })
      track.duration += ms
    }
    current = end
  }
  const mid = { x: size.w / 2, y: size.h / 2 }
  const source = t.hold && !sameFile ? plan.source : undefined
  const dest = t.hold && !sameFile ? plan.destination : undefined
  const z = Math.min(plan.scale, source?.view.z ?? Infinity, dest?.view.z ?? Infinity)
  const depart = at(from, mid, z),
    arrive = at(to, mid, z)
  const overview = context && (context.view.z === z ? context.view : at(context.view, mid, z))

  // Keep tiny shifts in a file short. No file holds or connection cues for
  // two lines in the same file, or for a pure pan without any linked tiles.
  if (!context && (sameFile || (!plan.source && !plan.destination))) {
    const out = Math.min(2, Math.sqrt(Math.log2(from.z / z))) * t.zoomOut
    const into = Math.min(2, Math.sqrt(Math.log2(to.z / z))) * t.zoomIn
    const pan =
      Math.sqrt(Math.hypot((arrive.x - depart.x) / size.w, (arrive.y - depart.y) / size.h)) * t.pan
    const weight = out + into + pan
    if (!weight) return track
    const travel = t.zoomOut + t.zoomIn + t.pan
    const minimum = Math.min(165, travel * 0.2)
    const limit = sameFile ? Math.min(travel, 300 + travel * 0.22) : travel
    const duration = Math.round(minimum + (limit - minimum) * clamp(distance, 0, 1) ** 1.7)
    if (!straight) add('travel', duration, to, { fly: true })
    else {
      add('zoomOut', (duration * out) / weight, depart)
      add('pan', (duration * pan) / weight, arrive)
      add('zoomIn', (duration * into) / weight, to)
    }
    return track
  }
  const [out, holdA, panA, link, panB, holdB, into] = fullMove(t)
  if (!straight && !source && !dest && context) {
    add(out.kind, out.ms + panA.ms, context.view)
    add(link.kind, link.ms, context.view, { edge: context.edge })
    add(into.kind, into.ms + panB.ms, to)
    return track
  }
  // Reserve a share of the zoom for getting from the file to its parent
  // services, proportional to the remaining logarithmic zoom distance.
  function remainder(camera: Camera, file: FileStop | undefined, ms: number) {
    if (!file || file.view.z <= z * 1.001 || camera.z <= z) return 0
    return ms * clamp(Math.log(file.view.z / z) / Math.log(camera.z / z), 0.1, 0.55)
  }
  const leaving = context || from.z > z ? out.ms : 0
  const arriving = context || to.z > z ? into.ms : 0
  const after = remainder(from, source, out.ms)
  const before = remainder(to, dest, into.ms)
  if (source) {
    add(out.kind, out.ms - after, source.view)
    add(holdA.kind, holdA.ms, source.view, { file: source.id })
    if (straight) add('leaveFile', after, depart)
  } else if (straight) add(out.kind, leaving, depart)
  const left = panA.ms + (straight ? 0 : source ? after : leaving)
  const right = panB.ms + (straight ? 0 : dest ? before : arriving)
  const target = straight ? arrive : (dest?.view ?? to)
  if (context && overview) {
    add(panA.kind, left, overview)
    add(link.kind, link.ms, overview, { edge: context.edge })
    add(panB.kind, right, target)
  } else if (Math.hypot(current.x - target.x, current.y - target.y) > 0.001 || current.z !== target.z) {
    add('pan', left + right, target)
  }
  if (dest) {
    if (straight) add('approachFile', before, dest.view)
    add(holdB.kind, holdB.ms, dest.view, { file: dest.id })
    add(into.kind, into.ms - before, to)
  } else if (straight) add(into.kind, arriving, to)
  return track
}

export function guidedFrame(track: MoveTrack, elapsed: number) {
  const point = phaseAt(track.segments, elapsed)
  if (!point) return { from: track.target, to: track.target, amount: 1 }
  const { phase, progress } = point
  return {
    from: phase.from,
    to: phase.to,
    amount: smooth(progress),
    cue: phase.edge ? { ...phase.edge, progress } : undefined,
    file: phase.file,
    fly: phase.fly,
  }
}

// Retiming a live move preserves the current phase when the two profiles
// share it. Skipped phases fall back to the same fraction of the move.
export function retime(previous: MoveTrack, next: MoveTrack, elapsed: number) {
  const current = phaseAt(previous.segments, elapsed)
  if (current) {
    let start = 0
    for (const phase of next.segments) {
      if (phase.kind === current.phase.kind) return start + phase.ms * current.progress
      start += phase.ms
    }
  }
  return next.duration * clamp(elapsed / previous.duration, 0, 1)
}
