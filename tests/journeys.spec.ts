import { test, expect, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first()
async function start(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
}
test('checkout has independent destinations and every piece of evidence opens on its cited line', async ({
  page,
}) => {
  await start(page)
  await button(page, 'POST /api/checkout').click()
  await expect(page.locator('.journey-steps .hop')).toHaveCount(9)
  await expect(page.locator('.journey-gaps')).toHaveCount(0)
  await expect(page.locator('.wire-label')).toHaveText(['HTTP', 'Proxy', 'SQL'])
  await button(page, 'Start journey').click()
  const hot = page.locator('.mini-line.highlight-line')
  await expect(hot).toContainText('Place order')
  await page.keyboard.press(']')
  await expect(hot).toContainText("fetch('/api/checkout'")
  await button(page, 'Next step').click()
  await expect(hot).toContainText('proxy_pass http://api')
  await button(page, 'Read Upstream address in nginx/nginx.conf at line 4').click()
  await expect(page.locator('.reader-line.hot')).toContainText('server api:8000')
  await button(page, 'Show on map').click()
  await expect(hot).toContainText('server api:8000')
  await expect(page.locator('.hop.current')).toHaveClass(/proxy/)
  const hops = page.locator('.hop-button')
  let refs = 0
  for (let i = 0; i < (await hops.count()); i++) {
    await hops.nth(i).click()
    const cards = page.locator('.hop-proof .evidence-line')
    const count = await cards.count()
    expect(count).toBeGreaterThan(0)
    for (let c = 0; c < count; c++) {
      const card = cards.nth(c)
      const [file, line] = (await card.locator('small').innerText()).split(':')
      if (c === 0) await expect(hot).toBeInViewport()
      await card.click()
      await expect(page.locator('.reader-title span')).toHaveText(file)
      await expect(page.locator('.reader-line.hot .line-num')).toHaveText(line)
      await expect(page.locator('.reader-line.hot')).toBeInViewport()
      await page.keyboard.press('Escape')
      refs++
    }
  }
  expect(refs).toBeGreaterThan(18)
  await expect(hot).toContainText('CREATE TABLE products')
  await page.getByRole('combobox', { name: 'Journey destination' }).selectOption('1')
  await expect(hot).toContainText('CREATE TABLE orders')
  await expect(page.locator('.journey-steps')).not.toContainText('reserve_stock')
  await button(page, 'Previous step').click()
  await expect(hot).toContainText('INSERT INTO orders')
  await expect(page.locator('.hop-proof')).toContainText('api/services/orders.py')
  await button(page, 'Overview').click()
  await expect(page.locator('.percent')).toHaveText('100%')
  await expect(page.locator('.wire-label').filter({ hasText: 'SQL' })).toHaveCount(1)
  await page.locator('.wire-label').filter({ hasText: 'SQL' }).click()
  await expect(page.locator('.hop.current')).toHaveClass(/table/)
  await expect(hot).toContainText('CREATE TABLE orders')
})
test('attaching the missing service and proxy resolves a partial request in place', async ({
  page,
}, info) => {
  const dir = info.outputPath('shop')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'index.js'),
    'function pay(){ return fetch("/store/cart") }\nbtn.addEventListener("click", pay)',
  )
  await writeFile(
    join(dir, 'shop.py'),
    '@app.get("/cart")\ndef cart():\n    return db.execute("SELECT * FROM basket")',
  )
  await writeFile(join(dir, 'schema.sql'), 'CREATE TABLE basket(sku text);')
  await start(page)
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || !req.url().startsWith('http://127.0.0.1:47173/')) sent.push(req.url())
  })
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('shop')
  await button(page, 'GET /store/cart').click()
  await expect(page.locator('.journey-gaps')).toContainText('No matching HTTP handler')
  await expect(page.locator('.source-evidence')).toContainText('Deployment unverified')
  await expect(page.locator('.hop.handler')).toHaveCount(0)
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Attach configuration').click(),
  ])
  await picker.setFiles([
    {
      name: 'shop.service',
      mimeType: 'text/plain',
      buffer: Buffer.from('[Service]\nExecStart=/usr/bin/uvicorn shop:app --port 9002'),
    },
    {
      name: 'shop.conf',
      mimeType: 'text/plain',
      buffer: Buffer.from('server {\n location /store/ { proxy_pass http://127.0.0.1:9002/; }\n}'),
    },
  ])
  await expect(page.locator('.hop.table')).toContainText('basket')
  await expect(page.locator('.journey-gaps')).toHaveCount(0)
  await expect(page.locator('.hop.event')).toContainText('click')
  await page.locator('.hop.service .hop-button').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('shop:app --port 9002')
  await expect(page.locator('.hop-proof')).toContainText('attached/shop.service:2')
  expect(sent).toEqual([])
})
test('schema inspection starts on the branch using the selected table', async ({ page }) => {
  await start(page)
  await page.locator('[data-node="sym:postgres/schema.sql#orders"]').first().click()
  await button(page, 'POST /api/checkout').click()
  await expect(page.getByRole('combobox', { name: 'Journey destination' })).toHaveValue('1')
  await expect(page.locator('.hop.call')).toContainText('create_order')
})
test('on a phone the map, reader and compact step controls stay connected', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await start(page)
  await button(page, 'Show explorer').click()
  await button(page, 'POST /api/checkout').click()
  await button(page, 'Start journey').click()
  await expect(page.locator('.compact-journey')).toBeInViewport()
  await button(page, 'Next step').click()
  await expect(page.locator('.compact-name')).toContainText('2 / 9')
  await button(page, 'Read step source').click()
  await expect(page.locator('.reader-line.hot')).toContainText('fetch(')
  await page.keyboard.press('Escape')
  await page.locator('.compact-name').click()
  await expect(page.locator('.hop.current')).toContainText('Cart.tsx:8')
  expect(await page.locator('.journey-rail').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  )
})
test('copying the selected branch includes references and excludes other operations and source contents', async ({
  page,
}) => {
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:47173' })
  await start(page)
  await button(page, 'POST /api/checkout').click()
  await page.getByRole('combobox', { name: 'Journey destination' }).selectOption('1')
  await button(page, 'Copy journey references').click()
  await expect(button(page, 'Copied')).toBeVisible()
  const report = await page.evaluate(() => navigator.clipboard.readText())
  expect(report).toContain('POST /api/checkout → INSERT INTO orders')
  expect(report).toContain('Browser event · Place order')
  expect(report).toContain('nginx/nginx.conf:12')
  expect(report).toContain('api/orbit.service:7')
  expect(report).toContain('api/services/orders.py:8')
  expect(report).toContain('postgres/schema.sql:8')
  expect(report).not.toMatch(
    /reserve_stock|inventory.py|UPDATE products|postgresql:\/\/|onClick=|VALUES \(/,
  )
})
test('a conflicting unit opens as review evidence, separately from verified steps', async ({ page }) => {
  await start(page)
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Attach configuration').click(),
  ])
  await picker.setFiles({
    name: 'another.service',
    mimeType: 'text/plain',
    buffer: Buffer.from('[Service]\nExecStart=/bin/uvicorn api.main:app --port 8000'),
  })
  await expect(page.locator('.stats')).toContainText('19 files')
  await button(page, 'POST /api/checkout').click()
  await expect(page.locator('.journey-gaps')).toContainText('Several service units')
  await expect(page.locator('.hop.handler')).toHaveCount(0)
  await button(page, 'Read Candidate startup command in attached/another.service at line 2').click()
  await expect(page.locator('.reader-line.hot')).toContainText('uvicorn api.main:app')
  await expect(page.locator('.reader-title span')).toHaveText('attached/another.service')
})
test('filtering a larger import locates a query and attaching its schema fills in the last step', async ({
  page,
}, info) => {
  const dir = info.outputPath('catalog')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'search.js'),
    Array.from({ length: 9 }, (_, i) => 'fetch("/item/' + i + '")').join('\n'),
  )
  await writeFile(
    join(dir, 'store.py'),
    Array.from(
      { length: 9 },
      (_, i) =>
        '@app.get("/item/' +
        i +
        '")\ndef item_' +
        i +
        '():\n    return db.execute("SELECT * FROM bucket_' +
        i +
        '")',
    ).join('\n'),
  )
  await writeFile(
    join(dir, 'catalog.service'),
    '[Service]\nExecStart=/usr/bin/uvicorn store:app --port 8450',
  )
  await writeFile(
    join(dir, 'nginx.conf'),
    'server { location /item/ { proxy_pass http://127.0.0.1:8450; } }',
  )
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('catalog')
  const rows = page.locator('.journey-link')
  await expect(rows).toHaveCount(6)
  await page.getByLabel('Filter journeys').fill('bucket_8')
  await expect(rows).toHaveCount(1)
  await button(page, 'GET /item/8').click()
  await expect(page.locator('.journey-gaps')).toContainText('No schema definition for bucket_8')
  await expect(page.locator('.hop.sql')).toContainText('bucket_8')
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Attach configuration').click(),
  ])
  await picker.setFiles({
    name: 'items.sql',
    mimeType: 'text/plain',
    buffer: Buffer.from('-- user data\nCREATE TABLE bucket_8(id int);'),
  })
  await expect(page.locator('.hop.table')).toContainText('bucket_8')
  await expect(page.locator('.journey-gaps')).toHaveCount(0)
  await page.locator('.hop.table .hop-button').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('CREATE TABLE bucket_8')
  await expect(page.locator('.hop-proof')).toContainText('attached/items.sql:2')
})

