import { expect, test, type Page } from '@playwright/test'

const launch = (page: Page) => page.getByRole('dialog', { name: 'Large repository engine' })
const plan = (page: Page) => page.getByRole('dialog', { name: 'Repository assessment' })
const progress = (page: Page) => page.getByRole('dialog', { name: 'Repository progress' })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()
const settings = (page: Page) => page.getByRole('dialog', { name: 'Repository index' })
const submit = (page: Page) =>
  plan(page).getByRole('button', { name: /^Start (with recommended settings|indexing|anyway)/ })
async function picker(page: Page) {
  await button(page, 'Open repository').click()
  await page.getByRole('button', { name: /Large repository engine/ }).click()
}
async function ready(page: Page) {
  await expect(page.locator('.eng-status')).toContainText('Index ready', { timeout: 10000 })
  await expect(progress(page)).toHaveCount(0)
}
async function leave(page: Page) {
  await page.locator('.eng-status').click()
  await settings(page).getByRole('button', { name: 'End session' }).click()
  await expect(page.locator('.eng-status')).toHaveCount(0)
}
async function stagedPicker(page: Page) {
  await page.addInitScript(() => {
    // Hold a directory and a body independently. Only the test releases them.
    const listing = new Promise<void>((resolve) =>
      window.addEventListener('allow-list', () => resolve(), { once: true }),
    )
    const reading = new Promise<void>((resolve) =>
      window.addEventListener('allow-content', () => resolve(), { once: true }),
    )
    function file() {
      return {
        name: 'index.ts',
        kind: 'file',
        async getFile() {
          const f = new File(['export function run(){return 3}'], 'index.ts', { lastModified: 1234 })
          const slice = f.slice.bind(f)
          f.slice = (start, end) => {
            console.log('reading-content')
            const part = slice(start, end)
            const buffer = part.arrayBuffer.bind(part)
            part.arrayBuffer = async () => {
              await reading
              return buffer()
            }
            return part
          }
          return f
        },
      }
    }
    function directory(name: string) {
      return {
        name,
        kind: 'directory',
        async *values(): AsyncGenerator<unknown> {
          console.log('listing ' + name)
          if (name === 'Synthetic') {
            yield directory('web')
            yield directory('api')
          } else {
            await listing
            yield file()
          }
        },
        async getDirectoryHandle(next: string): Promise<unknown> {
          return directory(next)
        },
        async getFileHandle() {
          return file()
        },
      }
    }
    Object.defineProperty(window, 'showDirectoryPicker', { value: async () => directory('Synthetic') })
  })
  await page.goto('/')
  await picker(page)
  await button(page, 'Choose folder').click()
  await expect(progress(page).getByText('web', { exact: true }).first()).toBeVisible()
}

test('animated discovery, measured indexing, pause, minimize and completion use a single directory walk', async ({
  page,
}) => {
  const events: string[] = []
  page.on('console', (m) => events.push(m.text()))
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await stagedPicker(page)
  const d = progress(page)
  await expect(d.getByText('Finding files')).toBeVisible()
  await expect(d.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow', /.+/)
  await expect(d.locator('.eng-sweep')).toHaveCSS('animation-name', 'eng-sweep')
  await button(page, 'Pause').click()
  await expect(d.getByText('Paused')).toBeVisible()
  await expect(d.locator('.eng-sweep')).toHaveCSS('animation-play-state', 'paused')
  await page.evaluate(() => window.dispatchEvent(new Event('allow-list')))
  await button(page, 'Resume').click()
  await expect(plan(page)).toBeVisible()
  await expect(plan(page)).toContainText('2 in scope')
  await expect(submit(page)).toBeFocused()
  await expect(plan(page).getByRole('radio')).toHaveCount(3)
  await expect(plan(page).getByText('Disk space')).toBeVisible()
  expect(events).not.toContain('reading-content')
  await plan(page).getByText('Lightweight', { exact: true }).click()
  await expect(plan(page).getByRole('radio', { name: /Lightweight/ })).toBeChecked()
  await submit(page).click()
  await expect(d.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0')
  await expect(d).toContainText('0 of 2 files')
  await expect(d).toContainText('Index budget')
  await button(page, 'Minimize').click()
  await expect(d).toHaveCount(0)
  await expect(page.locator('.eng-status')).toContainText('0%')
  await page.locator('.eng-status').click()
  await expect(d.getByRole('button', { name: 'Pause' })).toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('allow-content')))
  await ready(page)
  expect(events.filter((s) => s.startsWith('listing ')).sort()).toEqual([
    'listing Synthetic',
    'listing api',
    'listing web',
  ])
  expect(events).toContain('reading-content')
  await leave(page)
})

test('a missed status update recovers without restarting discovery or losing the approval step', async ({
  page,
}) => {
  await stagedPicker(page)
  let dropped = false
  await page.route('**/api/engine', async (route) => {
    if (!dropped && route.request().postDataJSON().action === 'status') {
      dropped = true
      await route.abort()
    } else await route.continue()
  })
  await expect(progress(page).getByRole('alert')).toContainText('Reconnecting')
  await page.evaluate(() => window.dispatchEvent(new Event('allow-list')))
  await expect(plan(page)).toBeVisible()
  await expect(plan(page).getByText(/Reconnecting/)).toHaveCount(0)
  await expect(plan(page)).toContainText('2 in scope')
  await button(page, 'Cancel').click()
  await expect(page.locator('.eng-status')).toHaveCount(0)
})

