import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { readdirSync, readFileSync } from 'node:fs'
import { buildModel } from '../src/analysis/build'
import { type Model, type Input, fileID } from '../src/model'
import { journeyMap } from '../src/ui/Journeys'

const scan = (inputs: Input[]) => buildModel({ title: 'Customer records', inputs })
const fixture = 'examples/marketplace'
const orbit = readdirSync(fixture, { withFileTypes: true, recursive: true })
  .filter((d) => d.isFile())
  .map((d) => {
    const p = d.parentPath + '/' + d.name
    return { path: p.slice(fixture.length + 1), text: readFileSync(p, 'utf8') }
  })
function assertProof(model: Model) {
  assert.ok(model.journeys.length > 0)
  for (const journey of model.journeys) {
    assert.ok(journey.branches.length > 0)
    for (const b of journey.branches) {
      assert.ok(b.hops.length > 0)
      for (const hop of b.hops) {
        assert.ok(model.items.has(hop.node), hop.node)
        assert.ok(hop.proof.length > 0)
        for (const p of hop.proof) {
          assert.ok(model.items.has(fileID(p.file)), p.file)
          assert.ok(p.label)
          assert.ok(model.files.get(p.file)!.split('\n')[p.line - 1]?.trim(), p.file + ':' + p.line)
        }
      }
    }
  }
}
test('ordinary folder imports produce the full checkout chain without curated paths or sample settings', () => {
  const m = scan(orbit)
  assertProof(m)
  assert.equal(m.journeys.length, 3)
  assert.equal(m.sample, false)
  const j = m.journeys.find((j) => j.name === 'POST /api/checkout')!
  assert.ok(j.matched)
  assert.deepEqual(
    j.branches.map((b) => b.name),
    ['UPDATE products', 'INSERT INTO orders'],
  )
  const [stock, order] = j.branches
  assert.deepEqual(stock.gaps, [])
  assert.deepEqual(
    stock.hops.map((h) => [h.kind, h.proof[0].file, h.proof[0].line]),
    [
      ['event', 'web/pages/Cart.tsx', 18],
      ['request', 'web/pages/Cart.tsx', 8],
      ['proxy', 'nginx/nginx.conf', 12],
      ['service', 'api/orbit.service', 7],
      ['mount', 'api/main.py', 5],
      ['handler', 'api/routes/checkout.py', 19],
      ['call', 'api/services/inventory.py', 1],
      ['sql', 'api/services/inventory.py', 8],
      ['table', 'postgres/schema.sql', 1],
    ],
  )
  assert.deepEqual(
    stock.hops[1].proof.map((p) => p.line),
    [8, 9, 7],
  )
  assert.deepEqual(
    stock.hops[2].proof.map((p) => p.line),
    [12, 11, 3, 4],
  )
  assert.deepEqual(
    stock.hops[6].proof.map((p) => p.line),
    [1, 23, 4],
  )
  assert.deepEqual(
    stock.hops[7].proof.map((p) => [p.file, p.line]),
    [
      ['api/services/inventory.py', 8],
      ['api/services/inventory.py', 6],
      ['api/routes/checkout.py', 21],
      ['api/routes/checkout.py', 3],
      ['api/database.py', 5],
      ['postgres/postgresql.conf', 2],
    ],
  )
  assert.equal(order.hops.at(-1)?.proof[0].line, 8)
  assert.equal(order.hops.at(-3)?.title, 'create_order')
  assert.ok(order.hops.every((h) => !h.title.includes('stock')))
  assert.ok(stock.hops.every((h) => !h.title.includes('order') || h.kind === 'event'))
  const draw = journeyMap({ kind: 'journey', journey: j, index: -1, branch: 0 })
  assert.ok(draw.path.steps.includes(fileID('api/orbit.service')))
  assert.ok(!draw.path.steps.includes(fileID('api/services/orders.py')))
  assert.ok(
    draw.links.some((l) => l.from === 'file:nginx/nginx.conf' && l.to === 'file:api/orbit.service'),
  )
  assert.ok(!draw.links.some((l) => l.from.includes('Cart.tsx') && l.to.includes('checkout.py')))
  assert.ok(draw.links.every((l) => l.evidence && l.journeyStep))
  assert.deepEqual(scan(orbit.slice().reverse()).journeys, m.journeys)
  const cache = m.journeys
    .find((j) => j.name === 'GET /api/profile')!
    .branches.find((b) => b.name === 'cache.get')!
  assert.ok(cache.hops.at(-1)!.proof.some((p) => p.file === 'api/services/sessions.py' && p.line === 3))
  assert.equal(
    m.journeys.find((j) => j.name === 'GET /api/products')?.branches[0].hops[0].title,
    'Find products',
  )
})
const web = {
  path: 'ui/Pay.tsx',
  text: `import {send} from './transport'
export function Pay(){
  function confirm(){
    return send()
  }
  return <button onClick={confirm}>Pay</button>
}`,
}
const client = {
  path: 'ui/transport.ts',
  text: `export function send() {
  return fetch('/shop/invoices/41?audit=1', {
    method: 'POST'
  })
}`,
}
const nginx = {
  path: 'attached/shop.conf',
  external: true,
  text: `server {
 listen 8080;
 location / { proxy_pass http://localhost:9999; }
 location ^~ /shop/ {
   # proxy_pass http://localhost:8888;
   proxy_pass http://127.0.0.1:8151/v1/;
 }
}`,
}
const unit = {
  path: 'attached/billing.service',
  external: true,
  text: `[Service]
WorkingDirectory=/srv/shop/backend
ExecStart=/venv/bin/gunicorn --bind 127.0.0.1:8151 app.entry:application`,
}
const main = {
  path: 'backend/app/entry.py',
  text: `from .api import router as sales
application = FastAPI()
application.include_router(sales, prefix="/v1")`,
}
const routes = {
  path: 'backend/app/api.py',
  text: `from .repo import mark as update
router = APIRouter(prefix="/invoices")
@router.post("/{invoice_id}")
def pay(invoice_id: int):
    return update(invoice_id)`,
}
const data = {
  path: 'backend/app/repo.py',
  text: `def mark(invoice_id):
    return db.execute("""
        UPDATE billing.invoices
        SET paid = true WHERE id = %s
    """, (invoice_id,))`,
}
const schema = {
  path: 'sql/init.sql',
  text: '-- schema\nCREATE TABLE billing.invoices(id int, paid bool);',
}
const project = [web, client, nginx, unit, main, routes, data, schema]
function change(file: Input, replacement: string) {
  return project.map((f) => (f === file ? { ...file, text: replacement } : f))
}
function journey(inputs: Input[]) {
  const m = scan(inputs)
  assertProof(m)
  return m.journeys[0]
}
test('JSX and an imported request cross a rewritten location, gunicorn, a router prefix and a parameterized route', () => {
  const m = scan([
    ...project,
    { path: 'elsewhere/main.py', text: '@app.post("/v1/invoices/41")\ndef pay(): pass' },
  ])
  assertProof(m)
  const j = m.journeys[0]
  assert.equal(j.name, 'POST /shop/invoices/41')
  const b = j.branches[0]
  assert.deepEqual(b.gaps, [])
  assert.deepEqual(
    b.hops.map((h) => h.kind),
    ['event', 'call', 'request', 'proxy', 'service', 'mount', 'handler', 'call', 'sql', 'table'],
  )
  assert.equal(b.hops[1].title, 'send')
  assert.equal(b.hops[3].proof[0].line, 6)
  assert.match(b.hops[3].detail, /\/v1\/invoices\/41/)
  assert.equal(b.hops[4].proof[0].line, 3)
  assert.equal(b.hops[5].proof[0].line, 3)
  assert.equal(b.hops[6].title, 'pay')
  assert.equal(b.hops[7].title, 'mark')
  assert.deepEqual(
    b.hops[7].proof.map((p) => p.line),
    [1, 5, 1],
  )
  assert.equal(b.hops[8].proof[0].line, 3)
  assert.equal(b.hops[9].proof[0].line, 2)
  assert.ok(m.paths[0].steps.includes(fileID(unit.path)))
})
test('an unverifiable deployment cannot silently fall back to an unrelated HTTP route', () => {
  const checks: [Input[], RegExp][] = [
    [change(unit, unit.text.replace('8151', '8152')), /port conflicts/],
    [change(unit, unit.text.replace(':application', ':other')), /not registered/],
    [[...project, { ...unit, path: 'attached/other.service' }], /several service units/i],
    [change(nginx, nginx.text.replace('127.0.0.1:8151', '$host')), /variable/],
    [
      change(
        nginx,
        nginx.text.replace('127.0.0.1:8151', 'pool') +
          '\nupstream pool { server localhost:8151; server localhost:9999; }',
      ),
      /multiple/,
    ],
    [
      change(
        nginx,
        nginx.text.replace('^~', '').replace('# proxy_pass', 'rewrite ^/shop /(.*); # proxy_pass'),
      ),
      /rewrite/,
    ],
    [change(client, client.text.replace("'POST'", 'verb')), /dynamic/],
    [change(client, client.text.replace("'POST'", "'DELETE'")), /handler/],
    [
      [
        ...project,
        { path: 'attached/another.conf', text: 'server { location /shop/ { proxy_pass http://api; } }' },
      ],
      /multiple nginx servers/i,
    ],
  ]
  for (const [input, reason] of checks) {
    const j = journey(input)
    assert.equal(j.matched, false, String(reason))
    assert.match(j.branches[0].gaps.join(' '), reason)
    assert.ok(!j.branches[0].hops.some((h) => h.kind === 'sql' || h.kind === 'handler'))
  }
})
test('assigned schema names select only the right table and ambiguous or absent schemas leave the SQL visible', () => {
  const decoy = { path: 'old/schema.sql', text: 'CREATE TABLE legacy.invoices(id int);' }
  const right = journey([...project, decoy]).branches[0]
  assert.equal(right.hops.at(-1)!.proof[0].file, schema.path)
  const missing = journey([...project.filter((f) => f !== schema), decoy]).branches[0]
  assert.equal(missing.hops.at(-1)!.kind, 'sql')
  assert.match(missing.gaps.join(' '), /schema definition/)
  const both = journey([...change(data, data.text.replace('billing.', '')), decoy]).branches[0]
  assert.equal(both.hops.at(-1)!.kind, 'sql')
  assert.match(both.gaps.join(' '), /several/i)
})
test('an absent browser event and schema leave source gaps independent of deployment', () => {
  const b = journey([
    { path: 'web/request.js', text: 'fetch("/articles")' },
    {
      path: 'api/app.py',
      text: '@app.get("/articles")\ndef items():\n    return db.execute("SELECT title FROM articles")',
    },
  ]).branches[0]
  assert.deepEqual(
    b.hops.map((h) => h.kind),
    ['request', 'handler', 'sql'],
  )
  assert.match(b.gaps.join(' '), /browser event.*schema/)
  assert.doesNotMatch(b.gaps.join(' '), /Nginx|systemd/)
  assert.equal(b.status, 'partial')
})
test('database calls carry execution and literal references without turning comments, prose or unused SQL into destinations', () => {
  const req = { path: 'ui/page.js', text: 'fetch("/totals")' }
  const app = {
    path: 'api/app.py',
    text: `TOTALS = """
    SELECT customer.id, count(*)
    FROM accounts AS customer
    JOIN orders ON orders.account_id = customer.id
    WHERE orders.note <> 'FROM ghosts' -- JOIN private
    GROUP BY customer.id
"""
@app.get("/totals")
def totals():
    """SELECT name FROM docstring"""
    # db.execute("UPDATE private SET cost = 1")
    ignored = "SELECT * FROM abandoned"
    print("SELECT 1 FROM literal")
    return db.execute(text(TOTALS))`,
  }
  const schema = {
    path: 'db/init.sql',
    text: `/* CREATE TABLE accounts(x int); */
CREATE TABLE accounts(id int); CREATE TABLE orders(account_id int);
CREATE TABLE abandoned(id int);`,
  }
  const j = journey([req, app, schema])
  assert.equal(j.branches.length, 2)
  assert.deepEqual(
    j.branches.map((b) => b.hops.at(-1)?.title),
    ['accounts', 'orders'],
  )
  assert.deepEqual(
    j.branches[0].hops.at(-2)?.proof.map((p) => p.line),
    [3, 14, 2],
  )
  assert.deepEqual(
    j.branches[1].hops.at(-2)?.proof.map((p) => p.line),
    [4, 14, 2],
  )
  const dynamic = journey([
    req,
    { ...app, text: app.text.replace('def totals():', 'def totals(TOTALS):') },
    schema,
  ])
  assert.ok(!dynamic.branches[0].hops.some((h) => h.kind === 'sql'))
  const rebound = journey([
    req,
    { ...app, text: app.text.replace('    return db', '    TOTALS = build_query()\n    return db') },
    schema,
  ])
  assert.ok(!rebound.branches[0].hops.some((h) => h.kind === 'sql'))
})

