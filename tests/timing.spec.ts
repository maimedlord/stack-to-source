import { test, expect, type Page } from '@playwright/test'
import { advanceTo, arrival, connectionTime } from './guideClock'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const speed = (page: Page) => page.getByRole('combobox', { name: 'Zoom speed' })
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Settings' })
const slider = (page: Page, name: string) => dialog(page).getByRole('slider', { name, exact: true })
const number = (page: Page, name: string) =>
  dialog(page).getByRole('spinbutton', { name: name + ' seconds' })
const zoom = async (page: Page) => parseFloat(await page.locator('.percent').innerText())
const activeFile = (page: Page) => page.locator('.node.file-hold')
const line = (page: Page) => page.locator('.mini-line.highlight-line').first()
const defaults = {
  'Zoom out': '0.8',
  'Zoom in': '0.8',
  'Hold per file': '0.4',
  Connection: '0.6',
  'Pan across': '0.5',
  'Read code': '2',
}
const custom = {
  'Zoom out': '1.1',
  'Zoom in': '0.95',
  'Hold per file': '0.55',
  Connection: '0.9',
  'Pan across': '0.6',
  'Read code': '3.25',
}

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
async function settings(page: Page) {
  await button(page, 'Settings').click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByRole('heading', { name: 'Journey timing' })).toBeVisible()
}
async function values(page: Page, expectations: Record<string, string>) {
  for (const [key, value] of Object.entries(expectations)) {
    await expect(slider(page, key)).toHaveValue(value)
    await expect(number(page, key)).toHaveValue(value)
  }
}

test('default settings preview holds the two example files and counts reading separately', async ({
  page,
}) => {
  await open(page)
  await expect(speed(page)).toHaveValue('default')
  await settings(page)
  await values(page, defaults)
  await expect(dialog(page).locator('.timing-totals')).toHaveText('0.8 s out · 0.8 s in')
  await expect(button(page, 'Custom')).toBeDisabled()
  const status = dialog(page).locator('.timing-play span')
  await button(page, 'Play preview').click()
  await page.clock.fastForward(1000)
  await expect(status).toHaveText('Locate checkout.py')
  await page.clock.fastForward(750)
  await expect(status).toHaveText('Function call')
  await button(page, 'Pause').click()
  await page.clock.fastForward(8000)
  await expect(status).toHaveText('Function call')
  await button(page, 'Resume').click()
  await page.clock.fastForward(750)
  await expect(status).toHaveText('Locate inventory.py')
  await page.clock.fastForward(1050)
  await expect(status).toHaveText('Read inventory.py')
  await page.clock.fastForward(2010)
  await expect(button(page, 'Replay')).toBeVisible()
  await button(page, 'Replay').click()
  await expect(button(page, 'Pause')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(button(page, 'Start journey')).toBeVisible()
  await expect(page.locator('.percent')).toHaveText('100%')
})

test('custom timings save immediately, survive preset changes and reload, and restore without clearing camera preferences', async ({
  page,
}) => {
  await open(page)
  await page.getByLabel('Camera', { exact: true }).selectOption('curved')
  await speed(page).selectOption('settings')
  await expect(dialog(page)).toBeVisible()
  for (const [key, value] of Object.entries(custom)) await slider(page, key).fill(value)
  await values(page, custom)
  await expect(button(page, 'Custom')).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog(page).locator('.timing-totals')).toHaveText('1.1 s out · 0.95 s in')
  await button(page, 'Slow').click()
  await expect(slider(page, 'Zoom out')).toHaveValue('0.75')
  await expect(slider(page, 'Hold per file')).toHaveValue('0')
  await button(page, 'Custom').click()
  await values(page, custom)
  await page.clock.resume()
  await page.reload()
  await button(page, 'Checkout').click()
  await expect(speed(page)).toHaveValue('custom')
  await expect(page.getByLabel('Read time')).toHaveValue('3.25')
  await settings(page)
  await values(page, custom)
  await button(page, 'Restore defaults').click()
  await values(page, defaults)
  await expect(button(page, 'Default')).toHaveAttribute('aria-pressed', 'true')
  await expect(button(page, 'Custom')).toBeDisabled()
  await button(page, 'Done').click()
  await page.reload()
  await button(page, 'POST /api/checkout').click()
  await expect(speed(page)).toHaveValue('default')
  await expect(page.getByLabel('Read time')).toHaveValue('2')
  await expect(page.getByLabel('Camera', { exact: true })).toHaveValue('curved')
  await expect(speed(page).locator('option[value="custom"]')).toHaveCount(0)
})

