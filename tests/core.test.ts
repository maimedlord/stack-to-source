import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { buildModel } from '../src/analysis/build'
import { analyzeFile } from '../src/analysis/parse'
import { eligible } from '../src/analysis/filter'
import { at, bounds, createScene, focus, home, middle, sheet, transform, world } from '../src/map/layout'
import { interpolate } from '../src/map/useCamera'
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
