import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first()
const node = (p: Page, id: string) => p.locator('[data-node="' + id + '"]').first()
async function start(p: Page) {
  await p.goto('/')
  await expect(node(p, 'svc:web')).toBeVisible()
  await p.evaluate(() => document.fonts.ready)
}
async function find(p: Page, term: string) {
  await p.keyboard.press('Control+k')
  await p.getByRole('textbox', { name: 'Search the map' }).fill(term)
  await p.keyboard.press('Enter')
  await expect(p.locator('dialog')).toHaveCount(0)
}
test('cursor stays fixed through uninterrupted wheel zoom into readable SQL and back', async ({
  page,
}) => {
  await start(page)
  const id = 'file:api/services/inventory.py'
  const b = (await node(page, id).boundingBox())!
  // Chromium exposes mouse-wheel coordinates in integer CSS pixels.
  const x = Math.round(b.x + b.width * 0.31),
    y = Math.round(b.y + b.height * 0.5)
  const anchorX = (x - b.x) / b.width,
    anchorY = (y - b.y) / b.height
  await page.mouse.move(x, y)
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -115)
  await expect(
    page.locator('.mini-line code').filter({ hasText: 'UPDATE products' }).first(),
  ).toBeInViewport()
  await page.waitForTimeout(250)
  const view = (await node(page, id).boundingBox())!
  expect(Math.abs((x - view.x) / view.width - anchorX)).toBeLessThan(0.001)
  expect(Math.abs((y - view.y) / view.height - anchorY)).toBeLessThan(0.001)
  await expect(page.locator('.tree-row.selected')).toContainText('reserve_stock')
  await expect(page.getByRole('heading', { name: /Connections here/ })).toBeVisible()
  const read = await page
    .locator('.mini-line code')
    .filter({ hasText: 'UPDATE products' })
    .first()
    .evaluate((el) => {
      const r = document.createRange()
      r.selectNodeContents(el)
      const b = r.getBoundingClientRect()
      return { font: parseFloat(getComputedStyle(el).fontSize), x: b.left, right: b.right }
    })
  expect(read.font).toBeGreaterThan(12)
  expect(read.x).toBeGreaterThan(209)
  expect(read.right).toBeLessThan(1366)
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 115)
  await expect(page.locator('.percent')).toHaveText('100%')
  const after = (await node(page, id).boundingBox())!
  expect(Math.abs(after.x - b.x) + Math.abs(after.y - b.y)).toBeLessThan(2)
  await expect(page.locator('.wire-label')).toHaveCount(5)
})
test('drag, minimap, zoom controls, fit, and view history', async ({ page }) => {
  await start(page)
  const b = (await node(page, 'svc:api').boundingBox())!
  await page.mouse.move(450, 135)
  await page.mouse.down()
  await page.mouse.move(545, 181, { steps: 8 })
  await page.mouse.up()
  expect((await node(page, 'svc:api').boundingBox())!.x - b.x).toBeCloseTo(95, 0)
  await button(page, 'Previous view').click()
  await expect.poll(async () => Math.round((await node(page, 'svc:api').boundingBox())!.x - b.x)).toBe(0)
  await button(page, 'Next view').click()
  await expect
    .poll(async () => Math.round((await node(page, 'svc:api').boundingBox())!.x - b.x))
    .toBe(95)
  await button(page, 'Zoom in').click()
  await expect(page.locator('.percent')).toHaveText('140%')
  await page.locator('.minimap svg').click({ position: { x: 16, y: 20 } })
  await page.keyboard.press('f')
  await expect(page.locator('.percent')).toHaveText('100%')
})
test('inspector, search, highlighted function and source-to-map locate', async ({ page }) => {
  await start(page)
  await find(page, 'reserve_stock')
  await expect(page.locator('.inspection h2')).toHaveText('reserve_stock')
  await expect(page.locator('.code-piece.emphasized').first()).toBeInViewport()
  await button(page, 'Source').click()
  const viewer = page.getByRole('dialog', { name: 'Source viewer' })
  await expect(viewer).toBeVisible()
  await expect(viewer.locator('.reader-line.hot').first()).toContainText('def reserve_stock')
  await viewer.getByRole('textbox').fill('UPDATE products')
  await expect(viewer.locator('.reader-line.hot')).toContainText('UPDATE products')
  await button(page, 'Show on map').click()
  await expect(page.locator('.mini-line.highlight-line')).toContainText('UPDATE products')
  await expect(page.locator('.mini-line.highlight-line')).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(page.locator('.tree')).toBeVisible()
})
test('guided feature walks every stop and returns to the overview', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page)
  await button(page, 'Checkout').click()
  await expect(page.locator('.path-step')).toHaveCount(7)
  await expect(node(page, 'svc:redis')).toHaveClass(/muted/)
  await button(page, 'Start path').click()
  for (let i = 0; i < 7; i++) {
    await expect(page.locator('.path-step.active em')).toHaveText(String(i + 1))
    await expect(page.locator('.code-piece').first()).toBeVisible()
    await button(page, 'Read source').click()
    await expect(page.locator('.reader-line.hot').first()).toBeInViewport()
    await page.keyboard.press('Escape')
    if (i < 6) await page.keyboard.press(']')
  }
  await button(page, 'Overview').click()
  await expect(page.locator('.percent')).toHaveText('100%')
})
test('links have source evidence and connection visibility is controllable', async ({ page }) => {
  await start(page)
  await page.locator('.wire-label').filter({ hasText: 'SQL' }).click()
  await expect(page.locator('.inspection h2')).toHaveText('API server → PostgreSQL')
  await page.locator('.evidence-line').first().click()
  await expect(page.locator('.reader-line.hot')).toContainText('postgresql://')
  await page.keyboard.press('Escape')
  await button(page, 'Connections').click()
  await button(page, 'None').click()
  await expect(page.locator('.wire')).toHaveCount(0)
  await button(page, 'Connections').click()
  await button(page, 'All').click()
  await expect(page.locator('.wire')).toHaveCount(5)
})
test('user-defined paths and connections survive reload and can be removed', async ({ page }) => {
  await start(page)
  await button(page, 'New feature path').click()
  await page.getByRole('textbox', { name: 'Feature name' }).fill('Audit order creation')
  for (const q of ['reserve_stock', 'create_order']) {
    await page.getByRole('textbox', { name: 'Search the map' }).fill(q)
    await page.keyboard.press('Enter')
  }
  await button(page, 'Save path').click()
  await expect(page.locator('.path-step')).toHaveCount(2)
  await page.reload()
  await button(page, 'Audit order creation').click()
  await button(page, 'Delete path').click()
  await button(page, 'Delete').click()
  await expect(button(page, 'Audit order creation')).toHaveCount(0)
  await node(page, 'file:api/main.py').click()
  await button(page, 'Add connection').click()
  await page.getByRole('textbox', { name: 'Connection label' }).fill('Example link')
  await page.getByRole('textbox', { name: 'Search the map' }).fill('inventory.py')
  await page.keyboard.press('Enter')
  await button(page, 'Save connection').click()
  await expect(page.getByText('Example link', { exact: true })).toBeVisible()
  await page.reload()
  await node(page, 'file:api/main.py').click()
  await button(page, 'Remove manual connection').click()
  await expect(page.getByText('Example link', { exact: true })).toHaveCount(0)
})
test('folder picker infers three real HTTP paths, attaches a service and never uploads the input', async ({
  page,
}) => {
  // Exercise the standard input on browsers without directory handles.
  await page.addInitScript(() =>
    Object.defineProperty(window, 'showDirectoryPicker', { value: undefined }),
  )
  await start(page)
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || !req.url().startsWith('http://127.0.0.1:47173/')) sent.push(req.url())
  })
  await button(page, 'Open repository').click()
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('Choose a folder', { exact: true }).click(),
  ])
  await chooser.setFiles('examples/marketplace')
  await expect(page.locator('.project-btn strong')).toHaveText('marketplace')
  await expect(page.locator('.path-link')).toHaveCount(3)
  await button(page, 'POST /api/checkout').click()
  await expect(page.locator('.path-steps')).toContainText('reserve_stock')
  await button(page, 'Back to explorer').click()
  const [extra] = await Promise.all([
    page.waitForEvent('filechooser'),
    button(page, 'Attach configuration').click(),
  ])
  await extra.setFiles({
    name: 'mail.service',
    mimeType: 'text/plain',
    buffer: Buffer.from('[Service]\nExecStart=/srv/mail --port 7777\n'),
  })
  await expect(node(page, 'svc:mail')).toBeVisible()
  await expect(page.locator('.stats')).toContainText('6 services')
  expect(sent).toEqual([])
})
test('self map is interactive and an actual function can be found in its source', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await start(page)
  await button(page, 'Switch project').click()
  await button(page, 'Explore this app').click()
  await expect(page.locator('.project-btn strong')).toHaveText('Stack to Source')
  await find(page, 'createScene')
  await expect(page.locator('.inspection h2')).toHaveText('createScene')
  await button(page, 'Source').click()
  await expect(page.locator('.reader-line.hot').first()).toContainText('export function createScene')
  await expect(page.locator('.reader-line.hot').first()).toBeInViewport()
  expect(errors).toEqual([])
})
test('folders can be labeled as a service, keep their source paths, and be restored', async ({
  page,
}) => {
  await start(page)
  await button(page, 'Switch project').click()
  await button(page, 'Explore this app').click()
  await expect(page.locator('.project-btn strong')).toHaveText('Stack to Source')
  await page.locator('.tree-label').filter({ hasText: 'src' }).first().hover()
  await button(page, 'Inspect src').click()
  await button(page, 'Map as service').click()
  await page.getByLabel('Display name').fill('Source viewer')
  await page.getByLabel('Role').selectOption('web')
  await page.getByLabel('Port (optional)').fill('99999')
  await expect(button(page, 'Save service')).toBeDisabled()
  await page.getByLabel('Port (optional)').fill('4173')
  await button(page, 'Save service').click()
  await expect(node(page, 'dir:src')).toHaveAttribute('data-kind', 'service')
  await expect(page.locator('.inspection h2')).toHaveText('Source viewer')
  await expect(page.locator('.stats')).toContainText('1 service')
  await find(page, 'createScene')
  await expect(page.locator('.inspection .mono')).toContainText('src/map/layout.ts')
  await button(page, 'Back to explorer').click()
  await page.locator('.tree-label').filter({ hasText: 'Source viewer' }).first().hover()
  await button(page, 'Inspect Source viewer').click()
  await button(page, 'Edit service').click()
  await button(page, 'Restore original').click()
  await expect(node(page, 'dir:src')).toHaveAttribute('data-kind', 'folder')
})
test('help opens the local illustrated guide and keeps the current map in its tab', async ({ page }) => {
  await start(page)
  await button(page, 'Help and shortcuts').click()
  const [guide] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('link', { name: 'Open the illustrated guide' }).click(),
  ])
  await expect(guide.getByRole('heading', { name: 'Stack to Source user guide' })).toBeVisible()
  await expect(guide.getByRole('link', { name: 'Stack to Source License 1.1' })).toHaveAttribute(
    'href',
    '/license.txt',
  )
  const walkthrough = /Watch the Parcel Harbor walkthrough on YouTube/
  const video = await page.getByRole('link', { name: walkthrough }).getAttribute('href')
  expect(video).toMatch(/^https:\/\/youtu\.be\/[\w-]{11}$/)
  await expect(guide.getByRole('link', { name: walkthrough })).toHaveAttribute('href', video!)
  await expect(guide.getByRole('link', { name: 'Alex Haas (@maimedlord)' })).toHaveAttribute(
    'href',
    'https://github.com/maimedlord',
  )
  const author = 'listen_silent@hotmail.com'
  await expect(page.getByRole('link', { name: author })).toHaveAttribute('href', 'mailto:' + author)
  await guide.getByRole('link', { name: 'Professional inquiries' }).click()
  await expect(guide.getByRole('heading', { name: 'About the creator' })).toBeInViewport()
  const inquiries = 'mralexhaas@gmail.com'
  await expect(guide.getByRole('link', { name: inquiries })).toHaveAttribute(
    'href',
    'mailto:' + inquiries,
  )
  await expect(guide.locator('article img')).toHaveCount(2)
  await expect
    .poll(() =>
      guide
        .locator('article img')
        .evaluateAll((elements) =>
          elements.every((el) => (el as HTMLImageElement).naturalWidth === 1440),
        ),
    )
    .toBeTruthy()
  await guide.getByRole('navigation').getByText('Start and stop').click()
  await expect(guide.locator('#start-and-stop')).toBeInViewport()
  await expect(guide.locator('pre').first()).toContainText(
    'git clone https://github.com/maimedlord/stack-to-source.git',
  )
  await guide.setViewportSize({ width: 390, height: 844 })
  expect(await guide.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy()
  await guide.close()
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
})

