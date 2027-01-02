import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { arrival, connectionTime } from './guideClock'

const local = 'http://127.0.0.1:47178'
const large = 'http://127.0.0.1:47177/'
const prefs = 'stack-to-source.ai.v1'
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const click = (page: Page, name: string) => button(page, name).click()
const settings = async (page: Page) => {
  await click(page, 'Settings')
  await click(page, 'AI providers')
}
const save = async (page: Page) => {
  await click(page, 'Save and use')
  await expect(page.getByText('Saved and selected.')).toBeVisible()
}
const localSetup = async (page: Page) => {
  await settings(page)
  await page.getByLabel('Enable AI').check()
  await page.getByLabel('Server address').fill(local)
  await click(page, 'Discover models')
  await expect(page.getByText('Connected · 1 model available')).toBeVisible()
  await expect(page.getByLabel('Model ID')).toHaveValue('local-guide:small')
  await expect(page.locator('.ai-memory')).toContainText('extra for local AI')
  await save(page)
  await click(page, 'Done')
}
const question = (page: Page) => page.getByLabel('Question about the map')
const payload = async (page: Page) => {
  const text = await page.locator('.ai-payload pre').textContent()
  return JSON.parse(JSON.parse(text!).messages[1].content)
}
const review = async (page: Page, q: string) => {
  await question(page).fill(q)
  await click(page, 'Review request')
  await expect(page.locator('.ai-payload')).toBeVisible()
}
const checkout = async (page: Page) => {
  await page
    .getByRole('button', { name: /POST \/api\/checkout/ })
    .first()
    .click()
  await expect(page.locator('.journey-steps .hop')).toHaveCount(9)
  await click(page, 'Ask AI')
}

