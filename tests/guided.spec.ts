import { test, expect, type Page } from '@playwright/test'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const speed = (page: Page) => page.getByRole('combobox', { name: 'Zoom speed' })
const readTime = (page: Page) => page.getByRole('combobox', { name: 'Read time' })
const motion = (page: Page) => page.getByRole('combobox', { name: 'Camera', exact: true })
const progress = (page: Page) => page.locator('.progress-nav span')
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
  await expect(speed(page)).toHaveValue('default')
  await expect(speed(page).locator('option')).toHaveText([
    'Default · 3.5 s',
    'Instant · No animation',
    'Fast · 0.5 s',
    'Normal · 1.5 s',
    'Slow · 3 s',
    'Presentation · 5 s',
    'Customize timings…',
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
    for (const key of ['zoom-speed', 'camera-motion', 'read-time'])
      localStorage.setItem('stack-to-source/' + key, 'invalid')
    Storage.prototype.setItem = () => {
      throw new Error('Storage disabled')
    }
  })
  await open(page)
  await expect(speed(page)).toHaveValue('default')
  await expect(motion(page)).toHaveValue('straight')
  await expect(readTime(page)).toHaveValue('2')
  await motion(page).selectOption('curved')
  await readTime(page).selectOption('6')
  await speed(page).selectOption('instant')
  await button(page, 'Start journey').click()
  await expect(line(page)).toContainText('Place order')
  await button(page, 'Back to explorer').click()
  await button(page, 'Checkout').click()
  await expect(speed(page)).toHaveValue('instant')
  await expect(motion(page)).toHaveValue('curved')
  await expect(readTime(page)).toHaveValue('6')
})

for (const [width, height] of [
  [1024, 768],
  [812, 375],
  [760, 568],
  [568, 320],
  [480, 360],
])
  test(
    'the landscape toolbar clears the connected services and label at ' + width + ' × ' + height,
    async ({ page }) => {
      await page.setViewportSize({ width, height })
      await open(page)
      await speed(page).selectOption('instant')
      await page.locator('.hop.request .hop-button').click()
      if (width >= 840) await button(page, 'Collapse sidebar').click()
      await speed(page).selectOption('normal')
      for (const title of ['HTTP', 'Proxy']) {
        await button(page, 'Next step').click()
        await page.clock.fastForward(750)
        await expect(connection(page).locator('text')).toHaveText(title)
        const bar = await page.locator('.compact-journey').boundingBox()
        const nav = await page.locator('.nav-hud').boundingBox()
        const tools = await page.locator('.stage-tools').boundingBox()
        expect(nav!.x + nav!.width).toBeLessThan(bar!.x)
        expect(bar!.x + bar!.width).toBeLessThan(tools!.x)
        const visible = await connection(page)
          .locator('rect')
          .evaluateAll((rs) => rs.map((r) => r.getBoundingClientRect().y))
        expect(Math.min(...visible)).toBeGreaterThan(bar!.y + bar!.height)
        await page.clock.fastForward(800)
      }
      await expect(line(page)).toContainText('ExecStart=')
    },
  )

test('Play journey follows the selected destination, stops on the last proof and can replay or hand off', async ({
  page,
}) => {
  await open(page)
  await expect(motion(page)).toHaveValue('straight')
  await expect(readTime(page)).toHaveValue('2')
  await page.getByLabel('Journey destination').selectOption('1')
  await speed(page).selectOption('instant')
  await readTime(page).selectOption('1')
  await button(page, 'Play journey').click()
  await expect(line(page)).toContainText('Place order')
  for (let step = 1; step <= 9; step++) {
    if (step > 1) await page.clock.fastForward(1010)
    await expect(progress(page)).toHaveText(step + ' / 9')
    await expect(page.locator('.hop.current .hop-button')).toBeInViewport()
    await expect(line(page)).toBeInViewport()
    if (step === 8) await expect(line(page)).toContainText('INSERT INTO orders')
  }
  await expect(line(page)).toContainText('CREATE TABLE orders')
  await expect(button(page, 'Replay journey')).toBeVisible()
  await page.clock.fastForward(12000)
  await expect(progress(page)).toHaveText('9 / 9')
  await button(page, 'Replay journey').click()
  await expect(line(page)).toContainText('Place order')
  await button(page, 'Next step').click()
  await expect(button(page, 'Play journey')).toBeVisible()
  await page.clock.fastForward(12000)
  await expect(progress(page)).toHaveText('2 / 9')
  await expect(line(page)).toContainText("fetch('/api/checkout'")
})

test('Pause freezes a connection and reading time begins only after the camera arrives', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.request .hop-button').click()
  await speed(page).selectOption('presentation')
  await readTime(page).selectOption('1')
  await button(page, 'Play journey').click()
  await page.clock.fastForward(1010)
  await expect(progress(page)).toHaveText('3 / 9')
  await page.clock.fastForward(2500)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Web client → Nginx · HTTP')
  await button(page, 'Pause journey').click()
  const frame = await connection(page).innerHTML()
  await speed(page).selectOption('normal')
  await page.clock.fastForward(15000)
  await expect(progress(page)).toHaveText('3 / 9')
  expect(await connection(page).innerHTML()).toBe(frame)
  await button(page, 'Resume journey').click()
  await page.clock.fastForward(820)
  await expect(line(page)).toContainText('proxy_pass http://api')
  await page.clock.fastForward(700)
  await expect(progress(page)).toHaveText('3 / 9')
  await button(page, 'Pause journey').click()
  await page.clock.fastForward(10000)
  await expect(progress(page)).toHaveText('3 / 9')
  await button(page, 'Resume journey').click()
  await page.clock.fastForward(350)
  await expect(progress(page)).toHaveText('4 / 9')
  await page.clock.fastForward(750)
  await expect(connection(page)).toHaveAttribute('aria-label', 'Nginx → API server · Proxy')
  await button(page, 'Back to explorer').click()
  await page.clock.fastForward(8000)
  await expect(connection(page)).toHaveCount(0)
  await expect(page.locator('.journey-list')).toBeVisible()
})

