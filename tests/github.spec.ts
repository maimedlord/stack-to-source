import { test, expect, type Page } from '@playwright/test'

const host = 'http://127.0.0.1:47176/'
const hub = (page: Page) => page.getByRole('dialog', { name: 'GitHub repositories' })
const button = (page: Page, name: string) => hub(page).getByRole('button', { name, exact: true })
const panel = (page: Page) => page.getByRole('dialog', { name: 'Repository index' })
const status = (page: Page) => page.locator('.eng-status')
const review = (page: Page) => page.getByRole('dialog', { name: 'Repository assessment' })
const record = (page: Page, name: string) =>
  hub(page).getByRole('article', { name: 'fixture/' + name, exact: true })
async function open(page: Page) {
  await page.getByRole('button', { name: 'Open repository', exact: true }).first().click()
  await page.getByRole('button', { name: /^Open from GitHub/ }).click()
  await expect(hub(page)).toBeVisible()
}
async function preview(page: Page, name: string) {
  await open(page)
  await hub(page)
    .getByLabel('Repository URL or owner/repository')
    .fill('https://github.com/fixture/' + name)
  await button(page, 'Preview').click()
  await expect(button(page, 'Download and open')).toBeVisible()
}
async function approve(page: Page) {
  await expect(review(page)).toBeVisible({ timeout: 10000 })
  await expect(review(page)).toContainText('18 in scope')
  await review(page)
    .getByRole('button', { name: /^Start / })
    .click()
  await expect(status(page)).toContainText('Index ready', { timeout: 12000 })
}
async function end(page: Page) {
  await status(page).click()
  await panel(page).getByRole('button', { name: 'End session' }).click()
  await expect(status(page)).toHaveCount(0)
}
async function downloads(page: Page, name: string) {
  await open(page)
  await button(page, 'Downloads').click()
  await expect(record(page, name)).toBeVisible()
}
async function remove(page: Page, name: string) {
  await record(page, name)
    .getByRole('button', { name: /^Delete / })
    .click()
  await button(page, 'Delete download').click()
  await expect(hub(page).getByText('Deleted the ZIP and its saved index.')).toBeVisible()
  await expect(record(page, name)).toHaveCount(0)
}
async function browserFolder(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async (options: { mode: string }) => {
        if (options.mode !== 'readwrite') throw Error('Expected a writable location')
        const folder = await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle('My projects', { create: true })
        await folder.getFileHandle('personal.txt', { create: true })
        return folder
      },
    })
  })
}
async function folderFiles(page: Page) {
  return page.evaluate(async () => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('My projects')
    const names = []
    for await (const name of (
      folder as FileSystemDirectoryHandle & { keys(): AsyncIterable<string> }
    ).keys())
      names.push(name)
    return names.sort()
  })
}

test('browse, release preview, saved index, pinned evidence, update check and deletion', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(host)
  await open(page)
  await button(page, 'Browse GitHub').click()
  const d = hub(page)
  await d.getByLabel('Keywords').fill('shop')
  await d.getByLabel('Language').fill('TypeScript')
  await d.getByLabel('Topic').fill('web')
  await d.getByLabel('Minimum stars').fill('300')
  await d.getByLabel('Sort by').selectOption('updated')
  await button(page, 'Search').click()
  await button(page, 'Preview fixture/shop').click()
  await expect(d).toContainText('Estimated ZIP')
  await button(page, 'Change revision').click()
  await d.getByLabel('Revision type').selectOption('release')
  await d.getByLabel('Releases').selectOption('v1')
  await button(page, 'Review revision').click()
  await expect(d.locator('.gh-ref')).toContainText('v1')
  await d.getByLabel(/Save index/).check()
  await button(page, 'Download and open').click()
  await approve(page)
  await page
    .locator('.eng-bar')
    .getByRole('button', { name: /Journeys/ })
    .click()
  await panel(page)
    .getByRole('button', { name: /POST \/api\/checkout/ })
    .click()
  await expect(page.locator('.journey-steps .hop')).toHaveCount(9)
  await page.getByRole('button', { name: 'Start journey', exact: true }).first().click()
  for (let i = 0; i < 2; i++)
    await page.getByRole('button', { name: 'Next step', exact: true }).first().click()
  const link = 'https://github.com/fixture/shop/blob/' + 'a'.repeat(40) + '/nginx/nginx.conf#L4'
  const proof = page.locator('.hop-proof:visible')
  await expect(proof.locator('a[href="' + link + '"]').first()).toBeVisible()
  expect(await proof.locator('.gh-evidence').count()).toEqual(
    await proof.locator('.evidence-line').count(),
  )
  await page.getByRole('button', { name: 'Read Upstream address in nginx/nginx.conf at line 4' }).click()
  await expect(page.locator('.reader footer .gh-evidence')).toHaveAttribute('href', link)
  await expect(page.locator('.reader footer .gh-evidence')).toHaveAttribute('rel', 'noopener noreferrer')
  await page.keyboard.press('Escape')
  await end(page)
  await page.reload()
  await downloads(page, 'shop')
  const row = record(page, 'shop')
  await expect(row).not.toContainText('Index 0 B')
  await row.getByRole('button', { name: 'Check for updates' }).click()
  await expect(row).toContainText('v2')
  await row.getByText('Review download').click()
  await expect(d.locator('.gh-ref')).toContainText('bbbbbbbbbb')
  await button(page, 'Back').click()
  await row.getByRole('button', { name: 'Reopen' }).click()
  await expect(d.getByLabel(/Save index/)).toBeChecked()
  await button(page, 'Open snapshot').click()
  await approve(page)
  await end(page)
  await downloads(page, 'shop')
  await remove(page, 'shop')
  expect(errors).toEqual([])
})