test('the actual default motion holds the source and destination, stays still when paused and lands exactly', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.handler .hop-button').click()
  await speed(page).selectOption('default')
  await button(page, 'Play journey').click()
  await page.clock.fastForward(2020)
  await expect(page.locator('.progress-nav span')).toHaveText('7 / 9')
  const depth = await zoom(page)
  for (let i = 1; i <= 3; i++) {
    await page.clock.fastForward(800)
    expect(Math.abs((await zoom(page)) - depth / 2 ** i)).toBeLessThan(2)
  }
  await advanceTo(page, activeFile(page))
  await expect(activeFile(page)).toHaveAttribute('data-node', 'file:api/routes/checkout.py')
  await expect(page.locator('.held-path')).toHaveText('api/routes/checkout.py')
  await expect(page.locator('[data-node="file:api/routes/products.py"]')).toBeInViewport()
  const rect = await activeFile(page).boundingBox()
  await settings(page)
  await page.clock.fastForward(8500)
  await button(page, 'Done').click()
  await expect(button(page, 'Resume journey')).toBeVisible()
  expect(await activeFile(page).boundingBox()).toEqual(rect)
  await button(page, 'Resume journey').click()
  await page.clock.fastForward(180)
  expect(await activeFile(page).boundingBox()).toEqual(rect)
  await connectionTime(page)
  await expect(activeFile(page)).toHaveCount(0)
  await expect(page.locator('.guided-connection')).toHaveAttribute(
    'aria-label',
    'routes → services · Call',
  )
  await advanceTo(page, activeFile(page))
  await expect(activeFile(page)).toHaveAttribute('data-node', 'file:api/services/inventory.py')
  await expect(page.locator('[data-node="file:api/services/orders.py"]')).toBeInViewport()
  await arrival(page)
  await expect(activeFile(page)).toHaveCount(0)
  await expect(line(page)).toContainText('def reserve_stock')
  await page.clock.fastForward(1800)
  await expect(page.locator('.progress-nav span')).toHaveText('7 / 9')
  await page.clock.fastForward(250)
  await expect(page.locator('.progress-nav span')).toHaveText('8 / 9')
  await expect(activeFile(page)).toHaveCount(0)
  await expect(line(page)).toContainText('UPDATE products')
})

test('custom asymmetric times drive actual moves in either direction and manual controls cancel a file hold', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.handler .hop-button').click()
  await settings(page)
  for (const [key, value] of Object.entries(custom)) await number(page, key).fill(value)
  await button(page, 'Done').click()
  await button(page, 'Next step').click()
  const start = await zoom(page)
  await page.clock.fastForward(2200)
  expect(Math.abs((await zoom(page)) - start / 4)).toBeLessThan(2)
  await expect(activeFile(page)).toHaveCount(0)
  await advanceTo(page, activeFile(page), 65)
  await expect(activeFile(page)).toContainText('checkout.py')
  await page.clock.fastForward(470)
  await expect(activeFile(page)).toContainText('checkout.py')
  await connectionTime(page, 65)
  await expect(page.locator('.guided-connection')).toHaveCount(1)
  await page.clock.fastForward(810)
  await expect(page.locator('.guided-connection')).toHaveCount(1)
  await advanceTo(page, activeFile(page), 65)
  await expect(activeFile(page)).toContainText('inventory.py')
  await page.clock.fastForward(700)
  await expect(activeFile(page)).toHaveCount(0)
  const inward = await zoom(page)
  await page.clock.fastForward(1900)
  expect(Math.abs((await zoom(page)) - inward * 4)).toBeLessThan(3)
  await arrival(page)
  await expect(line(page)).toContainText('def reserve_stock')
  await button(page, 'Previous step').click()
  await advanceTo(page, activeFile(page))
  await expect(activeFile(page)).toContainText('inventory.py')
  await button(page, 'Zoom in').click()
  await expect(page.locator('.held-path')).toHaveCount(0)
  await page.clock.fastForward(20000)
  await expect(activeFile(page)).toHaveCount(0)
  await expect(page.locator('.guided-connection')).toHaveCount(0)
})