test('the map identifies its source and serves both the project terms and third-party notices', async ({
  page,
  request,
}) => {
  await start(page)
  await expect(page).toHaveTitle('Stack to Source · System map')
  await expect(page.locator('.wordmark')).toHaveText('Stack to Source')
  await button(page, 'Help and shortcuts').click()
  await expect(page.getByRole('link', { name: 'Created by Alex Haas' })).toHaveAttribute(
    'href',
    'https://github.com/maimedlord',
  )
  await expect(page.getByRole('link', { name: /by maimedlord and contributors/ })).toHaveAttribute(
    'href',
    'https://github.com/maimedlord/stack-to-source',
  )
  await expect(page.getByRole('link', { name: 'License', exact: true })).toHaveAttribute(
    'href',
    '/license.txt',
  )
  await expect(page.getByRole('link', { name: 'Third-party notices' })).toHaveAttribute(
    'href',
    '/third-party-notices.txt',
  )
  const license = await request.get('/license.txt')
  expect(license.status()).toBe(200)
  expect(license.headers()['content-type']).toContain('text/plain')
  const terms = await license.text()
  expect(terms).toBe(await readFile('LICENSE', 'utf8'))
  expect(terms).toContain('Stack to Source License 1.1')
  expect(terms).toContain('No monetization of the Software or its forks')
  expect(terms).toContain('for-profit businesses')
  const text = terms.replace(/\s+/g, ' ')
  expect(text).toContain("charge a client for work on the client's own systems or code")
  expect(text).toContain('Services specifically for the Software')
  expect(text).toContain('support, training or certification')
  expect(text).toContain('Changes to the Software, including fixes, custom features')
  expect(text).toContain('Alex Haas (GitHub user maimedlord)')
  const notices = await (await request.get('/third-party-notices.txt')).text()
  for (const name of [
    '@fontsource-variable/inter',
    '@lezer/python',
    'react-dom',
    'simple-icons',
    'lucide-react',
  ])
    expect(notices).toContain(name)
})
test('the renamed viewer still opens annotations from the original local preview', async ({ page }) => {
  await start(page)
  await node(page, 'file:api/main.py').click()
  await button(page, 'Add connection').click()
  await page.getByRole('textbox', { name: 'Connection label' }).fill('Preserved connection')
  await page.getByRole('textbox', { name: 'Search the map' }).fill('inventory.py')
  await page.keyboard.press('Enter')
  await button(page, 'Save connection').click()
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find((s) => s.startsWith('stack-to-source-v1/Orbit Store/'))!
    localStorage.setItem(key.replace('stack-to-source-v1', 'strata-v1'), localStorage.getItem(key)!)
    localStorage.removeItem(key)
  })
  await page.reload()
  await node(page, 'file:api/main.py').click()
  await expect(page.getByText('Preserved connection', { exact: true })).toBeVisible()
})