test('browser-selected folder retains one ZIP, reopens after a reload and removes only that download', async ({
  page,
}) => {
  await browserFolder(page)
  await page.goto(host)
  await preview(page, 'folder')
  await button(page, 'Browse…').click()
  await expect(hub(page).getByText('My projects')).toBeVisible()
  await button(page, 'Download and open').click()
  await approve(page)
  await end(page)
  const files = await folderFiles(page)
  expect(files).toHaveLength(2)
  expect(files[0]).toMatch(/^fixture-folder-\w+-\w+\.zip$/)
  await page.reload()
  await downloads(page, 'folder')
  await record(page, 'folder').getByRole('button', { name: 'Reopen' }).click()
  await button(page, 'Open snapshot').click()
  await approve(page)
  await end(page)
  await downloads(page, 'folder')
  await remove(page, 'folder')
  expect(await folderFiles(page)).toEqual(['personal.txt'])
})

test('leaving the map releases its saved snapshot without deleting the ZIP', async ({ page }) => {
  await page.goto(host)
  await preview(page, 'reload')
  await button(page, 'Download and open').click()
  await approve(page)
  await downloads(page, 'reload')
  const row = record(page, 'reload')
  await expect(row.getByRole('button', { name: 'Reopen' })).toBeDisabled()
  await expect(row.getByRole('button', { name: /^Delete / })).toBeDisabled()
  await page.reload()
  await downloads(page, 'reload')
  await expect(async () => {
    await button(page, 'Refresh downloads').click()
    await expect(row.getByRole('button', { name: 'Reopen' })).toBeEnabled({ timeout: 1000 })
  }).toPass({ timeout: 8000 })
  await remove(page, 'reload')
})

test('an edited browser ZIP survives cleanup and can be forgotten', async ({ page }) => {
  await browserFolder(page)
  await page.goto(host)
  await preview(page, 'edited')
  await button(page, 'Browse…').click()
  await expect(hub(page).getByText('My projects')).toBeVisible()
  await button(page, 'Download and open').click()
  await approve(page)
  await end(page)
  const [name] = await folderFiles(page)
  await page.evaluate(async (name) => {
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('My projects')
    const writer = await (await folder.getFileHandle(name)).createWritable()
    await writer.write('edited content')
    await writer.close()
  }, name)
  await downloads(page, 'edited')
  await record(page, 'edited')
    .getByRole('button', { name: /^Delete / })
    .click()
  await button(page, 'Delete download').click()
  await expect(hub(page).getByRole('alert')).toContainText('left untouched')
  await hub(page)
    .getByText(/Keep the ZIP and remove only/)
    .click()
  await expect(record(page, 'edited')).toHaveCount(0)
  expect(await folderFiles(page)).toEqual([name, 'personal.txt'])
})

test('temporary sessions use the approved commit, survive engine restart and never create a library entry', async ({
  page,
}) => {
  await page.goto(host)
  await preview(page, 'transient')
  const d = hub(page)
  await button(page, 'Change revision').click()
  await d.getByLabel('Revision type').selectOption('commit')
  await d.getByLabel('Commit ID').fill('bbbbbbb')
  await button(page, 'Review revision').click()
  await d.getByLabel(/Temporary download/).check()
  await expect(d.getByLabel(/Save index/)).toHaveCount(0)
  await button(page, 'Download and open').click()
  await approve(page)
  await page.locator('.eng-bar').getByRole('button', { name: 'Engine settings' }).click()
  await expect(panel(page).getByRole('link', { name: /View on GitHub/ })).toHaveAttribute(
    'href',
    'https://github.com/fixture/transient/tree/' + 'b'.repeat(40),
  )
  await expect(panel(page).getByLabel(/Save index/)).toHaveCount(0)
  await expect(panel(page).getByLabel(/Refresh automatically/)).toHaveCount(0)
  await panel(page).getByRole('button', { name: 'Apply and restart' }).click()
  await expect(panel(page)).toHaveCount(0)
  await expect(status(page)).toContainText('Index ready', { timeout: 12000 })
  await end(page)
  await open(page)
  await button(page, 'Downloads').click()
  await expect(d.getByText(/in ZIPs and indexes/)).toBeVisible()
  await expect(record(page, 'transient')).toHaveCount(0)
})

