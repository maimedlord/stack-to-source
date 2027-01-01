import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { buildModel } from '../src/analysis/build'
import { analyzeFile } from '../src/analysis/parse'
import { eligible } from '../src/analysis/filter'
import { at, bounds, createScene, focus, home, middle, sheet, transform, world } from '../src/map/layout'
import { interpolate } from '../src/map/useCamera'
import { guidedFrame, timeMove, planMove, retime } from '../src/map/guided'
import { defaultTiming, presets, phaseAt } from '../src/map/timing'
import { fileID, symbolID, serviceID } from '../src/model'
const root = 'examples/marketplace/'
const inputs = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((d) => d.isFile())
  .map((d) => {
    const path = d.parentPath + '/' + d.name
    return { path: path.replace(/^examples\/marketplace\//, ''), text: readFileSync(path, 'utf8') }
  })
const demo = buildModel({ title: 'Orbit Store', inputs, sample: true })
test('sample links requests, calls, configuration and SQL back to real source', () => {
  assert.equal(demo.files.size, 18)
  assert.equal(demo.items.get('@system')!.children.length, 5)
  assert.equal(demo.warnings.length, 0)
  const cart = symbolID('web/pages/Cart.tsx', 'checkout')
  const checkout = symbolID('api/routes/checkout.py', 'checkout')
  const reserve = symbolID('api/services/inventory.py', 'reserve_stock')
  const products = symbolID('postgres/schema.sql', 'products')
  for (const [a, b, kind] of [
    [cart, checkout, 'request'],
    [checkout, reserve, 'calls'],
    [reserve, products, 'uses'],
    [fileID('nginx/nginx.conf'), serviceID('web'), 'proxy'],
  ]) {
    assert(demo.links.some((e) => e.from === a && e.to === b && e.kind === kind))
  }
  for (const link of demo.links) {
    assert(demo.items.has(link.from) && demo.items.has(link.to))
    assert(
      link.evidence && demo.files.get(link.evidence.file)?.split('\n')[link.evidence.line - 1]?.trim(),
    )
  }
})
function closeTo(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} differs from ${expected}`)
}

test('a centered zoom spends the configured time on every level, even without a link', () => {
  const scene = createScene(demo)
  const size = { w: 1000, h: 700 }
  const mid = { x: 500, y: 350 }
  const far = home(scene, size)
  for (const motion of ['straight', 'curved'] as const) {
    for (const count of [0.5, 1, 2, 3, 5, 8, 20]) {
      const near = at(far, mid, far.z * 2 ** count)
      for (const [from, to, rate] of [
        [far, near, 450],
        [near, far, 1100],
      ] as const) {
        const plan = planMove(scene, size, from, to, undefined, motion)
        const track = timeMove(plan, { ...defaultTiming, zoomIn: 450, zoomOut: 1100 })
        closeTo(track.duration, rate * count)
        assert.equal(track.segments.length, 1)
        for (let step = 0; step < count; step += 0.25) {
          const frame = guidedFrame(track, rate * step)
          const view = interpolate(frame.from, frame.to, frame.amount, size, false)
          closeTo(Math.abs(Math.log2(view.z / from.z)), step)
          closeTo(world(view, mid).x, world(from, mid).x)
          closeTo(world(view, mid).y, world(from, mid).y)
        }
        assert.deepEqual(guidedFrame(track, track.duration).to, to)
      }
    }
  }
})

test('changing presets during a deep zoom preserves scale when file holds split or merge the motion', () => {
  const scene = createScene(demo)
  const size = { w: 1008, h: 650 }
  const from = symbolID('web/pages/Cart.tsx', 'checkout')
  const to = fileID('nginx/nginx.conf')
  const plan = planMove(scene, size, focus(scene, from, size, 8), focus(scene, to, size, 12), {
    from,
    to,
    label: 'HTTP',
  })
  const split = timeMove(plan, defaultTiming)
  const merged = timeMove(plan, presets.normal)
  function scale(track: typeof split, ms: number) {
    const f = guidedFrame(track, ms)
    return interpolate(f.from, f.to, f.amount, size, false).z
  }
  for (const [a, b] of [
    [split, merged],
    [merged, split],
  ]) {
    for (let elapsed = 0; elapsed < a.duration; elapsed += 47) {
      const current = phaseAt(a.segments, elapsed)!.phase
      if (current.from.z === current.to.z && !current.file) continue
      const adjusted = retime(a, b, elapsed)
      closeTo(scale(a, elapsed), scale(b, adjusted))
    }
  }
})

test('guided moves hold both services in frame, then return to the exact target', () => {
  const from = symbolID('web/pages/Cart.tsx', 'checkout')
  const to = fileID('nginx/nginx.conf')
  const link = { from, to, label: 'HTTP' }
  for (const s of [
    { w: 1008, h: 650 },
    { w: 320, h: 490 },
    { w: 390, h: 760 },
  ]) {
    const scene = createScene(demo, s.w < 600)
    const a = focus(scene, from, s, 8)
    const b = focus(scene, to, s, 12)
    const plan = planMove(scene, s, a, b, link)
    assert.ok(plan.context)
    const { edge, view } = plan.context
    assert.equal(edge.from, serviceID('web'))
    assert.equal(edge.to, serviceID('nginx'))
    assert.ok(view.z < Math.min(a.z, b.z))
    for (const id of [edge.from, edge.to]) {
      const rect = transform(bounds(scene, id), view)
      assert.ok(rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= s.w && rect.y + rect.h <= s.h)
    }
    const track = timeMove(plan, presets.normal)
    assert.deepEqual(guidedFrame(track, 0).from, a)
    const out = Math.log2(a.z / view.z) * 375
    const into = Math.log2(b.z / view.z) * 375
    for (const t of [0.05, 0.5, 0.95]) {
      const frame = guidedFrame(track, out + 135 + t * 480)
      assert.equal(frame.cue?.label, 'HTTP')
      assert.deepEqual(frame.from, view)
      assert.deepEqual(frame.to, view)
    }
    assert.deepEqual(guidedFrame(track, track.duration).to, b)
    assert.equal(guidedFrame(track, track.duration).cue, undefined)
    closeTo(track.duration, out + into + 270 + 480)
  }
})
test('straight zooms hold the center and all sideways travel stays at a single scale', () => {
  for (const size of [
    { w: 1024, h: 680 },
    { w: 390, h: 754 },
    { w: 568, h: 277 },
  ]) {
    const scene = createScene(demo, size.w < 600)
    const link = {
      from: symbolID('web/pages/Cart.tsx', 'checkout'),
      to: fileID('nginx/nginx.conf'),
      label: 'HTTP',
    }
    const a = focus(scene, link.from, size, 8)
    const b = focus(scene, link.to, size, 12)
    const overview = home(scene, size)
    const mid = { x: size.w / 2, y: size.h / 2 }
    for (const [from, to, edge] of [
      [a, b, link],
      [b, a, link],
      [a, b],
      [overview, a],
      [b, overview],
      [a, { ...a, x: a.x + 55 }],
      [a, a],
    ] as const) {
      const plan = planMove(scene, size, from, to, edge)
      assert.ok(plan.straight)
      const track = timeMove(plan, presets.normal)
      const z = plan.scale
      const source = world(from, mid)
      const target = world(to, mid)
      const distance = (p: typeof mid, q: typeof mid) => Math.hypot(q.x - p.x, q.y - p.y)
      let previous = 0
      let panned = false
      for (let i = 0; i <= 200; i++) {
        const frame = guidedFrame(track, (track.duration * i) / 200)
        const view = interpolate(frame.from, frame.to, frame.amount, size, false)
        assert.ok(Number.isFinite(view.x + view.y + view.z))
        if (!edge) assert.equal(frame.cue, undefined)
        const point = world(view, mid)
        // Total distance equals the straight line. Never pan backwards.
        const traveled = distance(source, point)
        assert.ok(Math.abs(traveled + distance(point, target) - distance(source, target)) * z < 1e-6)
        assert.ok(traveled >= previous - 1e-6)
        previous = traveled
        if (Math.abs(view.z - z) < 1e-9) {
          panned = true
        } else {
          const anchor = world(panned ? to : from, mid)
          assert.ok(Math.hypot(anchor.x - point.x, anchor.y - point.y) * view.z < 1e-6)
        }
      }
      assert.ok(panned)
    }
    const curved = planMove(scene, size, a, b, link, 'curved')
    assert.equal(curved.straight, false)
    const track = timeMove(curved, presets.normal)
    const z = curved.scale
    const out = Math.log2(a.z / z) * 375
    const into = Math.log2(b.z / z) * 375
    closeTo(track.duration, out + into + 270 + 480)
    const point = guidedFrame(track, out / 2)
    const center = world(interpolate(point.from, point.to, point.amount, size, false), mid)
    const initial = world(a, mid)
    assert.ok(Math.hypot(initial.x - center.x, initial.y - center.y) > 1e-6)
    assert.equal(guidedFrame(track, out + 135 + 240).cue?.label, 'HTTP')
    assert.equal(guidedFrame(track, track.duration).to, b)
  }
})
test('default and custom durations hold the real files without losing the selected line', () => {
  const scene = createScene(demo)
  const size = { w: 1040, h: 670 }
  const from = symbolID('api/routes/checkout.py', 'checkout')
  const to = symbolID('api/services/inventory.py', 'reserve_stock')
  const link = { from, to, label: 'Call' }
  const a = focus(scene, from, size, 19)
  const b = focus(scene, to, size, 1)
  const plan = planMove(scene, size, a, b, link)
  const normal = timeMove(plan, defaultTiming)
  const low = Math.min(plan.scale, plan.source!.view.z, plan.destination!.view.z)
  const out = Math.log2(a.z / low) * 800
  const into = Math.log2(b.z / low) * 800
  closeTo(normal.duration, out + into + 2 * 400 + 500 + 600)
  assert.equal(defaultTiming.read, 2000)
  const holds = normal.segments.filter((s) => s.file)
  assert.deepEqual(
    holds.map((s) => [s.file, s.ms]),
    [
      [fileID('api/routes/checkout.py'), 400],
      [fileID('api/services/inventory.py'), 400],
    ],
  )
  for (const hold of holds) {
    assert.deepEqual(hold.from, hold.to)
    const box = transform(bounds(scene, hold.file!), hold.to)
    assert.ok(
      box.w >= 150 &&
        box.h > 20 &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.w <= size.w &&
        box.y + box.h <= size.h,
    )
  }
  const cue = normal.segments.find((s) => s.edge)
  assert.equal(cue?.ms, 600)
  const middle = out + 400 + 250 + 300
  closeTo(guidedFrame(normal, middle).cue!.progress, 0.5)
  assert.equal(guidedFrame(normal, normal.duration).to, b)
  const t = { zoomOut: 1200, hold: 650, pan: 840, connection: 400, zoomIn: 550, read: 3000 }
  for (const motion of ['straight', 'curved'] as const) {
    const next = timeMove(planMove(scene, size, b, a, link, motion, to, from), t)
    const low = next.segments.find((s) => s.edge)!.from.z
    closeTo(
      next.duration,
      Math.log2(b.z / low) * 1200 + Math.log2(a.z / low) * 550 + 2 * 650 + 840 + 400,
    )
    assert.deepEqual(
      next.segments.filter((s) => s.file).map((s) => s.file),
      holds.map((s) => s.file).reverse(),
    )
    const midway = retime(normal, next, middle)
    closeTo(guidedFrame(next, midway).cue!.progress, 0.5)
    assert.equal(guidedFrame(next, next.duration).to, a)
  }
  const jump = timeMove(planMove(scene, size, a, b, undefined, 'straight', from, to), t)
  assert.equal(
    jump.segments.some((s) => s.edge),
    false,
  )
  const panZ = jump.segments.find((s) => s.kind === 'pan')!.from.z
  closeTo(jump.duration, Math.log2(a.z / panZ) * 1200 + Math.log2(b.z / panZ) * 550 + 2 * 650 + 840)
  for (const motion of ['straight', 'curved'] as const) {
    const noLink = planMove(scene, size, a, b, undefined, motion, from, to)
    const noHolds = timeMove(noLink, { ...t, hold: 0 })
    closeTo(
      noHolds.duration,
      Math.log2(a.z / noLink.scale) * t.zoomOut + t.pan + Math.log2(b.z / noLink.scale) * t.zoomIn,
    )
    assert.ok(noHolds.segments.every((s) => !s.file && !s.edge))
  }
  const stationary = timeMove(planMove(scene, size, a, a, link), t)
  assert.equal(stationary.duration, 0)
})

test('deep zoom holds keep the same anchor, pan at a fixed scale, and skip zero-length phases', () => {
  const scene = createScene(demo)
  const size = { w: 1008, h: 650 }
  const mid = { x: size.w / 2, y: size.h / 2 }
  const from = symbolID('web/pages/Cart.tsx', 'checkout')
  const to = fileID('nginx/nginx.conf')
  const first = focus(scene, from, size, 8)
  const last = focus(scene, to, size, 12)
  const plan = planMove(scene, size, first, last, { from, to, label: 'HTTP' })
  const track = timeMove(plan, defaultTiming)
  const outLevels = Math.log2(first.z / plan.scale)
  const inLevels = Math.log2(last.z / plan.scale)
  closeTo(track.duration, 800 * (outLevels + inLevels) + 1900)
  assert.ok(track.segments.some((s) => s.kind === 'leaveFile'))
  const sum = (keys: string[]) =>
    track.segments.filter((s) => keys.includes(s.kind)).reduce((total, s) => total + s.ms, 0)
  closeTo(sum(['zoomOut', 'leaveFile']), 800 * outLevels)
  closeTo(sum(['approachFile', 'zoomIn']), 800 * inLevels)
  assert.equal(sum(['panOut', 'panIn']), 500)
  for (const segment of track.segments) {
    if (segment.from.z === segment.to.z) continue
    const a = world(segment.from, mid),
      b = world(segment.to, mid)
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6)
  }
  for (const mask of Array.from({ length: 32 }, (_, i) => i)) {
    const t = {
      zoomOut: mask & 1 ? 800 : 0,
      zoomIn: mask & 2 ? 1200 : 0,
      pan: mask & 4 ? 380 : 0,
      hold: mask & 8 ? 250 : 0,
      connection: mask & 16 ? 350 : 0,
    }
    const next = timeMove(plan, t)
    closeTo(
      next.duration,
      t.zoomOut * outLevels + t.zoomIn * inLevels + 2 * t.hold + t.connection + t.pan,
    )
    assert.equal(
      next.segments.every((s) => s.ms > 0),
      true,
    )
    assert.equal(!!next.segments.find((s) => s.file), !!t.hold)
    assert.equal(!!next.segments.find((s) => s.edge), !!t.connection)
    assert.equal(guidedFrame(next, next.duration).to, last)
    for (let ms = 0; ms < next.duration; ms += 29) {
      const current = phaseAt(next.segments, ms)!
      assert.ok(current.progress >= 0 && current.progress <= 1)
      assert.ok(Number.isFinite(guidedFrame(next, ms).amount))
    }
  }
})
test('short moves have no detour and identical camera positions incur no delay', () => {
  const s = { w: 1024, h: 660 },
    scene = createScene(demo)
  const a = focus(scene, fileID('api/services/inventory.py'), s, 1)
  const stationary = planMove(scene, s, a, a)
  assert.equal(timeMove(stationary, presets.presentation).duration, 0)
  const near = planMove(scene, s, a, { ...a, y: a.y + 40 })
  assert.ok(timeMove(near, presets.presentation).duration < 500)
  assert.ok(timeMove(near, presets.fast).duration < timeMove(near, presets.slow).duration)
  assert.equal(timeMove(near, presets.instant).duration, 0)
  const from = symbolID('web/pages/Cart.tsx', 'Cart'),
    to = symbolID('web/pages/Cart.tsx', 'checkout')
  const local = planMove(scene, s, focus(scene, from, s, 18), focus(scene, to, s, 8), {
    from,
    to,
    label: 'HTTP',
  })
  assert.equal(local.context, undefined)
  const noHolds = { ...defaultTiming, connection: 0, hold: 0 }
  assert.deepEqual(timeMove(local, defaultTiming), timeMove(local, noHolds))
  assert.ok(timeMove(local, presets.presentation).duration < 1500)
})
test('one continuous, reversible, cursor-anchored camera at every animation frame', () => {
  const scene = createScene(demo)
  const s = { w: 1190, h: 765 }
  const initial = home(scene, s)
  const cursor = { x: 228, y: 179 }
  const p = world(initial, cursor),
    dest = at(initial, cursor, initial.z * 83)
  for (let i = 0; i <= 100; i++) {
    const halfway = interpolate(initial, dest, i / 100, s, false)
    const now = world(halfway, cursor)
    assert(Math.hypot(now.x - p.x, now.y - p.y) < 1e-8)
  }
  const reversed = at(dest, cursor, initial.z)
  assert(Math.abs(reversed.x - initial.x) < 1e-8)
  assert(Math.abs(reversed.y - initial.y) < 1e-8)
  const id = symbolID('api/services/inventory.py', 'reserve_stock')
  const src = transform(bounds(scene, id), focus(scene, id, s))
  assert.equal(Math.round(middle(src).x), s.w / 2)
  assert(Math.abs(middle(src).y - s.h / 2) < 0.1)
})
test('every file line appears in exactly one spatial source block', () => {
  const scene = createScene(demo)
  for (const tile of scene.tiles.values()) {
    const it = demo.items.get(tile.id)!
    if (it.kind !== 'file') continue
    const content = sheet(demo, it, tile.box)
    let n = 1
    for (const block of content.blocks) {
      assert.equal(block.start, n)
      n = block.end + 1
    }
    assert.equal(n, content.lines.length + 1)
  }
})
test('folders, aliases, TS imports and Python decorators resolve to project definitions', () => {
  const model = buildModel({
    title: 'real',
    inputs: [
      { path: 'src/lib.ts', text: 'export const parse = (a: number) => a + 1' },
      {
        path: 'src/index.ts',
        text: "import {parse as read} from './lib.js'; function main() {return read(42)}",
      },
      {
        path: 'app/run.py',
        text: 'from .x import foo as bar\n@api.get("/go")\ndef launch():\n    return bar()',
      },
      { path: 'app/x.py', text: 'def foo():\n    return True' },
    ],
  })
  assert.deepEqual(
    model.links
      .filter((l) => l.kind === 'calls')
      .map((l) => l.to)
      .sort(),
    ['sym:app/x.py#foo', 'sym:src/lib.ts#parse'],
  )
  assert.equal(model.items.get('sym:app/run.py#launch')!.span!.start, 2)
})
test('Compose service associations and external service units are visible and inspectable', () => {
  const model = buildModel({
    title: 'demo',
    inputs: [
      {
        path: 'docker-compose.yml',
        text: 'services:\n  worker:\n    build: ./jobs\n    depends_on: [db]\n  db:\n    image: postgres:16\n    ports: ["5432:5432"]\n',
      },
      { path: 'jobs/run.py', text: 'def go():\n    return 1' },
      {
        path: 'attached/queue.service',
        text: '[Service]\nExecStart=/srv/q --port 4512',
        external: true,
      },
    ],
  })
  assert.equal(model.items.get('file:jobs/run.py')!.parent, 'svc:worker')
  assert.equal(model.items.get('svc:db')!.port, '5432')
  assert.equal(model.items.get('svc:queue')!.port, '4512')
  assert.equal(model.links[0].to, 'svc:db')
  assert.equal(model.links[0].label, 'depends_on')
})
test('ignore common secrets, dependencies, binary types and generated directories', () => {
  for (const name of [
    'a/.env',
    'keys/id_rsa',
    'db/private_key.json',
    'node_modules/a.js',
    '.git/x.py',
    'repo/build/a.ts',
    'a.min.js',
    'binary.bin',
    'abc/../x.py',
    'secret.yaml',
    'api/credentials.json',
  ])
    assert(!eligible(name), name)
  for (const name of ['views/App.tsx', 'a.service', 'nginx.conf', 'database/schema.sql', 'jobs/run.py'])
    assert(eligible(name), name)
})
test('declarations inside comments do not become bogus Python functions', () => {
  const facts = analyzeFile(
    'a.py',
    '# def nope(): pass\ns = "def fake(): pass"\nclass Thing:\n    def real(self):\n        pass',
  )
  assert.deepEqual(
    facts.defs.map((d) => d.name),
    ['Thing', 'real'],
  )
})
test('large trees stay nested without overlaps and are independent of scan order', () => {
  const inputs = Array.from({ length: 750 }, (_, i) => ({
    path: 'src/area-' + (i % 32) + '/group-' + (i % 5) + '/lib-' + i + '.ts',
    text: 'export function check(){return true}',
  }))
  const scene = createScene(buildModel({ title: 'Large', inputs }))
  const other = createScene(buildModel({ title: 'Large', inputs: [...inputs].reverse() }))
  for (const t of scene.tiles.values()) {
    assert.deepEqual(t.box, other.tiles.get(t.id)!.box)
    for (const c of t.children) {
      assert(c.box.x >= t.box.x - 1e-6 && c.box.y >= t.box.y - 1e-6)
      assert(c.box.x + c.box.w <= t.box.x + t.box.w + 1e-6)
      assert(c.box.y + c.box.h <= t.box.y + t.box.h + 1e-6)
      for (const d of t.children)
        if (c !== d)
          assert(
            c.box.x + c.box.w <= d.box.x ||
              c.box.y + c.box.h <= d.box.y ||
              d.box.x + d.box.w <= c.box.x ||
              d.box.y + d.box.h <= c.box.y,
          )
    }
  }
})