test('browser, tests and jobs are separated and filters survive following a hook to its declaration', async ({
  page,
}, info) => {
  const dir = info.outputPath('library')
  for (const d of ['web', 'tests', 'jobs']) await mkdir(join(dir, d), { recursive: true })
  await writeFile(
    join(dir, 'web', 'Page.jsx'),
    `import {useShelf} from "./service"
function Page(){
  const data=useShelf('books')
  return <button onClick={()=>fetch('/ping')}>Health</button>
}`,
  )
  await writeFile(
    join(dir, 'web', 'service.js'),
    `import {useEffect} from "react"
function send(name){return fetch('/v1/'+name)}
export function useShelf(path){useEffect(()=>send(path),[path])}`,
  )
  await writeFile(join(dir, 'tests', 'test_index.py'), 'requests.get("/v1/books")')
  await writeFile(join(dir, 'jobs', 'daily.py'), 'requests.get("/ping")')
  await writeFile(
    join(dir, 'app.py'),
    `@app.get("/v1/books")
def list_books():
    return db.execute("SELECT * FROM books")
@app.get("/ping")
def ping():
    return {"alive": True}
db.executescript("""CREATE TABLE books(id int);""")`,
  )
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('library')
  const origin = page.getByLabel('Journey origin')
  await expect(origin).toHaveValue('browser')
  await expect(page.locator('.journey-link')).toHaveCount(2)
  await expect(page.locator('.result-database strong')).toHaveText('1')
  await expect(page.locator('.result-response strong')).toHaveText('1')
  await page.locator('.result-database').click()
  await expect(page.locator('.journey-link')).toHaveCount(1)
  await button(page, 'GET /v1/books').click()
  await expect(page.locator('.source-evidence')).toContainText('Source complete')
  await expect(page.locator('.source-evidence')).toContainText('Deployment unverified')
  await page.locator('.source-evidence summary').click()
  await page.locator('.evidence-breakdown button').filter({ hasText: 'Table or view' }).click()
  await expect(page.locator('.hop.current')).toHaveClass(/table/)
  await expect(page.locator('.mini-line.highlight-line')).toContainText('CREATE TABLE books')
  await button(page, 'Collapse sidebar').click()
  await page.locator('.compact-name').click()
  await button(page, 'Back to explorer').click()
  await expect(page.locator('.result-database')).toHaveAttribute('aria-pressed', 'true')
  await origin.selectOption('test')
  await expect(page.locator('.journey-link')).toHaveCount(1)
  await expect(page.locator('.journey-link small')).toContainText('Test')
  await origin.selectOption('job')
  await expect(page.locator('.journey-link small')).toContainText('Background job')
  await button(page, 'GET /ping').click()
  await expect(page.locator('.source-evidence')).toContainText('Response verified')
  await expect(page.locator('.hop.event')).toHaveCount(0)
})