test('AI starts off, only reviewed references can navigate and follow-ups respect the preview', async ({
  page,
  context,
}) => {
  const calls: string[] = []
  context.on('request', (r) => {
    if (r.url().startsWith(local)) calls.push(r.url())
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto('/')
  await click(page, 'Ask AI')
  await expect(page.locator('.ai-drawer')).toContainText('AI is off')
  expect(calls).toEqual([])
  await click(page, 'Close assistant')
  await localSetup(page)
  await checkout(page)
  await click(page, 'Create a guided walkthrough')
  await click(page, 'Review request')
  const selected = page.locator('.ai-item input')
  await expect(selected).toHaveCount(16)
  expect((await payload(page)).evidence[0].excerpt).toContain('Place order')
  await selected.first().uncheck()
  const sent = await payload(page)
  expect(sent.evidence).toHaveLength(15)
  expect(sent.evidence[0].id).toBe('S2')
  expect(calls.some((s) => s.endsWith('/api/chat'))).toBe(false)
  await expect(page.getByLabel('Start tour when the answer arrives')).toBeChecked()
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-summary')).toContainText('Reviewed 15 items. First: S2.')
  await expect(page.locator('.ai-current')).toContainText('Cart.tsx:8')
  await expect(page.locator('.mini-line.highlight-line').first()).toContainText('fetch')
  await click(page, 'Pause walkthrough')
  await expect(page.locator('.ai-steps li')).toHaveCount(5)
  await expect(page.locator('.ai-response')).toContainText('AI inferred')
  await expect(page.locator('.ai-response')).toContainText('unsupported citation')
  await expect(page.locator('.ai-response')).not.toContainText('invented.ts')
  await expect(page.locator('.ai-facts')).toContainText('Verified')
  await expect(page.locator('.ai-gaps')).toContainText('Unresolved')
  await expect(page.locator('.ai-response')).toContainText('234 in · 45 out')
  await click(page, 'Next AI step')
  await expect(page.locator('.ai-current')).toContainText('nginx.conf')
  await page.setViewportSize({ width: 375, height: 710 })
  await expect(page.locator('.ai-current')).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(375)
  await click(page, 'End walkthrough')
  await page.getByLabel('Include short source excerpts').uncheck()
  await review(page, 'Explain again')
  const next = await payload(page)
  expect(next.previous.answer).toContain('Reviewed 15 items.')
  expect(next.evidence[0]).not.toHaveProperty('excerpt')
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-summary')).toContainText('Follow-up.')
  await click(page, 'Clear AI conversation')
  await expect(page.locator('.ai-response')).toHaveCount(0)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('Explain again')
})

test('encrypted provider reload, key locking, limits and plugin export use a real loopback adapter', async ({
  page,
}) => {
  await page.goto('/')
  await settings(page)
  await page.getByLabel('Enable AI').check()
  await page.getByLabel('Provider type').selectOption('compatible')
  await page.getByLabel('Server address').fill(local + '/v1')
  const code = 'local-fixture-only',
    phrase = 'passphrase for fixture'
  await page.getByLabel('API key (optional)').fill(code)
  await page.getByLabel('Save an encrypted key').check()
  await page.getByLabel('Key passphrase').fill(phrase)
  await click(page, 'Test connection')
  await expect(page.getByText('Connected · 1 model available')).toBeVisible()
  await page.getByText('Usage and spending limits').click()
  await page.getByLabel('Input USD per million tokens').fill('2')
  await page.getByLabel('Output USD per million tokens').fill('3')
  await page.getByLabel('Monthly limit (USD)').fill('0.0001')
  await save(page)
  const stored = await page.evaluate((key) => localStorage.getItem(key)!, prefs)
  expect(stored).not.toContain(code)
  expect(stored).not.toContain(phrase)
  expect(Object.keys(JSON.parse(stored).boxes)).toHaveLength(1)
  await page.getByText('Provider plugin and actions').click()
  const downloaded = page.waitForEvent('download')
  await click(page, 'Export plugin')
  const plugin = await readFile(await (await downloaded).path(), 'utf8')
  expect(Object.keys(JSON.parse(plugin)).sort()).toEqual([
    'actions',
    'adapter',
    'baseURL',
    'model',
    'name',
    'version',
  ])
  expect(plugin).not.toContain(code)
  await page.reload()
  await click(page, 'Ask AI')
  await expect(page.locator('.ai-drawer')).toContainText('Unlock or enter the key')
  await expect(button(page, 'Review request')).toBeDisabled()
  await click(page, 'Close assistant')
  await settings(page)
  await expect(button(page, 'Unlock key')).toBeVisible()
  await page.getByLabel('Key passphrase').fill(phrase)
  await click(page, 'Unlock key')
  await expect(page.getByText('Key unlocked.')).toBeVisible()
  await click(page, 'Done')
  await checkout(page)
  await review(page, 'What is checkout?')
  await expect(page.getByRole('alert')).toContainText('monthly allowance')
  await expect(button(page, 'Send to local model')).toBeDisabled()
  await click(page, 'AI provider settings')
  await page.getByText('Usage and spending limits').click()
  await page.getByLabel('Monthly limit (USD)').fill('1')
  await save(page)
  await click(page, 'Done')
  await review(page, 'What is checkout?')
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-response')).toContainText('234 in · 45 out')
  await click(page, 'AI provider settings')
  await click(page, 'Lock key')
  await expect(button(page, 'Unlock key')).toBeVisible()
  await click(page, 'Forget key')
  await expect(button(page, 'Unlock key')).toHaveCount(0)
  expect(
    await page.evaluate((key) => Object.keys(JSON.parse(localStorage.getItem(key)!).boxes), prefs),
  ).toHaveLength(0)
})

test('index recommendations reserve local memory and cited files can cross map pages', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const panel = page.getByRole('dialog', { name: 'Repository assessment' })
  async function approve() {
    await panel
      .getByRole('button', { name: /^Start (with recommended settings|indexing|anyway)/ })
      .click()
    await expect(page.locator('.eng-status')).toContainText('Index ready', { timeout: 12000 })
    await expect(page.getByRole('dialog', { name: 'Repository progress' })).toHaveCount(0)
  }
  await page.goto(large)
  await expect(panel).toBeVisible({ timeout: 10000 })
  await expect(panel.locator('.ai-capacity')).toHaveCount(0)
  await approve()
  await localSetup(page)
  await page.reload()
  await expect(panel.locator('.ai-capacity')).toContainText('additional reserve', { timeout: 10000 })
  await approve()
  await click(page, 'Ask AI')
  await review(page, 'Explain the entire application to a new developer')
  const overview = await payload(page)
  const names = overview.evidence.map((row: { path: string }) => row.path)
  expect(names).toContain('api/main.py')
  expect(names).toContain('nginx/nginx.conf')
  expect(names.length).toBeLessThanOrEqual(16)
  await click(page, 'Back')
  await review(page, 'Where is checkout?')
  const data = await payload(page)
  expect(data.evidence[0].path).toBe('web/pages/Cart.tsx')
  expect(data.evidence[0].excerpt).toContain('Place order')
  await page.getByLabel('Start tour when the answer arrives').check()
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-current')).toContainText('Cart.tsx:18')
  await click(page, 'Pause walkthrough')
  await click(page, 'Next AI step')
  await expect(page.locator('.ai-current')).toContainText('Cart.tsx:8')
  await expect(page.locator('.mini-line.highlight-line').first()).toContainText('fetch')
  await click(page, 'End walkthrough')
  await page.locator('.ai-read').first().click()
  await expect(page.getByRole('dialog')).toContainText('Place order')
})

test('importing a plugin is inert and contextual menu actions capture the selected map item', async ({
  page,
  context,
}) => {
  const calls: string[] = []
  context.on('request', (r) => {
    if (r.url().startsWith(local)) calls.push(r.url())
  })
  await page.goto('/')
  await settings(page)
  await page.getByLabel('Enable AI').check()
  const input = page.getByLabel('AI plugin file')
  const upload = (plugin: object) =>
    input.setInputFiles({
      name: 'example.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(plugin)),
    })
  const plugin = {
    version: 1,
    adapter: 'ollama',
    baseURL: local,
    model: 'local-guide:small',
    name: 'Review team',
    actions: [{ label: 'Architecture review', instruction: 'Explain the boundaries.' }],
  }
  await upload({ ...plugin, script: 'no script' })
  await expect(page.getByRole('alert')).toContainText('Scripts and keys')
  await upload(plugin)
  await expect(page.getByText('Imported for review.', { exact: false })).toBeVisible()
  expect(calls).toHaveLength(0)
  await save(page)
  await click(page, 'Done')
  await page
    .locator('[data-node]')
    .filter({ hasText: 'Nginx' })
    .first()
    .dispatchEvent('contextmenu', { clientX: 200, clientY: 200 })
  const menu = page.getByRole('group', { name: 'AI actions' })
  await expect(menu).toContainText('Nginx')
  await menu.getByRole('button', { name: 'Architecture review' }).click()
  await expect(question(page)).toHaveValue('Explain the boundaries.')
  await expect(page.locator('.ai-focus')).toContainText('Nginx')
  await click(page, 'Close assistant')
  await page.locator('.wire-hit').first().dispatchEvent('contextmenu', { clientX: 210, clientY: 280 })
  await menu.getByRole('button', { name: 'Explain this connection' }).click()
  await click(page, 'Review request')
  await expect(page.locator('.ai-item').first()).toBeVisible()
  expect(calls).toHaveLength(0)
})

test('local-only prevents cloud discovery, turning AI off in another tab cancels the question', async ({
  page,
  context,
}) => {
  const actions: string[] = []
  context.on('request', (r) => {
    if (r.url().endsWith('/api/ai')) actions.push(r.postDataJSON().action)
  })
  await page.goto('/')
  await settings(page)
  await page.getByLabel('Enable AI').check()
  await page.getByLabel('Provider type').selectOption('openai')
  await click(page, 'Test connection')
  await expect(page.getByRole('alert')).toContainText('Local-only')
  expect(actions).not.toContain('models')
  await click(page, 'Done')
  await localSetup(page)
  await checkout(page)
  await review(page, 'Wait for cancellation')
  await click(page, 'Send to local model')
  await expect(button(page, 'Cancel request')).toBeVisible()
  await expect.poll(() => actions.includes('reserve')).toBe(true)
  const other = await context.newPage()
  await other.goto('/')
  await settings(other)
  await other.getByLabel('AI access for this repository').selectOption('off')
  await expect(button(page, 'Cancel request')).toHaveCount(0)
  await expect(page.locator('.ai-drawer')).toContainText('AI is off')
  await expect(page.locator('.ai-response')).toHaveCount(0)
  await other.close()
  await page.reload()
  await settings(page)
  await expect(page.getByLabel('AI access for this repository')).toHaveValue('off')
})

test('viewer protects the AI endpoint, keeps strict page CSP and limits worker connections to loopback', async ({
  request,
}) => {
  const main = await request.get('/')
  expect(main.headers()['content-security-policy']).toContain("connect-src 'self';")
  const worker = await request.get('/ai-loopback.js')
  expect(worker.headers()['content-security-policy']).toContain('connect-src http://127.0.0.1:*;')
  const data = { action: 'usage' }
  expect((await request.post('/api/ai', { data })).status()).toBe(403)
  const headers = { 'X-Stack-To-Source-Local': '1' }
  expect(
    (
      await request.post('/api/ai', {
        data,
        headers: { ...headers, Origin: 'https://wrong.example.test' },
      })
    ).status(),
  ).toBe(403)
  expect((await request.post('/api/ai', { data, headers })).status()).toBe(400)
})

test('AI playback shows the connection between cited files and settles on the next line', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  await page.goto('/')
  await localSetup(page)
  await checkout(page)
  await review(page, 'Walk through checkout.')
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-response')).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
  await click(page, 'Show S2 on map')
  await page.clock.fastForward(350)
  await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'true')
  await arrival(page, 200)
  const hot = page.locator('.mini-line.highlight-line').first()
  await expect(hot).toContainText('fetch')
  const initial = parseFloat(await page.locator('.percent').innerText())
  await click(page, 'Play walkthrough')
  await page.clock.fastForward(2050)
  await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'true')
  await connectionTime(page, 200)
  await expect(page.locator('.guided-connection')).toHaveAttribute(
    'aria-label',
    'Web client → Nginx · HTTP',
  )
  expect(parseFloat(await page.locator('.percent').innerText())).toBeLessThan(initial)
  await click(page, 'Pause walkthrough')
  await page.clock.fastForward(12000)
  await expect(page.locator('.guided-connection')).toHaveCount(1)
  await click(page, 'Resume walkthrough')
  await arrival(page, 200)
  await expect(hot).toContainText('proxy_pass')
  await expect(hot).toBeInViewport()
  await expect(page.locator('.ai-current')).toContainText('nginx.conf:12')
})

