import { test, expect, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const speed = (page: Page) => page.getByRole('combobox', { name: 'Zoom speed' })
const connection = (page: Page) => page.locator('.guided-connection')
const line = (page: Page) => page.locator('.mini-line.highlight-line')
const zoom = async (page: Page) => parseFloat(await page.locator('.percent').innerText())

// Test real requestAnimationFrame callbacks without depending on the machine's frame rate.
async function open(page: Page, flow = 'POST /api/checkout') {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  await page.goto('/')
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
  if (page.viewportSize()!.width < 840) await button(page, 'Show explorer').click()
  await button(page, flow).click()
  await expect(speed(page)).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
}

test('all guided speeds pull back, highlight the correct link and arrive at the cited line', async ({
  page,
}) => {
  await open(page)
  await expect(speed(page)).toHaveValue('normal')
  await expect(speed(page).locator('option')).toHaveText([
    'Instant · No animation',
    'Fast · 0.5 s',
    'Normal · 1.5 s',
    'Slow · 3 s',
    'Presentation · 5 s',
  ])
  for (const [value, ms] of [
    ['fast', 500],
    ['normal', 1500],
    ['slow', 3000],
    ['presentation', 5000],
  ] as const) {
    await speed(page).selectOption('instant')
    await page.locator('.hop.request .hop-button').click()
    await expect(line(page)).toContainText("fetch('/api/checkout'")
    const first = await zoom(page)
    await speed(page).selectOption(value)
    await page.keyboard.press(']')
    await page.clock.fastForward(ms / 5)
    await expect(connection(page)).toHaveCount(0)
    const pullingBack = await zoom(page)
    expect(pullingBack).toBeLessThan(first)
    await page.clock.fastForward((ms * 3) / 10)
    await expect(connection(page)).toHaveAttribute('aria-label', 'Web client → Nginx · HTTP')
    const context = await zoom(page)
    expect(context).toBeLessThan(pullingBack)
    for (const rect of await connection(page).locator('rect').all()) {
      await expect(rect).toBeInViewport({ ratio: 0.98 })
    }
    await page.clock.fastForward((ms * 3) / 10)
    await expect(connection(page)).toHaveCount(0)
    const closingIn = await zoom(page)
    expect(closingIn).toBeGreaterThan(context)
    await page.clock.fastForward(ms / 5 + 35)
    await expect(line(page)).toContainText('proxy_pass http://api')
    expect(await zoom(page)).toBeGreaterThan(closingIn)
  }
  await page.keyboard.press('[')
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Web client → Nginx · HTTP')
  await page.clock.fastForward(2600)
  await expect(line(page)).toContainText("fetch('/api/checkout'")
})

test('live retiming, cancellation and reduced motion do not leave late frames or extra history entries', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.sql .hop-button').click()
  await expect(line(page)).toContainText('UPDATE products')
  await speed(page).selectOption('presentation')
  await button(page, 'Next step').click()
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'API server → PostgreSQL · SQL')
  await speed(page).selectOption('normal')
  await expect(connection(page)).toHaveCount(1)
  await page.clock.fastForward(800)
  await expect(line(page)).toContainText('CREATE TABLE products')
  await button(page, 'Previous view').click()
  await page.clock.fastForward(390)
  await expect(
    page.locator('[data-node="file:api/services/inventory.py"] .mini-line').first(),
  ).toBeInViewport()
  await page.keyboard.press('[')
  await page.clock.fastForward(1600)
  await page.keyboard.press(']')
  await page.clock.fastForward(750)
  await expect(connection(page)).toHaveCount(1)
  await speed(page).selectOption('instant')
  await expect(connection(page)).toHaveCount(0)
  await expect(line(page)).toContainText('CREATE TABLE products')
  await speed(page).selectOption('slow')
  await button(page, 'Previous step').click()
  await page.clock.fastForward(1500)
  await expect(connection(page)).toHaveCount(1)
  await button(page, 'Zoom in').click()
  await page.clock.fastForward(200)
  const manual = await zoom(page)
  await expect(connection(page)).toHaveCount(0)
  await page.clock.fastForward(6000)
  expect(await zoom(page)).toBe(manual)
  await page.keyboard.press(']')
  await page.clock.fastForward(1500)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(line(page)).toContainText('CREATE TABLE products')
  await expect(connection(page)).toHaveCount(0)
  await page.keyboard.press('[')
  await expect(line(page)).toContainText('UPDATE products')
  await expect(speed(page)).toHaveValue('slow')
})

