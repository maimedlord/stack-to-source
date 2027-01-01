import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { connectionTime, arrival } from './guideClock'
import { maxThemeBytes, storageKey, themes } from '../src/ui/appearance'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const field = (page: Page, name: string) => page.getByLabel(name + ' hex', { exact: true })
const picker = (page: Page, name: string) => page.getByLabel(name + ' color', { exact: true })
const saved = (page: Page) => page.evaluate((key) => localStorage.getItem(key), storageKey)
const preset = (page: Page, name: string) =>
  expect(button(page, name)).toHaveAttribute('aria-pressed', 'true')
const appearance = async (page: Page) => {
  await button(page, 'Settings').click()
  await button(page, 'Appearance').click()
  await expect(page.getByRole('heading', { name: 'Appearance' })).toBeVisible()
}
const upload = async (page: Page, text: string) =>
  page.getByLabel('Theme file').setInputFiles({
    name: 'shared.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  })

test.use({ reducedMotion: 'reduce' })

test('the original map stays the default, the preview is live, and each preset remembers its colors separately', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.locator('.stage')).toHaveCSS('background-color', 'rgb(13, 16, 21)')
  await expect(page.locator('[data-node="svc:web"] .brand-icon')).toHaveCSS('fill', 'rgb(97, 204, 246)')
  await appearance(page)
  await preset(page, 'Original')
  expect(await saved(page)).toBeNull()
  await expect(button(page, 'Reset colors')).toBeDisabled()
  await expect(page.locator('.sample-source')).toContainText('UPDATE products')
  await button(page, 'HTTP').click()
  await expect(page.locator('.sample-source')).toContainText('POST /api/checkout')
  await expect(page.locator('.sample-service .selected')).toHaveText(['Cart.tsx', 'checkout.py'])
  await button(page, 'Daylight').click()
  await expect(page.locator('.stage')).toHaveCSS('background-color', 'rgb(241, 245, 249)')
  await expect(page.locator('dialog')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'light')
  await field(page, 'Web client').fill('934512')
  await expect(picker(page, 'Web client')).toHaveValue('#934512')
  await expect(page.locator('.sample-service strong svg').first()).toHaveCSS('color', 'rgb(147, 69, 18)')
  await button(page, 'Midnight').click()
  await expect(picker(page, 'Web client')).toHaveValue(themes.midnight.colors.web)
  await picker(page, 'Web client').fill('#aef175')
  await expect(field(page, 'Web client')).toHaveValue('#AEF175')
  await page.keyboard.press('Escape')
  await page.reload()
  await appearance(page)
  await preset(page, 'Midnight')
  await expect(picker(page, 'Web client')).toHaveValue('#aef175')
  await button(page, 'Reset colors').click()
  await expect(picker(page, 'Web client')).toHaveValue(themes.midnight.colors.web)
  await button(page, 'Daylight').click()
  await expect(picker(page, 'Web client')).toHaveValue('#934512')
  await button(page, 'Original').click()
  await expect(page.locator('html')).toHaveCSS('color-scheme', 'dark')
  await expect(picker(page, 'Web client')).toHaveValue('#61ccf6')
})

test('custom colors carry through the service, explorer, minimap, lines, journey and both source views', async ({
  page,
}) => {
  await page.goto('/')
  await appearance(page)
  await button(page, 'High contrast').click()
  await field(page, 'Database').fill('#ee8833')
  await field(page, 'Active connection').fill('#aeffa1')
  await field(page, 'Selected file').fill('#ef65db')
  await field(page, 'Source highlight').fill('#9efed9')
  await expect(page.locator('.sample-wire.active i')).toHaveCSS('border-top-color', 'rgb(174, 255, 161)')
  await expect(page.locator('.sample-service .selected').first()).toHaveCSS(
    'box-shadow',
    /239, 101, 219/,
  )
  await expect(page.locator('.sample-source code')).toHaveCSS('box-shadow', /158, 254, 217/)
  await button(page, 'Done').click()
  const database = 'rgb(238, 136, 51)'
  await expect(page.locator('[data-node="svc:postgres"] .brand-icon')).toHaveCSS('fill', database)
  await expect(
    page.locator('.tree-row').filter({ hasText: 'PostgreSQL' }).locator('.brand-icon'),
  ).toHaveCSS('fill', database)
  await expect(page.locator('.minimap g rect').first()).toBeVisible()
  const fills = await page
    .locator('.minimap g rect:first-child')
    .evaluateAll((rects) => rects.map((r) => getComputedStyle(r).fill))
  expect(fills).toContain(database)
  await expect(page.locator('.wire-label').filter({ hasText: 'SQL' })).toHaveCSS('color', database)
  await button(page, 'POST /api/checkout').click()
  await expect(page.locator('.wire-ink').first()).toHaveCSS('color', 'rgb(174, 255, 161)')
  await expect(page.locator('.hop.sql i')).toHaveCSS('color', database)
  await page.locator('.hop.sql .hop-button').click()
  await expect(page.locator('.hop.sql i')).toHaveCSS('background-color', database)
  await expect(page.locator('.node.file.on')).toHaveCSS('box-shadow', /239, 101, 219/)
  await expect(page.locator('.mini-line.highlight-line')).toHaveCSS('box-shadow', /158, 254, 217/)
  await page.locator('.hop-proof .evidence-line').first().click()
  await expect(page.locator('.reader-line.hot')).toHaveCSS('box-shadow', /158, 254, 217/)
  await expect(page.locator('.reader-line.hot')).toContainText('UPDATE products')
})