test('an Express router with an imported handler can reach a query with named, quoted relations', () => {
  const j = journey([
    { path: 'web/pay.js', text: 'axios.delete("/v2/lines/5")' },
    { path: 'api/index.js', text: 'import {router as carts} from "./api"\napp.use("/v2", carts)' },
    {
      path: 'api/api.js',
      text: 'import {remove as discard} from "./data"\nrouter.delete("/lines/:sku", discard)',
    },
    {
      path: 'api/data.js',
      text: `export function remove(req, res) {
    const stmt = 'DELETE FROM "store"."lines" WHERE sku = $1'
    return pool.query(stmt, [req.params.sku])
  }`,
    },
    { path: 'db/init.sql', text: 'CREATE TABLE "store"."lines" (sku text);' },
  ])
  const b = j.branches[0]
  assert.equal(b.name, 'DELETE FROM store.lines')
  assert.deepEqual(
    b.hops.map((h) => h.kind),
    ['request', 'mount', 'handler', 'sql', 'table'],
  )
  assert.deepEqual(
    b.hops[2].proof.map((r) => r.label),
    ['Route registration', 'Handler import', 'Handler definition'],
  )
  assert.deepEqual(
    b.hops[3].proof.map((r) => r.line),
    [2, 3],
  )
})

test('inline JSX and native browser callbacks lead to the correct stacked Python decorators', () => {
  const m = scan([
    {
      path: 'ui/Check.tsx',
      text: `export const Form=()=>{
  return <button onClick={async () => {
    await fetch('/confirm',{method:'POST'})
  }}>Confirm purchase</button>
}`,
    },
    {
      path: 'ui/other.js',
      text: `document.querySelector("form").addEventListener("submit", () =>
  fetch('/review')
)`,
    },
    {
      path: 'api/main.py',
      text: `@app.route('/review')
@app.route('/confirm', methods=['POST', 'PUT'])
async def review():
    return db.execute('SELECT * FROM invoices')`,
    },
    schema,
  ])
  assertProof(m)
  assert.deepEqual(
    m.journeys.map((j) => j.name),
    ['POST /confirm', 'GET /review'],
  )
  const [a, b] = m.journeys.map((j) => j.branches[0].hops)
  assert.equal(a[0].title, 'Confirm purchase')
  assert.equal(a[0].proof[0].line, 2)
  assert.equal(a[1].proof[0].line, 3)
  assert.equal(b[0].title, 'submit')
  assert.equal(b[0].proof[0].line, 1)
  assert.deepEqual(
    a[2].proof.map((p) => p.line),
    [2, 3],
  )
  assert.deepEqual(
    b[2].proof.map((p) => p.line),
    [1, 3],
  )
})
test('request counts are bounded while underlying HTTP references survive the display cap', () => {
  const m = scan([
    {
      path: 'frontend/client.js',
      text: Array.from({ length: 253 }, (_, i) => 'fetch("/api/' + i + '")').join('\n'),
    },
    { path: 'api/main.py', text: '@app.get("/api/{n}")\ndef show(n): pass' },
  ])
  assert.equal(m.journeys.length, 250)
  assert.equal(m.links.filter((l) => l.kind === 'request').length, 253)
  assert.ok(m.warnings.some((w) => w.includes('250')))
})
test('startup continuations keep each line and ambiguous alternatives can be read', () => {
  const split = unit.text
    .replace(' --bind', ' \\\n  --bind')
    .replace(' app.entry:application', ' \\\n  app.entry:application')
  const continued = journey(change(unit, split))
  assert.equal(continued.matched, true)
  assert.deepEqual(
    continued.branches[0].hops.find((h) => h.kind === 'service')!.proof.map((p) => p.line),
    [3, 4, 5, 2],
  )
  const other = { ...unit, path: 'attached/payments.service' }
  const ambiguous = journey([...project, other]).branches[0]
  assert.equal(ambiguous.hops.at(-1)?.kind, 'proxy')
  assert.deepEqual(
    ambiguous.review?.filter((r) => r.line === 3).map((r) => r.file),
    [unit.path, other.path],
  )
  const missing = journey(change(unit, unit.text.replace('app.entry', 'unknown.module'))).branches[0]
  assert.equal(missing.hops.at(-1)?.kind, 'proxy')
  assert.match(missing.gaps.join(' '), /entry point/)
  assert.equal(missing.review?.[0].file, unit.path)
  const mismatch = journey(change(unit, unit.text.replace('8151', '8552'))).branches[0]
  assert.equal(mismatch.review?.[0].line, 3)
})
test('exact locations and explicit loopback ports constrain routing and carry listen evidence', () => {
  const inputs = change(
    nginx,
    nginx.text.replace('^~ /shop/', '= /shop/invoices/41').replace('/v1/;', '/v1/invoices/41;'),
  )
  const j = journey(
    inputs.map((f) =>
      f === client ? { ...f, text: f.text.replace('/shop/', 'http://localhost:8080/shop/') } : f,
    ),
  )
  assert.ok(j.matched)
  assert.ok(j.branches[0].hops.find((h) => h.kind === 'proxy')?.proof.some((p) => p.line === 2))
})
test('a file or directory containing an unused database address cannot become proof of a SQL call', () => {
  const b = journey([
    ...project,
    {
      path: 'backend/database.py',
      text: 'import psycopg\nunused = psycopg.connect("postgresql://postgres:5432/other")',
    },
    { path: 'postgres/postgresql.conf', text: 'port = 5432' },
  ]).branches[0]
  assert.ok(!b.hops.flatMap((h) => h.proof).some((p) => p.file === 'backend/database.py'))
})
test('two connection factories in one handler only contribute to the query that receives each client', () => {
  const b = journey([
    { path: 'web/current.js', text: 'fetch("/status")' },
    {
      path: 'api/main.py',
      text: `from .databases import primary, audit
from .models import status
@app.get("/status")
def show():
    main = primary()
    log = audit()
    log.execute("INSERT INTO visits (code) VALUES (1)")
    return status(main)`,
    },
    {
      path: 'api/databases.py',
      text: `def primary():
    return psycopg.connect("postgresql://db:5432/sales")
def audit():
    return psycopg.connect("postgresql://db:5432/analytics")`,
    },
    {
      path: 'api/models.py',
      text: `def status(connection):
    return connection.execute("SELECT id FROM products")`,
    },
    { path: 'db/schema.sql', text: 'CREATE TABLE products(id int);\nCREATE TABLE visits(code int);' },
  ]).branches
  assert.equal(b.length, 2)
  const addresses = b.map((br) =>
    br.hops.flatMap((h) => h.proof.filter((p) => p.label === 'Database address').map((p) => p.line)),
  )
  assert.deepEqual(addresses, [[4], [2]])
  assert.deepEqual(
    b.map((br) => br.hops.at(-1)!.title),
    ['visits', 'products'],
  )
})
test('cycles terminate, branches stay independent and unrelated external requests do not join the project', () => {
  const app = {
    path: 'api/main.py',
    text: `@app.get("/summary")
def summary():
    return first()
def first():
    second()
    return db.execute("SELECT x FROM names")
def second():
    first()
    return db.execute("SELECT y FROM entries")`,
  }
  const j = journey([
    { path: 'web/app.js', text: 'fetch("https://example.org/summary")\nfetch("/summary")' },
    app,
    { path: 'schema.sql', text: 'CREATE TABLE names(x text);\nCREATE TABLE entries(y int);' },
  ])
  assert.deepEqual(
    j.branches.map((b) => b.hops.map((h) => h.title).filter((n) => ['first', 'second'].includes(n))),
    [['first'], ['first', 'second']],
  )
  assert.equal(j.branches[0].hops[0].proof[0].line, 2)
  assert.deepEqual(
    j.branches.map((b) => b.hops.at(-1)?.title),
    ['names', 'entries'],
  )
})
test('ambiguous routes and tables show real candidate lines and no fabricated step', () => {
  const m = journey([
    ...project,
    { path: 'archive.sql', text: '-- old\nCREATE TABLE billing.invoices(id int);' },
  ]).branches[0]
  assert.equal(m.hops.at(-1)?.kind, 'sql')
  assert.deepEqual(
    m.review?.map((p) => [p.file, p.line]),
    [
      ['archive.sql', 2],
      [schema.path, 2],
    ],
  )
  const double = journey([
    { path: 'web/x.js', text: 'fetch("/account")' },
    ...['x', 'y'].map((p) => ({
      path: p + '/main.py',
      text: '@app.get("/account")\ndef account(): pass',
    })),
  ]).branches[0]
  assert.deepEqual(
    double.review?.map((p) => p.file),
    ['x/main.py', 'y/main.py'],
  )
  assert.equal(double.hops.at(-1)?.kind, 'request')
})
test('an unsupported proxy does not create an unqualified shortcut to a same-name route', () => {
  for (const text of [
    'server { location ~ ^/summary { proxy_pass http://app; } }',
    'server { location /summary { proxy_pass http://app; }',
  ]) {
    const j = journey([
      { path: 'client/c.js', text: 'fetch("/summary")' },
      { path: 'api/a.py', text: '@app.get("/summary")\ndef status(): pass' },
      { path: 'nginx.conf', text },
    ])
    assert.equal(j.matched, false)
    assert.match(j.branches[0].gaps.join(' '), /Nginx/)
  }
})
