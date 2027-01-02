import { test, expect, type Page } from '@playwright/test'

const large = 'http://127.0.0.1:47175/'
const index = (page: Page) => page.getByRole('dialog', { name: 'Repository index' })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const tab = (page: Page, name: string) => index(page).getByRole('button', { name, exact: true })
const review = (page: Page) => page.getByRole('dialog', { name: 'Repository assessment' })
const progress = (page: Page) => page.getByRole('dialog', { name: 'Repository progress' })
async function ready(page: Page) {
  const status = page.locator('.eng-status')
  await expect(status).toHaveText(/Index ready|Repository assessment/, { timeout: 12000 })
  if (await review(page).isVisible()) {
    await review(page)
      .getByRole('button', { name: /^Start (with recommended settings|indexing|anyway)/ })
      .click()
  }
  await expect(status).toContainText('Index ready', { timeout: 12000 })
  await expect(progress(page)).toHaveCount(0)
}
async function openJourney(page: Page) {
  await page.goto(large)
  await ready(page)
  await page
    .locator('.eng-bar')
    .getByRole('button', { name: /Journeys/ })
    .click()
  await index(page)
    .getByRole('button', { name: /POST \/api\/checkout/ })
    .click()
  await expect(page.locator('.journey-steps .hop')).toHaveCount(9)
}

test('engine views keep the existing evidence reader, prefetch and guided zoom', async ({ page }) => {
  const actions: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/api/engine')) actions.push(req.postDataJSON().action)
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await openJourney(page)
  await expect(page.locator('.source-evidence')).toContainText('Source complete')
  await expect.poll(() => actions.includes('source')).toBeTruthy()
  await button(page, 'Start journey').click()
  const hot = page.locator('.mini-line.highlight-line').first()
  await expect(hot).toContainText('Place order')
  await button(page, 'Next step').click()
  await expect(hot).toContainText("fetch('/api/checkout'")
  await button(page, 'Next step').click()
  await expect(hot).toContainText('proxy_pass http://api')
  await button(page, 'Read Upstream address in nginx/nginx.conf at line 4').click()
  await expect(page.locator('.reader-line.hot')).toContainText('server api:8000')
  await button(page, 'Show on map').click()
  await expect(hot).toContainText('server api:8000')
  await button(page, 'Play journey').click()
  await expect(page.locator('.progress-nav span')).toHaveText('4 / 9')
  await expect(hot).toBeVisible()
  await page.locator('.eng-status').click()
  await expect(index(page)).toContainText('Browser → database')
  await expect(index(page)).toContainText('Private session')
  await tab(page, 'Files').click()
  await index(page).getByLabel('Filter').selectOption('symbols')
  await index(page).getByRole('searchbox').fill('checkout')
  await expect(index(page).locator('.eng-row').first()).toBeVisible()
  await index(page).locator('.eng-row').first().click()
  await expect(page.locator('.reader-line.hot')).toBeVisible()
  await page.keyboard.press('Escape')
  await tab(page, 'Services').click()
  await expect(index(page).getByText('Mapped services')).toBeVisible()
  await tab(page, 'End session').click()
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
  await expect(page.locator('.eng-bar')).toHaveCount(0)
  expect(
    await page.evaluate(() => Object.keys(localStorage).some((k) => k.includes('marketplace'))),
  ).toBe(false)
})