test('the downloaded theme works in a fresh browser and importing or restoring can be undone', async ({
  page,
  browser,
  baseURL,
}) => {
  await page.goto('/')
  await appearance(page)
  await button(page, 'Dusk').click()
  await field(page, 'Message queue').fill('#99fecc')
  await field(page, 'Source highlight').fill('#eab890')
  const downloadEvent = page.waitForEvent('download')
  await button(page, 'Export theme').click()
  const file = await downloadEvent
  expect(file.suggestedFilename()).toBe('stack-to-source-dusk.json')
  const json = await readFile(await file.path(), 'utf8')
  expect(JSON.parse(json)).toEqual({
    format: 'stack-to-source-theme',
    version: 1,
    preset: 'dusk',
    colors: { ...themes.dusk.colors, queue: '#99fecc', source: '#eab890' },
  })

  const other = await browser.newPage({ baseURL, reducedMotion: 'reduce' })
  try {
    await other.goto('/')
    await appearance(other)
    await button(other, 'Dusk').click()
    await field(other, 'Message queue').fill('#eabbcf')
    await button(other, 'Daylight').click()
    const before = await saved(other)
    const chooser = other.waitForEvent('filechooser')
    await button(other, 'Import theme').click()
    await (await chooser).setFiles(await file.path())
    await expect(other.getByText('Dusk theme imported.')).toBeVisible()
    await preset(other, 'Dusk')
    await expect(picker(other, 'Message queue')).toHaveValue('#99fecc')
    await expect(picker(other, 'Source highlight')).toHaveValue('#eab890')
    await button(other, 'Undo').click()
    await preset(other, 'Daylight')
    expect(await saved(other)).toBe(before)
    await upload(other, json)
    await expect(other.getByText('Dusk theme imported.')).toBeVisible()
    await other.reload()
    await appearance(other)
    await preset(other, 'Dusk')
    await expect(picker(other, 'Message queue')).toHaveValue('#99fecc')
    await button(other, 'Restore defaults').click()
    await preset(other, 'Original')
    await button(other, 'Undo').click()
    await preset(other, 'Dusk')
    await expect(picker(other, 'Message queue')).toHaveValue('#99fecc')
  } finally {
    await other.close()
  }
})

test('invalid imports preserve current settings and hex fields warn before accepting changes', async ({
  page,
}) => {
  await page.goto('/')
  await appearance(page)
  await field(page, 'API server').fill('61ccf6')
  await expect(page.getByText(/Web client and API server look similar/)).toBeVisible()
  await field(page, 'Cache').fill('#101113')
  await expect(page.getByText(/Low contrast.*Cache/)).toBeVisible()
  const before = await saved(page)
  await field(page, 'Cache').fill('#ffffgg')
  await expect(field(page, 'Cache')).toHaveAttribute('aria-invalid', 'true')
  await field(page, 'Cache').press('Enter')
  await expect(field(page, 'Cache')).toHaveValue('#101113')
  const invalid: [string, RegExp][] = [
    ['{', /not valid JSON/],
    ['{}', /exported from Stack to Source/],
    ['{"format":"stack-to-source-theme","version":5}', /not supported/],
    [
      JSON.stringify({
        format: 'stack-to-source-theme',
        version: 1,
        preset: 'daylight',
        colors: { ...themes.daylight.colors, api: 'var(--text)' },
      }),
      /Invalid theme/,
    ],
    [' '.repeat(maxThemeBytes + 1), /16 KiB/],
  ]
  for (const [text, error] of invalid) {
    await upload(page, text)
    await expect(page.getByRole('alert')).toContainText(error)
    expect(await saved(page)).toBe(before)
    await preset(page, 'Original')
  }
})