test('reduced motion respects custom reading time and storage failures keep working in this tab', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new Error('Unavailable')
    }
  })
  await open(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await settings(page)
  await number(page, 'Read code').fill('1.25')
  await expect(dialog(page).getByRole('status')).toContainText('Changes last for this tab')
  await button(page, 'Done').click()
  await button(page, 'Play journey').click()
  await expect(line(page)).toContainText('Place order')
  await page.clock.fastForward(1150)
  await expect(line(page)).toContainText('Place order')
  await page.clock.fastForward(150)
  await expect(line(page)).toContainText("fetch('/api/checkout'")
  await page.clock.fastForward(1275)
  await expect(line(page)).toContainText('proxy_pass http://api')
  await expect(activeFile(page)).toHaveCount(0)
  await expect(page.locator('.guided-connection')).toHaveCount(0)
  await button(page, 'Back to explorer').click()
  await button(page, 'Checkout').click()
  await expect(page.getByLabel('Read time')).toHaveValue('1.25')
})

test('the motion choice applies to the timing preview and survives a reload until defaults are restored', async ({
  page,
}) => {
  await open(page)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await settings(page)
  await dialog(page).getByRole('button', { name: 'Enable zooms' }).click()
  const sample = dialog(page).locator('.timing-map > g').first()
  await button(page, 'Play preview').click()
  await page.clock.fastForward(400)
  await expect(sample).toHaveAttribute('transform', /scale\(1\.41/)
  await button(page, 'Done').click()
  await page.clock.resume()
  await page.reload()
  await button(page, 'POST /api/checkout').click()
  await expect(button(page, 'Follow system')).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
  await button(page, 'Play journey').click()
  await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'true')
  await page.clock.fastForward(800)
  await settings(page)
  await button(page, 'Restore defaults').click()
  await expect(dialog(page).getByRole('button', { name: 'Enable zooms' })).toBeVisible()
  await button(page, 'Done').click()
  await button(page, 'Resume journey').click()
  await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'false')
  await expect(line(page)).toContainText('Place order')
  await page.clock.resume()
  await page.reload()
  await button(page, 'POST /api/checkout').click()
  await expect(button(page, 'Enable zooms')).toBeVisible()
})