test('engine directory maps, resource settings and on-demand journeys', async ({ page }) => {
  await page.goto(large)
  await ready(page)
  await expect(page.locator('.stage .node.service')).toHaveCount(5)
  await page.locator('.tree-label').getByText('api', { exact: true }).click()
  await expect(page.locator('.eng-current')).toHaveText('api')
  await button(page, 'Previous map').click()
  await expect(page.locator('.eng-current')).toHaveCount(0)
  await button(page, 'Settings').click()
  await button(page, 'Large repository settings').click()
  const d = index(page)
  await d.getByLabel(/Find journeys in the background/).uncheck()
  await d.getByLabel('Memory budget (MiB)').fill('512')
  await d.getByLabel(/Analysis workers/).fill('1')
  await tab(page, 'Apply and restart').click()
  await expect(d).toHaveCount(0)
  await ready(page)
  await page.locator('.eng-status').click()
  await expect(d).toContainText('512 MiB indexing budget')
  await tab(page, 'Journeys').click()
  await tab(page, 'Find journeys now').click()
  await expect(d.getByRole('button', { name: /POST \/api\/checkout/ })).toBeVisible({ timeout: 10000 })
})
async function mockFolder(page: Page) {
  await page.addInitScript(() => {
    type Fixture = string | { [key: string]: Fixture }
    const data: Fixture = {
      src: { 'app.ts': "import {greet} from 'demo'\nexport function main(){return greet()}\n" },
      node_modules: { demo: { 'index.ts': 'export function greet(){return 7}' } },
      '.env': 'LOCAL_ONLY_MARKER=1',
      'stream.txt': 'chunk\n'.repeat(208000) + 'end-of-file',
      'image.bin': '\u0000\u0001',
      dist: { 'output.ts': 'export function generated(){}' },
    }
    function handle(name: string, contents: Fixture): unknown {
      if (typeof contents === 'string')
        return {
          kind: 'file',
          name,
          async getFile() {
            const file = new File([contents], name, { lastModified: 1 })
            const slice = file.slice.bind(file)
            file.slice = (start, end) => {
              console.log('fixture-read ' + name)
              return slice(start, end)
            }
            return file
          },
        }
      return {
        kind: 'directory',
        name,
        async *values() {
          for (const [n, v] of Object.entries(contents)) yield handle(n, v)
        },
        async getDirectoryHandle(n: string) {
          return handle(n, contents[n])
        },
        async getFileHandle(n: string) {
          return handle(n, contents[n])
        },
      }
    }
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async (opts: { mode: string }) => {
        if (opts.mode !== 'read') throw Error('Read-only access expected')
        return handle('Large example', data)
      },
    })
  })
  await page.goto('/')
  await button(page, 'Open repository').click()
  await page.getByRole('button', { name: /Large repository engine/ }).click()
}
test('browser picker is opt-in, scope overrides are reversible and protected files require a reveal', async ({
  page,
}) => {
  const reads: string[] = []
  const requests: string[] = []
  page.on('console', (msg) => {
    if (msg.text().startsWith('fixture-read ')) reads.push(msg.text().slice(13))
  })
  page.on('request', (req) => {
    if (req.url().endsWith('/api/engine')) requests.push(req.postDataJSON().action)
    expect(new URL(req.url()).hostname).toBe('127.0.0.1')
  })
  await mockFolder(page)
  const launch = page.getByRole('dialog', { name: 'Large repository engine' })
  await expect(launch.getByLabel(/Application/).first()).toBeChecked()
  await expect(launch.getByLabel(/Save index/)).not.toBeChecked()
  expect(requests).toEqual([])
  await button(page, 'Choose folder').click()
  await expect(review(page)).toBeVisible()
  await expect(review(page)).toContainText('1 in scope')
  await expect(review(page)).toContainText('Known size')
  expect(reads).toEqual([])
  expect(requests).not.toContain('source')
  await ready(page)
  expect(reads).toContain('app.ts')
  expect(reads).not.toContain('index.ts')
  expect(reads).not.toContain('.env')
  await page.locator('.eng-bar').getByRole('button', { name: /Files/ }).click()
  const d = index(page)
  await d.getByText('node_modules', { exact: true }).click({ button: 'right' })
  await tab(page, 'Include in analysis').click()
  await expect.poll(() => reads.includes('index.ts'), { timeout: 9000 }).toBe(true)
  await ready(page)
  await tab(page, 'Files').click()
  await d.getByText('node_modules', { exact: true }).click({ button: 'right' })
  await expect(tab(page, 'Remove inclusion')).toBeVisible()
  await d.getByText('.env', { exact: true }).click()
  await expect(button(page, 'Reveal this file')).toBeVisible()
  expect(reads).not.toContain('.env')
  await button(page, 'Reveal this file').click()
  await expect(page.locator('.reader-body')).toContainText('LOCAL_ONLY_MARKER')
  await page.keyboard.press('Escape')
  await tab(page, 'End session').click()
  await expect.poll(() => requests.includes('close')).toBe(true)
})
test('Complete scope streams a file beyond the parser budget and jumps to its final line', async ({
  page,
}) => {
  await mockFolder(page)
  const launch = page.getByRole('dialog', { name: 'Large repository engine' })
  await launch.getByLabel(/Complete/).check()
  await button(page, 'Choose folder').click()
  await review(page)
    .getByRole('button', { name: /Advanced settings/ })
    .click()
  await review(page).getByLabel('Memory budget (MiB)').fill('512')
  await review(page).getByLabel('Analysis workers').fill('1')
  await ready(page)
  await page.locator('.eng-status').click()
  await expect(index(page)).toContainText('1 streamed')
  await expect(index(page)).toContainText('1 binary')
  await tab(page, 'Files').click()
  await index(page).getByText('stream.txt', { exact: true }).click()
  await button(page, 'Next page').click()
  await expect(button(page, 'Previous page')).toBeEnabled()
  await page.getByLabel('Line number', { exact: true }).fill('208001')
  await button(page, 'Go').click()
  await expect(page.locator('.reader-line.hot')).toContainText('end-of-file')
  await expect(page.locator('.reader-line.hot .line-num')).toHaveText('208001')
  await page.keyboard.press('Escape')
  await tab(page, 'End session').click()
})
test('only an opted-in local server can index its startup root and serve session-bound pages', async ({
  request,
}) => {
  const headers = { 'X-Stack-To-Source-Local': '1' }
  const api = large + 'api/engine'
  const open = { action: 'open', args: { mode: 'local', folder: '../../..' } }
  expect((await request.post('/api/engine', { headers, data: open })).status()).toBe(400)
  expect((await request.post(api, { data: open })).status()).toBe(403)
  expect(
    (
      await request.post(api, { headers: { ...headers, origin: 'http://other.invalid' }, data: open })
    ).status(),
  ).toBe(403)
  expect((await request.get(large + 'engine/analyzer.mjs')).status()).toBe(404)
  const boot = await (await request.get(large + 'api/project', { headers })).json()
  expect(boot.engine).toBe(true)
  expect(boot.inputs).toBeUndefined()
  const { key, status } = await (await request.post(api, { headers, data: open })).json()
  expect(status.title).toBe('marketplace')
  const session = { ...headers, 'X-Stack-Session': key }
  const data = { action: 'source', args: { path: '../../package.json' } }
  expect((await request.post(api, { headers, data })).status()).toBe(410)
  expect((await request.post(api, { headers: session, data })).status()).toBe(400)
  expect((await request.post(api, { headers: session, data: { action: 'close' } })).status()).toBe(200)
  expect((await request.post(api, { headers: session, data: { action: 'status' } })).status()).toBe(410)
})
test('wide browser trees page through every directory without reading excluded files', async ({
  page,
}) => {
  const reads: string[] = []
  page.on('console', (msg) => {
    if (msg.text().startsWith('STAT ')) reads.push(msg.text().slice(5))
  })
  await page.addInitScript(() => {
    function directory(name: string) {
      return {
        kind: 'directory',
        name,
        async *values() {
          if (name === 'wide') {
            yield directory('node_modules')
            yield leaf('app.js')
            return
          }
          if (name === 'node_modules') {
            for (let i = 0; i < 44; i++) yield directory('dep' + i)
            return
          }
          for (let i = 0; i < 94; i++) yield leaf('file' + i + '.js')
        },
        async getDirectoryHandle(n: string): Promise<unknown> {
          return directory(n)
        },
        async getFileHandle(n: string) {
          return leaf(n)
        },
      }
    }
    function leaf(name: string) {
      return {
        kind: 'file',
        name,
        async getFile() {
          console.log('STAT ' + name)
          return new File(['export function run(){return 1}'], name, { lastModified: 1 })
        },
      }
    }
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => directory('wide') })
  })
  await page.goto('/')
  await button(page, 'Open repository').click()
  await page.getByRole('button', { name: /Large repository engine/ }).click()
  await button(page, 'Choose folder').click()
  await ready(page)
  await page.locator('.eng-status').click()
  const d = index(page)
  await expect(d).toContainText('4,137 files')
  expect(new Set(reads)).toEqual(new Set(['app.js']))
  await tab(page, 'Files').click()
  await d.getByRole('searchbox').fill('dep43/file93.js')
  await d.getByText('file93.js', { exact: true }).click()
  await expect(page.locator('.reader-line.hot')).toContainText('function run')
  await page.keyboard.press('Escape')
  await expect(d).toBeVisible()
  expect(reads).toContain('file93.js')
  await tab(page, 'End session').click()
})