test('narrow layout, branch picker, reduced motion, cancellation and GitHub errors leave the map available', async ({
  page,
}) => {
  await page.setViewportSize({ width: 355, height: 675 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.url().endsWith('/api/github')) sent.push(req.postDataJSON().action)
  })
  await page.goto(host)
  await open(page)
  const d = hub(page)
  await d.getByLabel('Repository URL or owner/repository').fill('https://example.invalid/not/a/repo')
  await button(page, 'Preview').click()
  await expect(d.getByRole('alert')).toContainText('github.com')
  expect(sent).toHaveLength(0)
  await button(page, 'Browse GitHub').click()
  await d.getByLabel('Keywords').fill('limited')
  await button(page, 'Search').click()
  await expect(d.getByRole('alert')).toContainText('limiting')
  await button(page, 'Open from GitHub').click()
  await d.getByLabel('Repository URL or owner/repository').fill('fixture/slow')
  await button(page, 'Preview').click()
  await button(page, 'Change revision').click()
  await d.getByLabel('Branches', { exact: true }).selectOption('feat/catalog')
  await button(page, 'Review revision').click()
  await expect(d.locator('.gh-ref')).toContainText('feat/catalog')
  await expect(button(page, 'Download and open')).toBeInViewport()
  for (const node of ['.gh-hub', '.gh-body', '.gh-footer']) {
    expect(await d.locator(node).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(
      1,
    )
  }
  await button(page, 'Download and open').click()
  await expect(d.getByRole('progressbar')).toBeVisible()
  await expect(d.locator('.eng-sweep')).toHaveCSS('animation-name', 'none')
  await button(page, 'Cancel download').click()
  await expect.poll(() => sent.includes('cancel')).toBe(true)
  await button(page, 'Close GitHub').click()
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
})

test('a failed revision lookup clears the older preview and offers no stale download', async ({
  page,
}) => {
  await page.goto(host)
  await preview(page, 'missing-tag')
  await button(page, 'Change revision').click()
  await hub(page).getByLabel('Revision type').selectOption('release')
  await hub(page).getByLabel('Release tag').fill('no-such-tag')
  await button(page, 'Review revision').click()
  await expect(hub(page).getByRole('alert')).toContainText('could not match')
  await expect(button(page, 'Download and open')).toHaveCount(0)
  await expect(hub(page).getByLabel('Repository URL or owner/repository')).toHaveValue(
    'https://github.com/fixture/missing-tag/releases/tag/no-such-tag',
  )
})

test('a cancellation during job creation releases the ticket as soon as it arrives', async ({
  page,
}) => {
  let proceed!: () => void
  const resume = new Promise<void>((resolve) => {
    proceed = resolve
  })
  let created!: () => void
  const started = new Promise<void>((resolve) => {
    created = resolve
  })
  await page.route('**/api/github', async (route) => {
    if (route.request().postDataJSON()?.action === 'download') {
      const response = await route.fetch()
      created()
      await resume
      await route.fulfill({ response })
    } else await route.continue()
  })
  await page.goto(host)
  await preview(page, 'slow')
  await button(page, 'Download and open').click()
  await started
  const released = page.waitForResponse(
    (r) => r.url().endsWith('/api/github') && r.request().postDataJSON()?.action === 'cancel',
  )
  await button(page, 'Cancel').click()
  proceed()
  expect((await released).ok()).toBeTruthy()
  await expect(button(page, 'Download and open')).toBeVisible()
  await expect(review(page)).toHaveCount(0)
})

test('a browser that cannot persist handles can reselect the folder and verify the ZIP', async ({
  page,
}) => {
  await browserFolder(page)
  await page.addInitScript(() => {
    const original = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name: string, version?: number) => {
      if (name === 'stack-to-source-downloads') throw new DOMException('Disabled', 'SecurityError')
      return original(name, version)
    }
  })
  await page.goto(host)
  await preview(page, 'permission')
  await button(page, 'Browse…').click()
  await expect(hub(page).getByText('My projects')).toBeVisible()
  await button(page, 'Download and open').click()
  await approve(page)
  await end(page)
  await page.reload()
  await downloads(page, 'permission')
  await record(page, 'permission').getByRole('button', { name: 'Reopen' }).click()
  await button(page, 'Open snapshot').click()
  await approve(page)
  await end(page)
  await downloads(page, 'permission')
  await remove(page, 'permission')
  expect(await folderFiles(page)).toEqual(['personal.txt'])
})

test('GitHub endpoints enforce local request headers and never accept arbitrary engine folders', async ({
  request,
}) => {
  const headers = { 'X-Stack-To-Source-Local': '1' }
  const data = { action: 'library' }
  expect((await request.get(host + 'api/github')).status()).toBe(405)
  expect((await request.post(host + 'api/github', { data })).status()).toBe(403)
  expect(
    (
      await request.post(host + 'api/github', {
        headers: { ...headers, Origin: 'https://example.invalid' },
        data,
      })
    ).status(),
  ).toBe(403)
  expect(
    (
      await request.post(host + 'api/github', {
        headers,
        data: { action: 'download', args: { token: 'none', location: '../' } },
      })
    ).status(),
  ).toBe(400)
  expect(
    (
      await request.post(host + 'api/engine', {
        headers,
        data: { action: 'open', args: { mode: 'github', ticket: 'no-such-ticket', root: '..' } },
      })
    ).status(),
  ).toBe(400)
})
