import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  type Scene,
  type Camera,
  type Size,
  type Point,
  at,
  sheet,
  blockRect,
  clamp,
  home,
  focus,
  world,
  centerView,
} from './layout'
import {
  guidedFrame,
  timeMove,
  retime,
  type MoveTrack,
  planMove,
  smooth,
  type ConnectionCue,
  type GuidedPlan,
  type StepLink,
  type CameraMotion,
} from './guided'
import type { Travel } from './timing'

type Tween = {
  from: Camera
  to: Camera
  start: number
  pausedAt?: number
  duration: number
  mode: 'zoom' | 'fly'
  plan?: GuidedPlan & { id: string; line?: number; track: MoveTrack }
}
const idle: Camera = { x: 0, y: 0, z: 1 }
const dist = (p: Point, q: Point) => Math.hypot(p.x - q.x, p.y - q.y)
const center = (s: Size) => ({ x: s.w / 2, y: s.h / 2 })
export function interpolate(a: Camera, b: Camera, t: number, s: Size, fly: boolean) {
  const z = Math.exp(Math.log(a.z) * (1 - t) + Math.log(b.z) * t)
  if (!fly) {
    const f = Math.abs(a.z - b.z) < 1e-8 ? t : (z - a.z) / (b.z - a.z)
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z }
  }
  const p = world(a, center(s)),
    q = world(b, center(s))
  const distance = dist(p, q)
  const span = Math.max(s.w / a.z, s.w / b.z)
  // Pull back on long flights so the route remains visible in context.
  const pull = Math.min(200, Math.max(0, distance / span - 0.5))
  const depth = z / (1 + Math.sin(Math.PI * t) ** 2 * pull)
  return centerView({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }, depth, s)
}
export type GuideOptions = {
  timing: Travel
  motion: CameraMotion
  paused: boolean
  onMoving: (moving: boolean) => void
  onManual: () => void
}

