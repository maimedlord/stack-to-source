import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { buildModel } from '../src/analysis/build'
import { type Input } from '../src/model'

const scan = (inputs: Input[]) => buildModel({ title: 'Warehouse', inputs })

test('nested FastAPI include_router aliases preserve request and handler line numbers', () => {
  const inputs = [
    {
      path: 'frontend/orders.ts',
      text: 'export function load(orderId: string) {\n  return fetch(`/api/v1/orders/${orderId}?with=items`)\n}',
    },
    {
      path: 'backend/app/main.py',
      text: 'from app.routing import api as public\napp = FastAPI()\napp.include_router(public, prefix="/api")',
    },
    {
      path: 'backend/app/routing.py',
      text: 'from .handlers import orders as o\napi = APIRouter(prefix="/v1")\napi.include_router(\n    o.router,\n    prefix="/orders",\n)',
    },
    {
      path: 'backend/app/handlers/orders.py',
      text: 'router = APIRouter()\n@router.get("/{order_id}")\ndef details(order_id: str):\n    return db.execute("SELECT * FROM orders")',
    },
    { path: 'postgres/schema.sql', text: 'CREATE TABLE orders (id text);' },
  ]
  const model = scan(inputs)
  assert.deepEqual(model.paths[0]?.steps, [
    'sym:frontend/orders.ts#load',
    'sym:backend/app/handlers/orders.py#details',
    'sym:postgres/schema.sql#orders',
  ])
  const target = model.items.get('sym:backend/app/handlers/orders.py#details')!
  assert.equal(target.info, 'GET /api/v1/orders/{order_id}')
  assert.equal(target.span?.start, 2)
  assert.deepEqual(model.links.find((l) => l.kind === 'request')?.evidence, {
    file: 'frontend/orders.ts',
    line: 2,
  })
  assert.deepEqual(scan(inputs.reverse()).paths, model.paths)
})

test('one handler can be mounted more than once and unknown prefixes do not produce a bare route', () => {
  const model = scan([
    {
      path: 'api/main.py',
      text: 'from .handlers import router\napp.include_router(router,prefix="/a")\napp.include_router(router, prefix="/b")',
    },
    {
      path: 'api/handlers.py',
      text: 'router=APIRouter(prefix="/items")\n@router.post("/")\ndef create(): pass',
    },
    {
      path: 'api/dynamic.py',
      text: 'router=APIRouter(prefix=settings.path)\n@router.get("/info")\ndef info(): pass',
    },
    {
      path: 'web/app.js',
      text: 'axios.post("/a/items")\naxios.post("/b/items")\naxios.post("/items")\nfetch("/info")',
    },
  ])
  assert.deepEqual(
    model.paths.map((p) => p.name),
    ['POST /a/items', 'POST /b/items'],
  )
})

test('loopback URLs can match local handlers while external URLs and router cycles are ignored', () => {
  const model = scan([
    {
      path: 'api/main.py',
      text: '@app.get("/stock")\ndef stock(): pass\nx.include_router(y)\ny.include_router(x)\n@x.get("/cycle")\ndef cycle(): pass',
    },
    {
      path: 'web/app.js',
      text: 'fetch("http://127.0.0.1:8080/stock?limit=1")\nfetch("https://vendor.example/stock")\nfetch("/cycle")',
    },
  ])
  assert.deepEqual(
    model.paths.map((p) => p.name),
    ['GET /stock'],
  )
  assert.equal(model.links.filter((l) => l.kind === 'request').length, 1)
})

test('a systemd working directory disambiguates an app module located below the repo root', () => {
  const model = scan([
    {
      path: 'attached/api.service',
      external: true,
      text: '[Service]\nWorkingDirectory=/srv/shop/backend\nExecStart=/srv/venv/bin/uvicorn app.main:app --port 8160',
    },
    { path: 'backend/app/main.py', text: 'app = FastAPI()' },
    { path: 'app/main.py', text: 'app = FastAPI()' },
    { path: 'test/app/main.py', text: 'app = FastAPI()' },
  ])
  assert.equal(model.links.find((l) => l.label === 'ExecStart')?.to, 'file:backend/app/main.py')
})