test('saved browser indexes are bound to handles, reused and removable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => {
        // Real browser file handles in an isolated origin. No host paths.
        const dir = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle('saved-example', { create: true })
        const file = await dir.getFileHandle('a.ts', { create: true })
        if (!(await file.getFile()).size) {
          const stream = await file.createWritable()
          await stream.write('export function api() {return 2}')
          await stream.close()
        }
        return dir
      },
    })
  })
  await page.goto('/')
  for (let i = 0; i < 2; i++) {
    await button(page, 'Open repository').click()
    await page.getByRole('button', { name: /Large repository engine/ }).click()
    await page.getByLabel(/Save index on this computer/).check()
    await button(page, 'Choose folder').click()
    await ready(page)
    await page.locator('.eng-status').click()
    const d = index(page)
    await expect(d).toContainText(i + ' reused')
    if (!i) {
      await tab(page, 'End session').click()
      await expect(page.locator('.eng-bar')).toHaveCount(0)
    } else {
      await tab(page, 'Settings').click()
      await tab(page, 'Clear saved index…').click()
      await tab(page, 'Clear and restart privately').click()
      await expect(d).toHaveCount(0)
      await ready(page)
      await page.locator('.eng-status').click()
      await expect(d).toContainText('Private session')
      await tab(page, 'End session').click()
    }
  }
})
test('small screens keep file actions and settings accessible without horizontal overflow', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.setViewportSize({ width: 390, height: 810 })
  await page.goto(large)
  await ready(page)
  await button(page, 'Settings').click()
  await expect(page.locator('[aria-label="Settings"] svg').first()).toBeVisible()
  await button(page, 'Large repository settings').click()
  const d = index(page)
  await tab(page, 'Files').click()
  await expect(d.locator('.eng-row').first()).toBeVisible()
  for (const selector of ['.eng-bar', '.eng-body', '.eng-tabs', '.eng-line']) {
    const width = await page
      .locator(selector)
      .first()
      .evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(width).toBeLessThanOrEqual(1)
  }
  await expect(d.locator('.eng-line .icon-btn').first()).toBeInViewport()
  await tab(page, 'End session').click()
  expect(errors).toEqual([])
})

test('a grouped wire opens the original request at its evidence line', async ({ page }) => {
  await page.goto(large)
  await ready(page)
  await page.locator('.wire-label').filter({ hasText: '3 links' }).first().click()
  await button(page, 'View source references').click()
  const rows = page.locator('.eng-connections .evidence-line')
  await expect(rows).toHaveCount(3)
  await rows.first().click()
  await expect(page.locator('.reader-line.hot')).toContainText('fetch(')
  await page.keyboard.press('Escape')
  await page.locator('.eng-status').click()
  await tab(page, 'End session').click()
})
