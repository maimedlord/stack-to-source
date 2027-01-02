import { test, expect, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function start(page: Page) {
  await page.goto('/')
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
}
async function open(page: Page) {
  await page.getByRole('button', { name: 'Open repository', exact: true }).first().click()
  return page.getByRole('button', { name: /Choose a folder/ })
}

test('the directory picker requests read access and follows a local folder handle to a map', async ({
  page,
}) => {
  await start(page)
  const sent: string[] = []
  page.on('request', (req) => {
    if (req.method() !== 'GET' || !req.url().startsWith('http://127.0.0.1:47173/')) sent.push(req.url())
  })
  // Use the browser's own file and directory handles. Only the OS dialog is substituted.
  await page.evaluate(async () => {
    const storage = await navigator.storage.getDirectory()
    const root = await storage.getDirectoryHandle('Warehouse', { create: true })
    const web = await root.getDirectoryHandle('web', { create: true })
    const deps = await web.getDirectoryHandle('node_modules', { create: true })
    const put = async (dir: FileSystemDirectoryHandle, name: string, body: string) => {
      const file = await dir.getFileHandle(name, { create: true })
      const writer = await file.createWritable()
      await writer.write(body)
      await writer.close()
    }
    await put(
      web,
      'page.jsx',
      `function Order(){return <button onClick={()=>fetch('/orders')}>Orders</button>}`,
    )
    await put(
      root,
      'api.py',
      `@app.get('/orders')\ndef list_orders(): return db.execute("SELECT * FROM orders")`,
    )
    await put(root, 'schema.sql', 'CREATE TABLE orders(id int);')
    await put(root, '.env', 'HIDDEN')
    await put(deps, 'unused.js', 'ignored')
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async (options: { mode: string }) => {
        if (options.mode !== 'read') throw Error('Read only')
        return root
      },
    })
  })
  const pick = await open(page)
  await expect(page.getByRole('button', { name: 'Use standard picker' })).toBeVisible()
  await pick.click()
  await expect(page.locator('.project-btn strong')).toHaveText('Warehouse')
  await expect(page.locator('.stats')).toContainText('3 files')
  await page
    .getByRole('button', { name: /GET \/orders/ })
    .first()
    .click()
  await expect(page.locator('.hop.table')).toHaveCount(1)
  expect(sent).toEqual([])
  await page.reload()
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
})

test('canceling a slow read keeps the map and ignores late results', async ({ page }) => {
  await start(page)
  await page.evaluate(() => {
    const waiting = new Promise<void>((resolve) =>
      window.addEventListener('releasefolder', () => resolve(), { once: true }),
    )
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => ({
        name: 'Slow',
        kind: 'directory',
        async *values() {
          for (let i = 0; i < 32; i++)
            yield {
              name: 'file-' + i + '.ts',
              kind: 'file',
              getFile: async () => new File(['export const n=1'], 'source.ts'),
            }
          yield {
            name: 'one.ts',
            kind: 'file',
            async getFile() {
              await waiting
              return new File(['export const delay=1'], 'one.ts')
            },
          }
        },
      }),
    })
  })
  await (await open(page)).click()
  await expect(page.getByRole('progressbar', { name: 'Reading source files' })).toHaveAttribute(
    'value',
    '32',
  )
  await expect(page.locator('.loading small')).toHaveText('32 of 33 files checked')
  await page.keyboard.press('Control+k')
  await expect(page.locator('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.locator('.loading')).toHaveCount(0)
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
  await (await open(page)).click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.loading')).toHaveCount(0)
  await page.evaluate(() => window.dispatchEvent(new Event('releasefolder')))
  await page.getByRole('button', { name: 'Switch project' }).click()
  await page.getByRole('button', { name: 'Explore this app' }).click()
  await expect(page.locator('.project-btn strong')).toHaveText('Stack to Source')
  await expect(page.locator('.toast')).toHaveCount(0)
})

test('picker cancellation is silent, blocked access shows a recovery path and standard selection works', async ({
  page,
}) => {
  await start(page)
  await page.evaluate(() => {
    let count = 0
    Object.defineProperty(window, 'showDirectoryPicker', {
      value: async () => {
        throw new DOMException('Denied', count++ === 0 ? 'AbortError' : 'NotAllowedError')
      },
    })
  })
  await (await open(page)).click()
  await expect(page.locator('.loading')).toHaveCount(0)
  await expect(page.locator('.toast')).toHaveCount(0)
  await (await open(page)).click()
  await expect(page.getByRole('alert')).toContainText('standard picker')
  await expect(page.locator('.project-btn strong')).toHaveText('Orbit Store')
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await open(page)
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Use standard picker' }).click(),
  ])
  await chooser.setFiles('examples/marketplace')
  await expect(page.locator('.project-btn strong')).toHaveText('marketplace')
})

test('a dropped folder reads every page of directory entries and prunes ignored subfolders', async ({
  page,
  browserName,
}, info) => {
  test.skip(browserName !== 'chromium', 'Chromium drag event driver')
  const root = info.outputPath('Freight')
  const ignored = join(root, 'ui', 'node_modules')
  await mkdir(ignored, { recursive: true })
  await Promise.all(
    Array.from({ length: 115 }, (_, i) => writeFile(join(root, 'note-' + i + '.txt'), 'note')),
  )
  await writeFile(join(root, 'ui', 'index.ts'), 'export const example = 123')
  await writeFile(join(ignored, 'vendor.ts'), 'ignored')
  await start(page)
  const dest = await open(page)
  await dest.scrollIntoViewIfNeeded()
  const box = (await dest.boundingBox())!
  const client = await page.context().newCDPSession(page)
  const params = {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    data: { items: [], files: [root], dragOperationsMask: 1 },
  }
  await client.send('Input.dispatchDragEvent', { type: 'dragEnter', ...params })
  await client.send('Input.dispatchDragEvent', { type: 'dragOver', ...params })
  await expect(page.getByText('Drop to open')).toBeVisible()
  await client.send('Input.dispatchDragEvent', { type: 'drop', ...params })
  await expect(page.locator('.project-btn strong')).toHaveText('Freight')
  await expect(page.locator('.stats')).toContainText('116 files')
})
