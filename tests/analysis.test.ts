import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { buildModel } from '../src/analysis/build'
import { fileID, symbolID, type Input, rootID } from '../src/model'
import { createScene, sheet } from '../src/map/layout'
const scan = (inputs: Input[]) => buildModel({ title: 'test-project', inputs })

test('local imports resolve in nested frontend/src and backend/app roots', () => {
  const model = scan([
    { path: 'frontend/src/api/orders.ts', text: 'export function order(id: number) { return id }' },
    {
      path: 'frontend/src/pages/App.tsx',
      text: 'import {order} from "@/api/orders"; export const submit=() => order(42)',
    },
    {
      path: 'backend/app/routes/orders.py',
      text: 'from app.data.orders import save\ndef submit():\n    save(42)',
    },
    { path: 'backend/app/data/orders.py', text: 'def save(id):\n    return id' },
    { path: 'elsewhere/app/data/orders.py', text: 'def save(id):\n    return id' },
  ])
  assert.deepEqual(
    model.links
      .filter((l) => l.kind === 'calls')
      .map((l) => l.to)
      .sort(),
    [symbolID('backend/app/data/orders.py', 'save'), symbolID('frontend/src/api/orders.ts', 'order')],
  )
})
test('parameterized requests can reach prefixed FastAPI endpoints and linked SQL', () => {
  const m = scan([
    { path: 'web/src/item.ts', text: 'export const view = (sku: string) => fetch(`/api/items/${sku}`)' },
    {
      path: 'api/detail.py',
      text: 'router = APIRouter(prefix="/api")\n@router.get("/items/{sku}")\ndef detail(sku):\n    return db.execute("SELECT * FROM products WHERE sku = %s", (sku,))',
    },
    { path: 'postgres/db.sql', text: 'CREATE TABLE products (sku text);' },
  ])
  assert.equal(m.paths.length, 1)
  assert.deepEqual(m.paths[0].steps, [
    'sym:web/src/item.ts#view',
    'sym:api/detail.py#detail',
    'sym:postgres/db.sql#products',
  ])
  assert.equal(m.items.get('sym:api/detail.py#detail')?.info, 'GET /api/items/{sku}')
})
test('ambiguous table names and duplicate routes produce no falsely precise target', () => {
  const m = scan([
    { path: 'web/App.js', text: 'function go(){fetch("/api/test")}' },
    ...['a', 'b'].flatMap((p) => [
      {
        path: p + '/api.py',
        text: '@api.get("/api/test")\ndef load():\n    return db.execute("SELECT * FROM items")',
      },
      { path: p + '/schema.sql', text: 'CREATE TABLE items(id int);' },
    ]),
  ])
  assert(!m.links.some((l) => l.kind === 'uses' || l.kind === 'request'))
  assert.equal(m.paths.length, 0)
})
test('a real client used inside a function connects to the configured service', () => {
  const m = scan([
    {
      path: 'api/session.py',
      text: 'cache = redis.Redis.from_url("redis://redis:6379")\ndef load(key):\n    return cache.get(key)',
    },
    { path: 'attached/redis.conf', external: true, text: 'port 6379' },
  ])
  assert(
    m.links.some(
      (l) =>
        l.kind === 'uses' &&
        l.label === 'cache.get' &&
        l.from === 'sym:api/session.py#load' &&
        l.evidence?.line === 3,
    ),
  )
})
test('systemd unit references, entrypoints and local Nginx upstream use evidence lines', () => {
  const m = scan([
    {
      path: 'attached/web-api.service',
      external: true,
      text: '[Unit]\nRequires=redis.service\n[Service]\nExecStart=/opt/.venv/bin/gunicorn --bind 127.0.0.1:8151 backend.main:app\n',
    },
    { path: 'backend/main.py', text: 'app=App()' },
    {
      path: 'attached/redis.service',
      external: true,
      text: '[Service]\nExecStart=/usr/bin/redis-server',
    },
    { path: 'attached/nginx.conf', external: true, text: 'upstream app { server 127.0.0.1:8151; }\n' },
  ])
  assert(m.links.some((l) => l.label === 'Requires' && l.to === 'svc:redis' && l.evidence?.line === 2))
  assert(
    m.links.some(
      (l) => l.label === 'ExecStart' && l.to === fileID('backend/main.py') && l.evidence?.line === 4,
    ),
  )
  assert(m.links.some((l) => l.kind === 'proxy' && l.to === 'svc:web-api'))
})
test('Compose sections preserve exact file and line numbers even without a code folder', () => {
  const m = scan([
    {
      path: 'compose.yaml',
      text: 'services:\n  app:\n    image: my-app\n    depends_on: [data]\n  data:\n    image: postgres:16\n    ports: ["5432:5432"]\n',
    },
  ])
  const alias = m.items.get('compose:compose.yaml#data')!
  const scene = createScene(m)
  const content = sheet(m, alias, scene.tiles.get(alias.id)!.box)
  assert.equal(m.files.size, 1)
  assert.equal(content.blocks[0].start, 5)
  assert.equal(content.blocks.at(-1)!.end, 7)
  assert.equal(m.items.get(alias.parent!)!.role, 'postgres')
  assert.equal(m.links[0].from, 'compose:compose.yaml#app')
})
test('invalid YAML remains available, and imported markup is inert data', () => {
  const source = 'services: [\n'
  const m = scan([
    { path: 'compose.yml', text: source },
    { path: 'index.html', text: '<script>throw Error()</script>' },
  ])
  assert.equal(m.warnings.length, 1)
  assert.equal(m.files.get('compose.yml'), source)
  assert(m.files.get('index.html')!.includes('throw Error'))
})
test('3,000 files in one directory are grouped without changing source paths', () => {
  const m = scan(
    Array.from({ length: 3000 }, (_, i) => ({
      path: 'fn' + i + '.ts',
      text: 'export function value' + i + '(){ return true }',
    })),
  )
  const root = m.items.get(rootID)!
  assert(root.children.length <= 50)
  assert.equal(root.count, 3000)
  const scene = createScene(m)
  for (let i = 0; i < 3000; i++) {
    const name = 'fn' + i + '.ts',
      id = fileID(name)
    const it = m.items.get(id)!
    assert.equal(it.file, name)
    assert.equal(m.items.get(it.parent!)!.kind, 'group')
    assert(scene.tiles.get(id)!.box.w > 0)
  }
})
