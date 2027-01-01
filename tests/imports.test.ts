import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_COUNT, MAX_FILE, MAX_TOTAL, comparePaths } from '../src/analysis/filter'
import { readBrowserFiles } from '../src/analysis/importFiles'

function fixture(path: string, text = 'ok', size = text.length) {
  return {
    name: path.split('/').at(-1)!,
    webkitRelativePath: 'app/' + path,
    size,
    arrayBuffer: async () => {
      if (text === 'unreadable') throw Error('No access')
      return new TextEncoder().encode(text).buffer
    },
  } as File
}

test('browser traversal matches a sorted CLI walk even when the picker reverses its input', async () => {
  const files = ['one.ts', 'shared/a.ts', 'shared.ts', 'shared/b.ts', 'A.md', 'ignored/.env', 'two.ts']
  const a = await readBrowserFiles(files.map((p) => fixture(p)))
  const b = await readBrowserFiles([...files].reverse().map((p) => fixture(p)))
  assert.deepEqual(a, b)
  assert.deepEqual(
    a.inputs.map((f) => f.path),
    ['A.md', 'one.ts', 'shared/a.ts', 'shared/b.ts', 'shared.ts', 'two.ts'],
  )
  assert.equal(comparePaths(['same'], ['same']), 0)
})

test('binary and unreadable files never use up another source file slot', async () => {
  const files = Array.from({ length: MAX_COUNT + 1 }, (_, i) =>
    fixture('z/' + String(i).padStart(4, '0') + '.ts'),
  )
  const project = await readBrowserFiles([
    ...files.reverse(),
    fixture('binary.txt', 'aaa\0'),
    fixture('broken.ts', 'unreadable'),
  ])
  assert.equal(project.inputs.length, MAX_COUNT)
  assert.equal(project.inputs.at(-1)?.path, 'z/3499.ts')
  assert.match(project.warnings!.join(' '), /3,500 file limit.*3500.ts/)
  assert.match(project.warnings!.join(' '), /2 paths skipped \(unreadable or binary\)/)
})

test('charge accepted bytes in order and allow a smaller file later in a batch', async () => {
  const large = Array.from({ length: MAX_TOTAL / MAX_FILE - 1 }, (_, i) =>
    fixture('a/' + i + '.js', 'value', MAX_FILE),
  )
  const files = [
    fixture('0.txt', '\0', MAX_FILE),
    fixture('too-big.txt', 'v', MAX_FILE + 1),
    ...large,
    fixture('b.txt', 'b', MAX_FILE - 1),
    fixture('c.txt', 'cc'),
    fixture('d.txt', 'd'),
  ]
  const project = await readBrowserFiles(files.reverse())
  assert.deepEqual(
    project.inputs.slice(-2).map((f) => f.path),
    ['b.txt', 'd.txt'],
  )
  assert.match(project.warnings!.join(' '), /24 MiB total limit.*c.txt/)
  assert.match(project.warnings!.join(' '), /512 KiB file limit.*too-big.txt/)
})

test('a leading UTF-8 BOM and non-ASCII characters survive the browser import', async () => {
  const value = '\uFEFFclass Note { title = "café" }\r\n'
  const m = await readBrowserFiles([new File([value], 'page.ts')])
  assert.equal(m.inputs[0].text, value)
})