export function useCamera(scene: Scene, { timing, motion, paused, onMoving, onManual }: GuideOptions) {
  const [cue, setCue] = useState<ConnectionCue>()
  const [fileHold, setFileHold] = useState<string>()
  const elem = useRef<HTMLElement>(null)
  const measure = useRef<(() => void) | undefined>(undefined)
  const [size, setSize] = useState<Size>({ w: 1, h: 1 })
  const [view, setView] = useState<Camera>(idle)
  const [dragging, setDragging] = useState(false)
  const [nav, setNav] = useState({ back: false, next: false })
  const current = useRef(idle),
    dimensions = useRef(size),
    anim = useRef<Tween | null>(null)
  const raf = useRef(0)
  const back = useRef<Camera[]>([]),
    ahead = useRef<Camera[]>([])
  const lastEvent = useRef(-1000)
  const taps = useRef(new Map<number, Point>())
  const moved = useRef(false)
  const last = useRef<Point | null>(null)
  const start = useRef<Point | null>(null)
  const homeCam = useCallback(() => home(scene, dimensions.current), [scene])
  const paint = useCallback((v: Camera) => {
    current.current = v
    setView(v)
  }, [])
  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current)
    if (anim.current?.plan) {
      setCue(undefined)
      setFileHold(undefined)
      onMoving(false)
    }
    anim.current = null
  }, [onMoving])
  const updateNav = useCallback(
    () => setNav({ back: back.current.length > 0, next: ahead.current.length > 0 }),
    [],
  )
  const mark = useCallback(
    (group = false) => {
      const now = performance.now()
      if (!group || now - lastEvent.current > 420) {
        const prev = back.current.at(-1)
        const v = current.current
        if (!prev || dist(prev, v) > 0.5 || Math.abs(prev.z - v.z) > 1e-6) {
          back.current.push(v)
          if (back.current.length > 80) back.current.shift()
          ahead.current = []
          updateNav()
        }
      }
      lastEvent.current = group ? now : -1000
    },
    [updateNav],
  )
  const tick = useCallback(
    function step(now: number) {
      const a = anim.current
      if (!a || a.pausedAt !== undefined) return
      const t = clamp((now - a.start) / a.duration, 0, 1)
      if (a.plan) {
        const frame = guidedFrame(a.plan.track, now - a.start)
        setCue(frame.cue)
        setFileHold(frame.file)
        paint(
          t === 1
            ? a.to
            : frame.from === frame.to
              ? frame.from
              : interpolate(frame.from, frame.to, frame.amount, dimensions.current, false),
        )
      } else {
        const f = a.mode === 'zoom' ? 1 - (1 - t) ** 3 : smooth(t)
        paint(t === 1 ? a.to : interpolate(a.from, a.to, f, dimensions.current, a.mode === 'fly'))
      }
      if (t < 1) raf.current = requestAnimationFrame(step)
      else {
        anim.current = null
        if (a.plan) onMoving(false)
      }
    },
    [onMoving, paint],
  )

  const animate = useCallback(
    (target: Camera, mode: Tween['mode'] = 'fly', ms = 415, plan?: Tween['plan']) => {
      if (!plan) onManual()
      stop()
      // Guided moves already have their effective duration from useGuideSettings.
      // Independent map controls always follow the browser's motion preference.
      if (ms === 0 || (!plan && matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        paint(target)
        return
      }
      anim.current = {
        from: current.current,
        to: target,
        start: performance.now(),
        duration: ms,
        mode,
        plan,
      }
      if (plan) onMoving(true)
      raf.current = requestAnimationFrame(tick)
    },
    [paint, stop, tick, onManual, onMoving],
  )
  const cancelGuide = useCallback(() => {
    if (anim.current?.plan) stop()
  }, [stop])
  // Keep the actual frame and history entry on pause. Speed may change
  // while paused. Resume within the same phase of the move.
  useLayoutEffect(() => {
    const a = anim.current
    if (!a?.plan) return
    const now = performance.now()
    if (paused) {
      if (a.pausedAt === undefined) {
        a.pausedAt = now
        cancelAnimationFrame(raf.current)
      }
      return
    }
    const track = timeMove(a.plan, timing)
    const { duration } = track
    if (!duration) {
      stop()
      paint(a.to)
      return
    }
    const elapsed = (a.pausedAt ?? now) - a.start
    a.start = now - retime(a.plan.track, track, elapsed)
    a.plan.track = track
    a.duration = duration
    if (a.pausedAt !== undefined) {
      a.pausedAt = undefined
      raf.current = requestAnimationFrame(tick)
    }
  }, [paused, timing, stop, paint, tick])
  const guide = useCallback(
    (id: string, line?: number, edge?: StepLink, source?: string) => {
      // A guide can start in a layout effect just after a sidebar changed.
      // Measure before planning so the observer won't cancel the first zoom.
      measure.current?.()
      const size = dimensions.current
      const target = focus(scene, id, size, line)
      const plan = planMove(scene, size, current.current, target, edge, motion, source, id)
      const track = timeMove(plan, timing)
      mark()
      animate(target, 'fly', track.duration, { ...plan, track, id, line })
    },
    [scene, timing, motion, mark, animate],
  )
  const zoom = useCallback(
    (mult: number, pos?: Point, snap = false) => {
      const start = !snap && anim.current?.mode === 'zoom' ? anim.current.to : current.current
      const point = world(start, pos || center(dimensions.current))
      let tile = scene.root
      while (tile.children.length) {
        const next = tile.children.find(
          ({ box: b }) =>
            point.x >= b.x && point.x <= b.x + b.w && point.y >= b.y && point.y <= b.y + b.h,
        )
        if (!next) break
        tile = next
      }
      let limit = homeCam().z * 5
      const item = scene.model.items.get(tile.id)!
      if (item.kind === 'file') {
        const data = sheet(scene.model, item, tile.box)
        const rect = blockRect(tile.box, data, 0)
        limit = Math.max((dimensions.current.h * 1.55) / rect.h, (dimensions.current.w * 0.8) / rect.w)
      } else if (tile !== scene.root) {
        limit = Math.max(homeCam().z * 4, (dimensions.current.h * 2) / Math.max(0.00001, tile.header))
      }
      const z = clamp(start.z * mult, homeCam().z * 0.2, Math.max(start.z, limit))
      mark(true)
      const dest = at(start, pos || center(dimensions.current), z)
      if (snap) {
        onManual()
        stop()
        paint(dest)
      } else animate(dest, 'zoom', 160)
    },
    [homeCam, animate, mark, stop, paint, scene, onManual],
  )
  const go = useCallback(
    (id: string, line?: number) => {
      mark()
      const target = focus(scene, id, dimensions.current, line)
      animate(target, 'fly', Math.min(620, 310 + Math.abs(Math.log(target.z / current.current.z)) * 68))
    },
    [scene, animate, mark],
  )
  const reset = useCallback(() => go(scene.root.id), [go, scene])
  const navigate = useCallback(
    (forward: boolean) => {
      const next = (forward ? ahead : back).current.pop()
      if (!next) return
      ;(forward ? back : ahead).current.push(current.current)
      lastEvent.current = -1000
      updateNav()
      animate(next, 'fly', 340)
    },
    [animate, updateNav],
  )
  const pan = useCallback(
    (dx: number, dy: number) => {
      const c = current.current
      onManual()
      stop()
      mark(true)
      paint({ ...c, x: c.x + dx, y: c.y + dy })
    },
    [mark, paint, stop, onManual],
  )
  const moveTo = useCallback(
    (p: Point, instant = false) => {
      mark(true)
      animate(centerView(p, current.current.z, dimensions.current), 'fly', instant ? 0 : 270)
    },
    [animate, mark],
  )
  useLayoutEffect(() => {
    const el = elem.current!
    let mounted = false
    function update() {
      const size = { w: el.clientWidth, h: el.clientHeight }
      if (size.w < 2 || size.h < 2) return
      const prev = dimensions.current
      if (mounted && prev.w === size.w && prev.h === size.h) return
      const pending = anim.current?.plan
      stop()
      const oldHome = homeCam(),
        wasHome = dist(current.current, oldHome) < 0.5 && Math.abs(current.current.z - oldHome.z) < 1e-4
      dimensions.current = size
      setSize(size)
      // A collapsing rail or a resize mid-step should still land on the cited line.
      if (pending) paint(focus(scene, pending.id, size, pending.line))
      else if (!mounted || wasHome) paint(home(scene, size))
      else paint(centerView(world(current.current, center(prev)), current.current.z, size))
      back.current = []
      ahead.current = []
      updateNav()
      mounted = true
    }
    measure.current = update
    update()
    const resizer = new ResizeObserver(update)
    resizer.observe(el)
    function wheel(e: WheelEvent) {
      if ((e.target as Element).closest('[data-hud]')) return
      e.preventDefault()
      const box = el.getBoundingClientRect()
      const delta = e.deltaMode === 1 ? e.deltaY * 24 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
      if (!delta) return
      const factor = Math.exp(-clamp(delta * (e.ctrlKey ? 0.009 : 0.0026), -1.25, 1.25))
      zoom(factor, { x: e.clientX - box.left, y: e.clientY - box.top })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      measure.current = undefined
      resizer.disconnect()
      el.removeEventListener('wheel', wheel)
      stop()
    }
  }, [scene, zoom, paint, homeCam, stop, updateNav])

  const down = (e: ReactPointerEvent<HTMLElement>) => {
    if ((e.target as Element).closest('[data-hud]') || e.button > 1) return
    onManual()
    stop()
    taps.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (taps.current.size === 1) {
      start.current = last.current = { x: e.clientX, y: e.clientY }
      moved.current = e.button === 1
    } else moved.current = true
    if (e.button === 1) e.preventDefault()
  }
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const prev = taps.current.get(e.pointerId)
    if (!prev || !start.current || !last.current) return
    if (!e.buttons && e.pointerType === 'mouse') {
      up(e)
      return
    }
    const p = { x: e.clientX, y: e.clientY }
    const other = [...taps.current.entries()].find((t) => t[0] !== e.pointerId)?.[1]
    taps.current.set(e.pointerId, p)
    if (!moved.current && dist(p, start.current) < 4) return
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId)
    moved.current = true
    setDragging(true)
    if (other) {
      const r = e.currentTarget.getBoundingClientRect()
      const pos = { x: (p.x + other.x) / 2 - r.left, y: (p.y + other.y) / 2 - r.top }
      zoom(clamp(dist(p, other) / Math.max(1, dist(prev, other)), 0.65, 1.6), pos, true)
      pan((p.x - prev.x) / 2, (p.y - prev.y) / 2)
    } else pan(p.x - last.current.x, p.y - last.current.y)
    last.current = p
  }
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    taps.current.delete(e.pointerId)
    if (taps.current.size) {
      last.current = [...taps.current.values()][0]
      return
    }
    start.current = last.current = null
    setDragging(false)
  }
  return {
    elem,
    view,
    size,
    dragging,
    nav,
    down,
    move,
    up,
    zoom,
    go,
    guide,
    cancelGuide,
    cue,
    fileHold,
    reset,
    navigate,
    pan,
    moveTo,
    moved,
    scale: view.z / home(scene, size).z,
  }
}
export type Controller = ReturnType<typeof useCamera>