test('reading source pauses playback and changing destination or exploring the map returns to manual control', async ({
  page,
}) => {
  await open(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button(page, 'Play journey').click()
  await expect(line(page)).toContainText('Place order')
  await page.locator('.hop.current .evidence-line').first().click()
  await expect(page.locator('.reader-line.hot').first()).toBeInViewport()
  await page.clock.fastForward(8000)
  await page.keyboard.press('Escape')
  await expect(button(page, 'Resume journey')).toBeVisible()
  await page.clock.fastForward(8000)
  await expect(progress(page)).toHaveText('1 / 9')
  await button(page, 'Resume journey').click()
  await page.clock.fastForward(2020)
  await expect(progress(page)).toHaveText('2 / 9')
  await page.getByLabel('Journey destination').selectOption('1')
  await expect(button(page, 'Play journey')).toBeVisible()
  await page.clock.fastForward(8000)
  await expect(progress(page)).toHaveText('2 / 9')
  await button(page, 'Play journey').click()
  await button(page, 'Zoom in').click()
  await expect(button(page, 'Play journey')).toBeVisible()
  await page.clock.fastForward(8000)
  await expect(progress(page)).toHaveText('2 / 9')
})

test('feature paths share playback settings and keep the active stop and controls visible on a laptop', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1240, height: 700 })
  await open(page)
  await motion(page).selectOption('curved')
  await readTime(page).selectOption('4')
  await speed(page).selectOption('presentation')
  await page.clock.resume()
  await page.reload()
  await button(page, 'Checkout').click()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
  await expect(motion(page)).toHaveValue('curved')
  await expect(readTime(page)).toHaveValue('4')
  await expect(speed(page)).toHaveValue('presentation')
  expect(
    await page
      .locator('.guide-settings .zoom-speed')
      .evaluateAll((els) => els.every((e) => e.scrollWidth <= e.clientWidth)),
  ).toBe(true)
  await speed(page).selectOption('instant')
  await button(page, 'Play path').click()
  for (let step = 1; step <= 7; step++) {
    if (step > 1) await page.clock.fastForward(4010)
    await expect(page.locator('.path-step.active em')).toHaveText(String(step))
    await expect(page.locator('.path-step.active')).toBeInViewport({ ratio: 0.98 })
    await expect(button(page, step < 7 ? 'Pause path' : 'Replay path')).toBeInViewport()
  }
})

test('phone playback can pause, expand the step list, resume, and stop on a manual step', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, 'Checkout')
  await readTime(page).selectOption('1')
  await speed(page).selectOption('instant')
  await button(page, 'Play path').click()
  await expect(page.locator('.compact-name')).toContainText('1 / 7')
  await page.clock.fastForward(1020)
  await expect(page.locator('.compact-name')).toContainText('2 / 7')
  await button(page, 'Pause path').click()
  await page.locator('.compact-name').click()
  await page.clock.fastForward(7000)
  await expect(progress(page)).toHaveText('2 / 7')
  await button(page, 'Resume path').click()
  await expect(page.locator('.compact-name')).toContainText('2 / 7')
  await page.locator('.compact-name').click()
  await expect(button(page, 'Resume path')).toBeVisible()
  await page.clock.fastForward(5000)
  await expect(progress(page)).toHaveText('2 / 7')
  await button(page, 'Resume path').click()
  await page.clock.fastForward(1040)
  await expect(page.locator('.compact-name')).toContainText('3 / 7')
  await button(page, 'Previous step').click()
  await page.clock.fastForward(5000)
  await expect(page.locator('.compact-name')).toContainText('2 / 7')
  await expect(button(page, 'Play path')).toBeVisible()
})

test('a hidden tab pauses an in-flight zoom and live read time changes keep the elapsed time', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.request .hop-button').click()
  await speed(page).selectOption('slow')
  await button(page, 'Play journey').click()
  await page.clock.fastForward(2020)
  await expect(progress(page)).toHaveText('3 / 9')
  await page.clock.fastForward(360)
  const partial = await zoom(page)
  const visibility = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
  await visibility(true)
  await expect(button(page, 'Resume journey')).toBeVisible()
  await page.clock.fastForward(6000)
  await visibility(false)
  await page.clock.fastForward(3000)
  expect(await zoom(page)).toBe(partial)
  await button(page, 'Resume journey').click()
  await page.clock.fastForward(360)
  expect(await zoom(page)).toBeLessThan(partial)
  await page.clock.fastForward(2360)
  await expect(line(page)).toContainText('proxy_pass http://api')
  await page.clock.fastForward(800)
  await readTime(page).selectOption('4')
  await page.clock.fastForward(3000)
  await expect(progress(page)).toHaveText('3 / 9')
  await page.clock.fastForward(250)
  await expect(progress(page)).toHaveText('4 / 9')
})