test('both guided modes share one browser preference, preserve it across reloads and distinguish path order', async ({
  page,
}) => {
  await open(page, 'Checkout')
  await speed(page).selectOption('instant')
  await button(page, 'Start path').click()
  await expect(page.locator('.path-step.active')).toContainText('checkout')
  await speed(page).selectOption('slow')
  await button(page, 'Next step').click()
  await page.clock.fastForward(1500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Web client → Nginx · HTTP')
  await speed(page).selectOption('instant')
  await page.locator('.path-step').nth(4).click()
  await speed(page).selectOption('presentation')
  await page.keyboard.press(']')
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'PostgreSQL → API server · Path order')
  await button(page, 'Back to explorer').click()
  await expect(connection(page)).toHaveCount(0)
  await button(page, 'POST /api/checkout').click()
  await expect(speed(page)).toHaveValue('presentation')
  await page.clock.resume()
  await page.reload()
  await button(page, 'POST /api/checkout').click()
  await expect(speed(page)).toHaveValue('presentation')
})

test('compact phone controls allow changing speed without covering the step or losing the path', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, 'Checkout')
  await speed(page).selectOption('instant')
  await button(page, 'Start path').click()
  await expect(page.locator('.compact-name')).toContainText('1 / 7')
  await speed(page).selectOption('presentation')
  await button(page, 'Next step').click()
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Web client → Nginx · HTTP')
  const controls = await page.locator('.compact-journey').boundingBox()
  const label = await connection(page).locator('text').boundingBox()
  expect(label!.y).toBeGreaterThan(controls!.y + controls!.height)
  await page.clock.fastForward(2550)
  await page.locator('.compact-name').click()
  await expect(page.locator('.path-step.active')).toContainText('nginx.conf')
  await expect(speed(page)).toHaveValue('presentation')
})

test('short hops finish early, skipped steps and branch changes never invent direct links', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await button(page, 'Start journey').click()
  await expect(line(page)).toContainText('Place order')
  await speed(page).selectOption('presentation')
  await button(page, 'Next step').click()
  await page.clock.fastForward(700)
  await expect(connection(page)).toHaveCount(0)
  await page.clock.fastForward(750)
  await expect(line(page)).toContainText("fetch('/api/checkout'")
  const request = await zoom(page)
  await page.clock.fastForward(3600)
  expect(await zoom(page)).toBe(request)

  await page.locator('.hop.sql .hop-button').click()
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveCount(0)
  await page.clock.fastForward(2600)
  await expect(line(page)).toContainText('UPDATE products')
  await page.getByLabel('Journey destination').selectOption('1')
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveCount(0)
  await page.clock.fastForward(2600)
  await expect(line(page)).toContainText('INSERT INTO orders')
  await page.keyboard.press(']')
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'API server → PostgreSQL · SQL')
  await page.setViewportSize({ width: 1100, height: 710 })
  await expect(connection(page)).toHaveCount(0)
  await expect(line(page)).toContainText('CREATE TABLE orders')
  await expect(line(page)).toBeInViewport()
})

test('a rapid second step replaces the first and respecting connection visibility still lands on the target', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.request .hop-button').click()
  await speed(page).selectOption('normal')
  await page.keyboard.press(']')
  await page.clock.fastForward(750)
  await expect(connection(page)).toHaveAttribute('aria-label', /HTTP/)
  await page.keyboard.press(']')
  await page.clock.fastForward(750)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Nginx → API server · Proxy')
  await page.clock.fastForward(800)
  await expect(line(page)).toContainText('ExecStart=')
  await button(page, 'Connections').click()
  await button(page, 'None').click()
  await page.keyboard.press('[')
  await page.clock.fastForward(750)
  await expect(connection(page)).toHaveCount(0)
  await page.clock.fastForward(800)
  await expect(line(page)).toContainText('proxy_pass http://api')
})

test('invalid browser preferences and blocked storage are harmless', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('stack-to-source/zoom-speed', 'invalid')
    Storage.prototype.setItem = () => {
      throw new Error('Storage disabled')
    }
  })
  await open(page)
  await expect(speed(page)).toHaveValue('normal')
  await speed(page).selectOption('instant')
  await button(page, 'Start journey').click()
  await expect(line(page)).toContainText('Place order')
  await button(page, 'Back to explorer').click()
  await button(page, 'Checkout').click()
  await expect(speed(page)).toHaveValue('instant')
})

for (const [width, height] of [
  [812, 375],
  [568, 320],
])
  test(
    'the landscape toolbar clears the connected services and label at ' + width + ' × ' + height,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      await open(page)
      await speed(page).selectOption('instant')
      await page.locator('.hop.request .hop-button').click()
      await speed(page).selectOption('normal')
      for (const title of ['HTTP', 'Proxy']) {
        await button(page, 'Next step').click()
        await page.clock.fastForward(750)
        await expect(connection(page).locator('text')).toHaveText(title)
        const bar = await page.locator('.compact-journey').boundingBox()
        const visible = await connection(page)
          .locator('rect')
          .evaluateAll((rs) => rs.map((r) => r.getBoundingClientRect().y))
        expect(Math.min(...visible)).toBeGreaterThan(bar!.y + bar!.height)
        await page.clock.fastForward(800)
      }
      await expect(line(page)).toContainText('ExecStart=')
    },
  )