test('a conditional CommonJS adapter lets the reader inspect both schemas', async ({ page }, info) => {
  const dir = info.outputPath('visits')
  for (const name of ['web', 'routes', 'db']) await mkdir(join(dir, name), { recursive: true })
  const files = {
    'web/index.js': "form.addEventListener('submit', () => fetch('/visits', {method:'POST'}))",
    'app.js': "const store=require('./routes/store')\napp.post('/visits',store)",
    'routes/store.js':
      "const db = require('../db')\nmodule.exports = async (req,res) => {\n await db.insert(req.body)\n res.end()\n}",
    'db/index.js':
      "if (process.env.USE_SERVER) module.exports = require('./server')\nelse module.exports = require('./local')",
    'db/server.js':
      "const db = createPool()\nfunction setup() { db.query('CREATE TABLE visits(id INT)') }\nfunction insert(row){ db.query('INSERT INTO visits VALUES(?)',row) }\nmodule.exports = {insert}",
    'db/local.js':
      "let db\nfunction setup() {\n db=connect()\n db.run('CREATE TABLE visits(id INT)')\n}\nfunction insert(row){ db.run('INSERT INTO visits VALUES(?)',row) }\nmodule.exports = {insert}",
  }
  for (const [path, content] of Object.entries(files)) await writeFile(join(dir, path), content)
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('visits')
  await button(page, 'POST /visits').click()
  const destinations = page.getByRole('combobox', { name: 'Journey destination' })
  await expect(destinations.locator('option')).toHaveCount(2)
  const schemas = new Set<string>()
  for (const index of ['0', '1']) {
    await destinations.selectOption(index)
    await expect(page.locator('.journey-gaps')).toHaveCount(0)
    await page.locator('.hop-button').last().click()
    await expect(page.locator('.mini-line.highlight-line')).toContainText('CREATE TABLE visits')
    const ref = page.locator('.hop-proof .evidence-line').first()
    await ref.click()
    schemas.add(await page.locator('.reader-title span').innerText())
    await expect(page.locator('.reader-line.hot')).toContainText('CREATE TABLE visits')
    await page.keyboard.press('Escape')
  }
  expect([...schemas].sort()).toEqual(['db/local.js', 'db/server.js'])
})