test('open a running local project through the switcher or folder dialog', async ({ page, request }) => {
  test.skip(process.platform !== 'linux', 'Linux process records')
  const headers = { 'X-Stack-To-Source-Local': '1' }
  expect((await request.get('/api/viewers')).status()).toBe(403)
  expect(
    (
      await request.get('/api/viewers', { headers: { ...headers, 'Sec-Fetch-Site': 'cross-site' } })
    ).status(),
  ).toBe(403)
  expect(
    (
      await request.get('/api/viewers', { headers: { ...headers, Origin: 'https://example.invalid' } })
    ).status(),
  ).toBe(403)
  const viewers = await (await request.get('/api/viewers', { headers })).json()
  expect(viewers).toContainEqual({ title: 'marketplace', port: 47174 })
  const url = 'http://127.0.0.1:47174/'
  const siblings = await (await request.get(url + 'api/viewers', { headers })).json()
  expect(siblings.some((v: { port: number }) => [47173, 47174].includes(v.port))).toBe(false)
  await start(page)
  await button(page, 'Switch project').click()
  const link = page.getByRole('link', { name: /marketplace.*47174/i })
  await expect(link).toHaveAttribute('href', url)
  await page.keyboard.press('Escape')
  await button(page, 'Open repository').click()
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  const opening = page.waitForEvent('popup')
  await link.click()
  const project = await opening
  await expect(project.locator('.project-btn strong')).toHaveText('marketplace')
  await expect(project.locator('.stats')).toContainText('19 files')
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
})