test('a gap investigation keeps the partial branch intact and lets the user withhold gap text', async ({
  page,
}) => {
  await page.goto('/')
  await localSetup(page)
  await click(page, 'GET /api/profile')
  await page.getByLabel('Journey destination').selectOption({ label: 'cache.get (2 of 2) · Partial' })
  const original = await page.locator('.journey-gaps p').first().innerText()
  await click(page, 'Investigate gaps with AI')
  await expect(question(page)).toHaveValue(/incomplete flow/)
  await click(page, 'Review request')
  expect((await payload(page)).unresolved).toContain(original)
  await page.getByLabel('Include analyzer gaps').uncheck()
  expect((await payload(page)).unresolved).toHaveLength(0)
  await click(page, 'Send to local model')
  await expect(page.locator('.ai-gaps')).toContainText(original)
  await expect(page.locator('.ai-gaps')).toContainText('Runtime behavior is uncertain.')
  await click(page, 'Close assistant')
  await expect(page.locator('.journey-gaps')).toContainText('Partial journey · 1 gap')
  await expect(page.locator('.journey-gaps')).toContainText(original)
})

test('a reviewed OpenAI question matches its preview and remote consent stays with the selected repository', async ({
  page,
}) => {
  // Intercept the entire viewer gateway. No credentials or external API needed.
  const calls: string[] = []
  const fakeKey = 'for-ui-test-only'
  const handle = 'fixture-handle'
  const totals = {
    month: '2026-01',
    requests: 0,
    input: 0,
    output: 0,
    cost: 0,
    estimated: 0,
    unpriced: 0,
  }
  let sent: unknown
  await page.route('**/api/ai', async (route) => {
    const args = route.request().postDataJSON()
    calls.push(args.action)
    switch (args.action) {
      case 'key':
        expect(args.secret).toBe(fakeKey)
        return route.fulfill({ json: { handle } })
      case 'models':
        expect(args.handle).toBe(handle)
        expect(args.policy).toBe('review')
        return route.fulfill({ json: { models: [{ name: 'mock-chat' }] } })
      case 'usage':
        return route.fulfill({ json: totals })
      case 'chat': {
        expect(args.handle).toBe(handle)
        expect(args.approved).toBe(true)
        expect(args.policy).toBe('review')
        sent = args.chat
        const answer = {
          summary: 'Only reviewed facts.',
          steps: [{ id: 'S2', note: 'The handler makes a request.' }],
          gaps: [],
        }
        return route.fulfill({
          json: {
            result: { text: JSON.stringify(answer) },
            usage: { input: 42, output: 13, cost: 0, unpriced: true, estimated: false },
            totals: { ...totals, requests: 1 },
          },
        })
      }
      case 'lock':
        return route.fulfill({ json: { ok: true } })
      default:
        return route.abort()
    }
  })
  await page.goto('/')
  await settings(page)
  await page.getByLabel('Enable AI').check()
  await page.getByLabel('AI access for this repository').selectOption('review')
  await page.getByLabel('Provider type').selectOption('openai')
  await page.getByLabel('API key', { exact: true }).fill(fakeKey)
  await click(page, 'Discover models')
  await expect(page.getByLabel('Model ID')).toHaveValue('mock-chat')
  await save(page)
  await click(page, 'Done')
  await checkout(page)
  await expect(page.getByLabel('Include short source excerpts')).not.toBeChecked()
  await review(page, 'Explain checkout. password=hidden-value')
  await expect(page.locator('.ai-destination')).toContainText('https://api.openai.com/v1/responses')
  const text = await page.locator('.ai-payload pre').textContent()
  expect(text).not.toContain(fakeKey)
  expect(text).not.toContain(handle)
  expect(text).not.toContain('hidden-value')
  const reviewed = JSON.parse(text!)
  expect(reviewed.store).toBe(false)
  expect(JSON.parse(reviewed.input).evidence[0]).not.toHaveProperty('excerpt')
  expect(calls).not.toContain('chat')
  await click(page, 'Send to OpenAI')
  await expect(page.locator('.ai-summary')).toHaveText('Only reviewed facts.')
  expect(sent).toEqual({ system: reviewed.instructions, prompt: reviewed.input })
  await click(page, 'Close assistant')
  await click(page, 'Switch project')
  await click(page, 'Explore this app')
  await expect(page.locator('.project-btn strong')).toHaveText('Stack to Source', { timeout: 10000 })
  await click(page, 'Ask AI')
  await expect(page.locator('.ai-drawer')).toContainText('Local-only mode blocks')
  await expect(page.locator('.ai-summary')).toHaveCount(0)
  expect(calls.filter((a) => a === 'chat')).toHaveLength(1)
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(fakeKey)
})