test('a delayed file read cannot overwrite a more recent choice', async ({ page }) => {
  await page.goto('/')
  await appearance(page)
  await page.evaluate(() => {
    const read = File.prototype.text
    File.prototype.text = async function () {
      const json = await read.call(this)
      await new Promise<void>((resolve) => {
        window.addEventListener('release-import', () => resolve(), { once: true })
        document.documentElement.dataset.importState = 'pending'
      })
      document.documentElement.dataset.importState = 'read'
      return json
    }
  })
  await upload(
    page,
    JSON.stringify({
      format: 'stack-to-source-theme',
      version: 1,
      preset: 'dusk',
      colors: themes.dusk.colors,
    }),
  )
  await expect(page.locator('html')).toHaveAttribute('data-import-state', 'pending')
  await button(page, 'Midnight').click()
  await page.evaluate(() => window.dispatchEvent(new Event('release-import')))
  await expect(page.locator('html')).toHaveAttribute('data-import-state', 'read')
  await preset(page, 'Midnight')
  await expect(page.getByText('Dusk theme imported.')).toHaveCount(0)
  await page.reload()
  await appearance(page)
  await preset(page, 'Midnight')
})

test('theme changes and resets leave timings, camera and the current journey intact', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.clock.install()
  await page.goto('/')
  await button(page, 'POST /api/checkout').click()
  const speed = page.getByRole('combobox', { name: 'Zoom speed' })
  await speed.selectOption('instant')
  await page.locator('.hop.handler .hop-button').click()
  const zoom = await page.locator('.percent').innerText()
  await button(page, 'Settings').click()
  const zoomOut = page.getByRole('slider', { name: 'Zoom out', exact: true })
  await zoomOut.fill('1.1')
  await button(page, 'Appearance').click()
  await button(page, 'Dusk').click()
  await field(page, 'Selected file').fill('#ffff88')
  await button(page, 'Restore defaults').click()
  await preset(page, 'Original')
  await button(page, 'Dusk').click()
  await expect(picker(page, 'Selected file')).toHaveValue(themes.dusk.colors.selection)
  await field(page, 'Active connection').fill('#fcd455')
  await button(page, 'Journey timing').click()
  await expect(zoomOut).toHaveValue('1.1')
  await button(page, 'Restore defaults').click()
  await button(page, 'Done').click()
  await expect(page.locator('.percent')).toHaveText(zoom)
  await expect(page.locator('.hop.handler.current')).toBeVisible()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
  await button(page, 'Next step').click()
  await connectionTime(page)
  await expect(page.locator('.guided-connection')).toHaveCSS('color', 'rgb(252, 212, 85)')
  await arrival(page)
  await expect(page.locator('.mini-line.highlight-line')).toContainText('def reserve_stock')
})

test('appearance works without access to storage and tells the user the change is temporary', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new Error('Storage is blocked')
      },
    })
  })
  await page.goto('/')
  await appearance(page)
  await button(page, 'Daylight').click()
  await expect(page.locator('.stage')).toHaveCSS('background-color', 'rgb(241, 245, 249)')
  await expect(page.locator('.timing-footer')).toContainText('Storage unavailable')
  await page.reload()
  await appearance(page)
  await preset(page, 'Original')
})

test('narrow windows keep the settings switch, fields, sharing controls and footer accessible', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await appearance(page)
  await button(page, 'High contrast').click()
  await expect(page.locator('.sample-service').last()).toBeInViewport()
  await field(page, 'Source highlight').fill('#ffbadd')
  await button(page, 'Import theme').scrollIntoViewIfNeeded()
  for (const name of ['Journey timing', 'Import theme', 'Export theme', 'Restore defaults', 'Done']) {
    await expect(button(page, name)).toBeInViewport({ ratio: 1 })
  }
  const widths = await page
    .locator('.appearance-content, .settings .dialog-title, .timing-footer')
    .evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth))
  expect(widths).toEqual([0, 0, 0])
  await button(page, 'Done').click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
})