test('a Flask write restricted to POST stays off the GET journey', async ({ page }, info) => {
  const dir = info.outputPath('entries')
  await mkdir(join(dir, 'web'), { recursive: true })
  await writeFile(
    join(dir, 'web', 'submit.js'),
    "button.addEventListener('click', () => fetch('/entry'))\nform.addEventListener('submit', () => fetch('/entry', {method:'POST'}))",
  )
  await writeFile(
    join(dir, 'routes.py'),
    "@app.route('/entry',methods=('GET','POST'))\ndef entry():\n    if request.method == 'POST':\n        db.execute('INSERT INTO entries VALUES(1)')",
  )
  await writeFile(join(dir, 'schema.sql'), 'CREATE TABLE entries(id int);')
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('entries')
  await button(page, 'GET /entry').click()
  await expect(page.locator('.journey-gaps')).toContainText('HTTP method guard')
  await expect(page.locator('.hop.sql')).toHaveCount(0)
  await button(page, 'Back to explorer').click()
  await button(page, 'POST /entry').click()
  await expect(page.locator('.journey-gaps')).toHaveCount(0)
  await page.locator('.hop.sql .hop-button').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('INSERT INTO entries')
  await expect(page.locator('.hop-proof')).toContainText('HTTP method guard')
  await page.locator('.hop-button').last().click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('CREATE TABLE entries')
})