test('reduced motion and narrow layouts support cancelling an in-flight directory request', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const actions: string[] = []
  page.on('request', (r) => {
    if (r.url().endsWith('/api/engine')) actions.push(r.postDataJSON().action)
  })
  await stagedPicker(page)
  await expect(progress(page).locator('.eng-sweep')).toHaveCSS('animation-name', 'none')
  await expect(progress(page).locator('.eng-sprout').first()).toHaveCSS('animation-name', 'none')
  await expect(progress(page).getByRole('button', { name: 'Cancel' })).toBeInViewport()
  await button(page, 'Cancel').click()
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
  await expect.poll(() => actions.includes('close')).toBe(true)
  expect(actions).not.toContain('source')
  expect(actions).not.toContain('approve')
  await page.evaluate(() => window.dispatchEvent(new Event('allow-list')))
  await expect(page.locator('.eng-status')).toHaveCount(0)
})

test('approval can be cancelled without reading any source on narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 350, height: 690 })
  const reads: string[] = []
  page.on('console', (m) => {
    if (m.text() === 'reading-content') reads.push(m.text())
  })
  await stagedPicker(page)
  await page.evaluate(() => window.dispatchEvent(new Event('allow-list')))
  const d = plan(page)
  await expect(d).toBeVisible()
  await expect(submit(page)).toBeInViewport()
  await d.getByRole('button', { name: /Advanced settings/ }).click()
  await d.getByLabel('Memory budget (MiB)').fill('256')
  await d.getByLabel('Analysis workers').fill('6')
  await submit(page).click()
  await expect(d.getByRole('alert')).toContainText('128 MiB')
  for (const selector of ['.eng-review', '.eng-body', '.eng-scan-footer']) {
    const delta = await d.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(delta).toBeLessThanOrEqual(1)
  }
  await d.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('.eng-status')).toHaveCount(0)
  expect(reads).toEqual([])
})

test('matching real handles remember budgets, isolate same-named repositories and restore approval defaults', async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => {
        const dir = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle(location.hash || 'one', { create: true })
        const repo = await dir.getDirectoryHandle('same-name', { create: true })
        await repo.getFileHandle('module.ts', { create: true })
        return repo
      },
    })
  })
  await page.goto('/')
  await picker(page)
  await button(page, 'Choose folder').click()
  await plan(page)
    .getByRole('button', { name: /Advanced settings/ })
    .click()
  await plan(page).getByLabel('Memory budget (MiB)').fill('640')
  await plan(page).getByLabel('Analysis workers').fill('1')
  await plan(page)
    .getByLabel(/Remember settings/)
    .check()
  await submit(page).click()
  await ready(page)
  await leave(page)
  expect(await page.evaluate(() => JSON.stringify(localStorage).includes('same-name'))).toBe(false)

  await page.goto('/#another')
  await picker(page)
  await button(page, 'Choose folder').click()
  await expect(plan(page).getByLabel(/Remember settings/)).not.toBeChecked()
  await expect(plan(page).getByText(/Remembered budget/)).toHaveCount(0)
  await button(page, 'Cancel').click()
  await expect(page.locator('.eng-status')).toHaveCount(0)
  await page.goto('/')
  await picker(page)
  await button(page, 'Choose folder').click()
  await expect(plan(page).getByLabel(/Remember settings/)).toBeChecked()
  await expect(plan(page).getByLabel('Memory budget (MiB)')).toHaveValue('640')
  await plan(page).getByRole('combobox').selectOption('auto')
  await submit(page).click()
  await ready(page)
  await leave(page)
  await page.reload()
  await picker(page)
  await expect(launch(page).getByRole('combobox')).toHaveValue('auto')
  await button(page, 'Choose folder').click()
  await ready(page)
  await button(page, 'Engine settings').click()
  await expect(settings(page).getByLabel('Memory budget (MiB)')).toHaveValue('640')
  await settings(page).getByRole('button', { name: 'Restore defaults' }).click()
  await settings(page).getByRole('button', { name: 'Apply and restart' }).click()
  await expect(settings(page)).toHaveCount(0)
  await ready(page)
  await leave(page)
  await picker(page)
  await expect(launch(page).getByRole('combobox')).toHaveValue('ask')
  await button(page, 'Choose folder').click()
  await expect(plan(page).getByLabel(/Remember settings/)).not.toBeChecked()
  await button(page, 'Cancel').click()
})

test('automatic recommendations are opt-in and run without a per-folder record', async ({ page }) => {
  const actions: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/api/engine')) actions.push(req.postDataJSON().action)
  })
  await stagedPicker(page)
  await page.evaluate(() => window.dispatchEvent(new Event('allow-list')))
  await expect(plan(page)).toBeVisible()
  await plan(page).getByRole('combobox').selectOption('auto')
  await plan(page).getByRole('button', { name: 'Restore defaults' }).click()
  await expect(plan(page).getByRole('combobox')).toHaveValue('ask')
  await button(page, 'Cancel').click()
  await expect(page.locator('.eng-status')).toHaveCount(0)
  await picker(page)
  await launch(page).getByRole('combobox').selectOption('auto')
  await button(page, 'Choose folder').click()
  await page.evaluate(() => window.dispatchEvent(new Event('allow-content')))
  await ready(page)
  expect(actions).not.toContain('approve')
  expect(
    await page.evaluate(() => Object.keys(localStorage).filter((k) => k.includes('engine.budget'))),
  ).toEqual([])
  await leave(page)
})