test('the compact gauge opens timings, accepts precise values, and keeps all settings reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await open(page, 'Checkout')
  await button(page, 'Start path').click()
  await speed(page).selectOption('settings')
  await expect(dialog(page)).toBeVisible()
  expect(await dialog(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  await expect(button(page, 'Restore defaults')).toBeInViewport({ ratio: 1 })
  await expect(button(page, 'Done')).toBeInViewport({ ratio: 1 })
  await number(page, 'Hold per file').fill('0.85')
  await number(page, 'Connection').fill('1.28')
  await expect(button(page, 'Restore defaults')).toBeInViewport({ ratio: 1 })
  await button(page, 'Done').click()
  await expect(speed(page)).toHaveValue('custom')
  await settings(page)
  await values(page, { 'Hold per file': '0.85', Connection: '1.28' })
  await button(page, 'Restore defaults').click()
  await button(page, 'Done').click()
  await expect(speed(page)).toHaveValue('default')
})

test('timing fields round to their slider step and clamp or discard incomplete edits', async ({
  page,
}) => {
  await page.goto('/')
  await settings(page)
  const field = number(page, 'Zoom in')
  await field.fill('0.856')
  await field.press('Enter')
  await values(page, { 'Zoom in': '0.85' })
  await field.fill('10')
  await field.blur()
  await values(page, { 'Zoom in': '2.5' })
  await field.fill('')
  await field.blur()
  await values(page, { 'Zoom in': '2.5' })
  await number(page, 'Hold per file').fill('-1')
  await button(page, 'Done').click()
  await settings(page)
  await values(page, { 'Zoom in': '2.5', 'Hold per file': '0' })
  await button(page, 'Restore defaults').click()
  await values(page, defaults)
})

test('the settings button stays reachable with long project names on tablets and phones', async ({
  page,
}) => {
  await page.goto('/')
  const title = page.locator('.project-btn strong')
  await expect(title).toHaveText('Orbit Store')
  await page.evaluate(() => document.fonts.ready)
  await title.evaluate((e) => {
    e.textContent = 'A very long sample repository title for testing narrow screens'
  })
  for (const width of [320, 390, 420, 611, 839, 840, 1001, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    await expect(button(page, 'Settings')).toBeInViewport({ ratio: 1 })
    await button(page, 'Switch project').click()
    await expect(page.locator('.project .popover')).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    expect(await page.locator('.topbar').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true)
  }
})

test('a five-level preview takes four seconds each way and uses the same rates as the sliders', async ({
  page,
}) => {
  await open(page)
  await settings(page)
  const depth = dialog(page).getByLabel('Preview depth')
  await depth.selectOption('5')
  const totals = dialog(page).locator('.timing-totals')
  await expect(totals).toHaveText('4 s out · 4 s in')
  await expect(dialog(page).locator('.timing-play small')).toHaveText('0.0 / 11.9 s')
  await expect(slider(page, 'Zoom in')).toHaveAttribute('aria-valuetext', '0.8 s per level')
  const scale = dialog(page).locator('.timing-map > text')
  await expect(scale).toHaveText('32×')
  await button(page, 'Play preview').click()
  for (const n of [16, 8, 4, 2]) {
    await page.clock.fastForward(800)
    await expect(scale).toHaveText(n + '×')
  }
  await page.clock.fastForward(850)
  await expect(dialog(page).locator('.timing-play span')).toHaveText('Locate checkout.py')
  await depth.selectOption('3')
  await expect(button(page, 'Play preview')).toBeVisible()
  await expect(button(page, 'Default')).toHaveAttribute('aria-pressed', 'true')
  await number(page, 'Zoom out').fill('1.1')
  await expect(totals).toHaveText('3.3 s out · 2.4 s in')
  await slider(page, 'Zoom in').fill('0.35')
  await expect(totals).toHaveText('3.3 s out · 1.05 s in')
  await button(page, 'Restore defaults').click()
  await expect(depth).toHaveValue('1')
  await values(page, defaults)
})

test('disabling the active zoom preserves upcoming holds and never replays a completed phase', async ({
  page,
}) => {
  await open(page)
  await speed(page).selectOption('instant')
  await page.locator('.hop.handler .hop-button').click()
  await speed(page).selectOption('default')
  await button(page, 'Next step').click()
  await page.clock.fastForward(1150)
  await settings(page)
  await number(page, 'Zoom out').fill('0')
  await button(page, 'Done').click()
  await page.clock.fastForward(30)
  await expect(activeFile(page)).toContainText('checkout.py')
  await page.clock.fastForward(320)
  await expect(activeFile(page)).toContainText('checkout.py')
  await connectionTime(page)
  await advanceTo(page, activeFile(page))
  await expect(activeFile(page)).toContainText('inventory.py')
  await page.clock.fastForward(800)
  await expect(activeFile(page)).toHaveCount(0)
  const during = await zoom(page)
  await settings(page)
  await number(page, 'Zoom in').fill('0')
  await button(page, 'Done').click()
  await page.clock.fastForward(40)
  await expect(page.locator('.stage')).toHaveAttribute('aria-busy', 'false')
  await expect(activeFile(page)).toHaveCount(0)
  await expect(line(page)).toContainText('def reserve_stock')
  expect(await zoom(page)).toBeGreaterThan(during)
})