test('conditional requests switch method, evidence, destinations and copy text together', async ({
  page,
}, info) => {
  const dir = info.outputPath('dispatch')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'web.jsx'),
    `function load(path, payload, method=payload ? "POST" : "GET") {
    return fetch('/'+path, {method,body:payload})
  }
  function Page(){ return <button onClick={()=>{
    const parsed=JSON.parse(text)
    load('queue',parsed)
  }}>Send</button> }`,
  )
  await writeFile(
    join(dir, 'app.py'),
    `@app.post("/queue")
def dispatch():
    db.execute("SELECT * FROM queue")
    return db.execute("INSERT INTO events VALUES (1)")`,
  )
  await writeFile(join(dir, 'schema.sql'), 'CREATE TABLE queue(id int);\nCREATE TABLE events(id int);')
  await page
    .context()
    .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:47173' })
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await expect(page.locator('.project-btn strong')).toHaveText('dispatch')
  await expect(page.locator('.result-database strong')).toHaveText('0')
  await expect(page.locator('.result-conditional strong')).toHaveText('1')
  for (const width of [900, 1120, 1366]) {
    await page.setViewportSize({ width, height: 768 })
    const filters = page.locator('.journey-results button')
    await expect(filters).toHaveCount(4)
    expect(
      await filters.evaluateAll((buttons) => buttons.every((b) => b.scrollWidth <= b.clientWidth + 1)),
    ).toBe(true)
  }
  await expect(page.locator('.result-partial strong')).toHaveText('0')
  await page.locator('.result-conditional').click()
  await expect(page.locator('.journey-link')).toHaveCount(1)
  await button(page, 'POST/GET /queue').click()
  const methods = page.getByRole('group', { name: 'Conditional HTTP method' })
  const positive = methods.getByRole('button', { name: /POST.*truthy/ })
  const negative = methods.getByRole('button', { name: /GET.*falsy/ })
  await expect(positive).toHaveAttribute('aria-pressed', 'true')
  await expect(positive).toContainText('2 table paths')
  await expect(negative).toContainText('No handler')
  await expect(page.locator('.source-evidence')).toContainText('POST · Source complete')
  const destination = page.getByLabel('Journey destination')
  await expect(destination.locator('option')).toHaveCount(3)
  await destination.selectOption('1')
  await page.locator('.hop.table .hop-button').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('CREATE TABLE events')
  await negative.click()
  await expect(destination).toHaveValue('2')
  await expect(page.locator('.journey-head .method')).toHaveText('GET')
  await expect(page.locator('.source-evidence')).toContainText('GET · No matching handler')
  await expect(page.locator('.journey-gaps')).toContainText('No matching GET handler')
  await expect(page.locator('.hop.table,.hop.sql,.hop.handler')).toHaveCount(0)
  await expect(page.locator('.journey-summary')).toContainText('Request only')
  await page.locator('.hop.request .hop-button').click()
  await expect(page.locator('.hop-proof')).toContainText('payload is falsy')
  await button(page, 'Read HTTP method condition in web.jsx at line 1').click()
  await expect(page.locator('.reader-line.hot')).toContainText('payload ? "POST" : "GET"')
  await page.keyboard.press('Escape')
  await button(page, 'Copy journey references').click()
  const report = await page.evaluate(() => navigator.clipboard.readText())
  expect(report).toContain('Selected when payload is falsy')
  expect(report).toContain('No matching GET handler')
  expect(report).not.toContain('schema.sql')
  await positive.click()
  await expect(page.locator('.journey-gaps')).toHaveCount(0)
  await expect(page.locator('.hop.table')).toHaveCount(1)
  await button(page, 'Back to explorer').click()
  await expect(page.locator('.result-conditional')).toHaveAttribute('aria-pressed', 'true')
})

test('computed responses reveal the returned value and grouped supporting evidence', async ({
  page,
}, info) => {
  const dir = info.outputPath('estimate')
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'web.jsx'),
    `function Screen(){ return <button onClick={()=>fetch('/forecast')}>Forecast</button> }`,
  )
  await writeFile(
    join(dir, 'app.py'),
    `@app.get('/forecast')
def forecast():
    from analytics import evaluate
    return evaluate(7)`,
  )
  await writeFile(
    join(dir, 'analytics.py'),
    `import numpy as np
def evaluate(n):
    if n < 0:
        raise ValueError("Negative size")
    return totals(n) | {"size":n}

def totals(n):
    return {"total":float(np.sum(items(n)))}

def items(n):
    return [scale(i) for i in range(n)]

def scale(value):
    return normalize(value) * 2

def normalize(value):
    if value < 0:
        raise ValueError("Negative value")
    return value + 1`,
  )
  await start(page)
  await page.getByLabel('Select repository folder').setInputFiles(dir)
  await button(page, 'GET /forecast').click()
  await expect(page.locator('.one-branch')).toContainText('Computed response')
  await expect(page.locator('.source-evidence')).toContainText('Response verified')
  await expect(page.locator('.hop.call')).toHaveCount(2)
  await expect(page.locator('.hop.sql,.hop.table,.journey-gaps')).toHaveCount(0)
  await page.locator('.hop.response .hop-button').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('return {"total"')
  await expect(page.locator('.hop-proof')).toContainText('computed in memory')
  await page.locator('.proof-file summary').filter({ hasText: 'analytics.py' }).click()
  await button(page, 'Read Return from items in analytics.py at line 11').click()
  await expect(page.locator('.reader-line.hot')).toContainText('range(n)')
})
