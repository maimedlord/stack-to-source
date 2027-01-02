import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
await copyFile('LICENSE', 'dist/license.txt')
const pkg = JSON.parse(await readFile('package.json', 'utf8'))
const names = [...new Set([...Object.keys(pkg.dependencies), 'scheduler', '@lezer/lr', 'pend'])].sort()
const notices = [
  'Stack to Source third-party notices',
  'Software and fonts used by the local viewer and server.',
]
for (const name of names) {
  const dir = join('node_modules', name)
  const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const license = await readFile(join(dir, name === 'simple-icons' ? 'LICENSE.md' : 'LICENSE'), 'utf8')
  notices.push('='.repeat(70), name + ' ' + meta.version, license.trim())
}
await writeFile('dist/third-party-notices.txt', notices.join('\n\n') + '\n')