test('CLI repository and sidecar files, host checks and static asset allowlist', async ({
  page,
  request,
}) => {
  const base = 'http://127.0.0.1:47174'
  await page.goto(base)
  await expect(page.locator('.stats')).toContainText('19 files')
  await expect(page.locator('.project-btn strong')).toHaveText('marketplace')
  expect((await request.get(base + '/api/project')).status()).toBe(403)
  expect(
    (
      await request.get(base + '/api/project', {
        headers: { 'X-Stack-To-Source-Local': '1', Origin: 'https://example.invalid' },
      })
    ).status(),
  ).toBe(403)
  expect(
    (await request.get(base + '/api/project', { headers: { 'X-Stack-To-Source-Local': '1' } })).ok(),
  ).toBeTruthy()
  expect((await request.post(base + '/api/project')).status()).toBe(405)
  expect((await request.get(base + '/server.mjs')).status()).toBe(404)
  expect((await request.get(base + '/src/main.tsx')).status()).toBe(404)
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const r = httpRequest(base + '/', { headers: { Host: 'example.invalid:47174' } }, (s) => {
      s.resume()
      resolve(s.statusCode)
    })
    r.on('error', reject)
    r.end()
  })
  expect(status).toBe(403)
})
for (const [w, h] of [
  [390, 844],
  [1024, 768],
  [1280, 720],
  [1920, 1080],
]) {
  test('controls and service bounds at ' + w + ' × ' + h, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    await start(page)
    await expect(page.locator('.node.service')).toHaveCount(5)
    const bar = await page
      .locator('.topbar')
      .evaluate((el) => ({ width: el.clientWidth, content: el.scrollWidth }))
    expect(bar.content).toBeLessThanOrEqual(bar.width)
    await button(page, 'Switch project').click()
    await expect(button(page, 'Explore this app')).toBeInViewport()
    await page.keyboard.press('Escape')
    const boxes = await page
      .locator('.node.service')
      .evaluateAll((elements) => elements.map((e) => e.getBoundingClientRect().toJSON()))
    for (const b of boxes) {
      expect(b.left).toBeGreaterThan(0)
      expect(b.right).toBeLessThan(w)
      expect(b.top).toBeGreaterThan(0)
      expect(b.bottom).toBeLessThan(h)
    }
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(w)
    await button(page, 'Focus mode').click()
    await expect(page.locator('.topbar')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(page.locator('.topbar')).toBeVisible()
  })
}
