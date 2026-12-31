import { ancestors, type Link } from '../model'
import { bounds, clamp, fit, world, type Camera, type Rect, type Scene, type Size } from './layout'

export const zoomSpeeds = { instant: 0, fast: 500, normal: 1500, slow: 3000, presentation: 5000 }
export type ZoomSpeed = keyof typeof zoomSpeeds
export type StepLink = Pick<Link, 'from' | 'to' | 'label'> & { orderOnly?: boolean }
export type ConnectionCue = StepLink & { progress: number }

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}

// Show the first distinct tiles below the common parent. Two functions in
// different services should reveal the services, not two microscopic code blocks.
function contextView(scene: Scene, size: Size, link: StepLink) {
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
  // On a short landscape screen the toolbar occupies more of the upper edge.
  view.y += Math.max(0, Math.min(102 - padY, padY - 12))
  return { view, edge }
}

export type GuidedPlan = {
  context?: { view: Camera; edge: StepLink }
  distance: number
  sameFile: boolean
}

export function planMove(
  scene: Scene,
  size: Size,
  from: Camera,
  to: Camera,
  link?: StepLink,
): GuidedPlan {
  const mid = { x: size.w / 2, y: size.h / 2 }
  const p = world(from, mid),
    q = world(to, mid)
  const scale = Math.min(from.z, to.z)
  const displacement = Math.hypot(((q.x - p.x) * scale) / size.w, ((q.y - p.y) * scale) / size.h)
  const distance = Math.max(displacement, Math.abs(Math.log2(from.z / to.z)) / 3)
  const file = link && scene.model.items.get(link.from)?.file
  const sameFile = !!(link && file && scene.model.items.get(link.to)?.file === file)
  const context = link && !sameFile ? contextView(scene, size, link) : undefined
  return { context, distance, sameFile }
}

export function moveDuration(plan: GuidedPlan, speed: ZoomSpeed) {
  const full = zoomSpeeds[speed]
  if (!full || plan.distance < 0.0001) return 0
  if (plan.context) return Math.round(full * clamp(0.58 + 0.42 * plan.distance, 0.6, 1))
  // Even at presentation speed, a move within a code block should feel immediate.
  const fraction = clamp(plan.distance, 0, 1) ** 1.7
  const minimum = Math.min(165, full * 0.2)
  const limit = plan.sameFile ? Math.min(full, 300 + full * 0.22) : full
  return Math.round(minimum + (limit - minimum) * fraction)
}

export function smooth(t: number) {
  return t * t * (3 - 2 * t)
}

// One clock drives all phases so a new step, pan or zoom cancels the entire move.
export function guidedFrame(from: Camera, to: Camera, plan: GuidedPlan, t: number) {
  const context = plan.context
  if (!context) return { from, to, amount: smooth(t) }
  const out = 0.33,
    into = 1 - out
  if (t < out) return { from, to: context.view, amount: smooth(t / out) }
  if (t >= into) return { from: context.view, to, amount: smooth((t - into) / out) }
  return {
    from: context.view,
    to: context.view,
    amount: 0,
    cue: { ...context.edge, progress: (t - out) / (into - out) },
  }
}
