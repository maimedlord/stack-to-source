import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_COUNT, MAX_FILE, MAX_TOTAL, comparePaths } from '../src/analysis/filter'
import {
  readBrowserFiles,
  readBrowserDirectory,
  type Folder,
  type ReadProgress,
} from '../src/analysis/importFiles'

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

type Child = Folder | Pick<FileSystemFileHandle, 'kind' | 'name' | 'getFile'>

const folder = (name: string, ...children: Child[]): Folder => ({
  name,
  kind: 'directory',
  async *values() {
    yield* children
  },
})
const leaf = (name: string, contents = 'text'): Child => ({
  name,
  kind: 'file',
  getFile: async () => fixture(name, contents),
})

test('a folder handle skips entire dependency and hidden trees before listing or opening anything inside', async () => {
  const listed: string[] = [],
    opened: string[] = []
  const skip = (name: string): Folder => ({
    name,
    kind: 'directory',
    async *values() {
      listed.push(name)
      for (let i = 0; i < 120_000; i++) yield leaf(i + '.ts')
    },
  })
  const blocked = (name: string): Child => ({
    name,
    kind: 'file',
    getFile: async () => {
      opened.push(name)
      throw Error('not allowed')
    },
  })
  const handle = folder(
    'app',
    skip('.git'),
    skip('node_modules'),
    skip('.next'),
    skip('dist'),
    skip('venv'),
    skip('Vendor'),
    leaf('z.ts'),
    folder('web', skip('build'), skip('__pycache__'), leaf('a.ts'), blocked('private.key')),
    blocked('password.json'),
    blocked('.env'),
    blocked('image.png'),
    blocked('../outside.js'),
    blocked('..\\test.js'),
    leaf('A.md'),
    leaf('web.ts'),
  )
  const stages: ReadProgress[] = []
  const project = await readBrowserDirectory(handle, { report: (v) => stages.push(v) })
  const flat = await readBrowserFiles(
    ['web.ts', 'web/a.ts', 'z.ts', 'A.md'].map((p) => fixture(p, 'text')),
  )
  assert.deepEqual(project, flat)
  assert.deepEqual([listed, opened], [[], []])
  assert.ok(stages.some((s) => s.stage === 'scan' && s.skipped === 8 && s.found === 4))
  assert.ok(stages.some((s) => s.stage === 'read' && s.total === 4))
})

test('denied folders and unreadable files are visible without losing other files', async () => {
  const denied: Folder = {
    kind: 'directory',
    name: 'closed',
    values() {
      throw new Error('denied')
    },
  }
  const missing: Child = {
    kind: 'file',
    name: 'gone.ts',
    async getFile() {
      throw Error('deleted')
    },
  }
  const oversized: Child = {
    kind: 'file',
    name: 'large.txt',
    async getFile() {
      return fixture('large.txt', 'ignored', MAX_FILE + 1)
    },
  }
  const ok = await readBrowserDirectory(
    folder('root', denied, missing, oversized, leaf('bin.js', 'a\0'), leaf('ok.js')),
  )
  assert.deepEqual(
    ok.inputs.map((i) => i.path),
    ['ok.js'],
  )
  const notes = ok.warnings!.join(' ')
  assert.match(notes, /folder could not be read.*closed/)
  assert.match(notes, /2 paths skipped \(unreadable or binary\)/)
  assert.match(notes, /512 KiB file limit.*large.txt/)
  await assert.rejects(readBrowserDirectory(denied), /Could not read that folder/)
  await assert.rejects(readBrowserDirectory(folder('root', missing)), /unreadable or binary/)
  await assert.rejects(readBrowserDirectory(folder('root', leaf('.env'))), /No supported/)
})

test('cancellation stops scans, fallback filtering and queued file reads', async () => {
  let visited = 0
  const abort = new AbortController()
  const slow: Folder = {
    kind: 'directory',
    name: 'large',
    async *values() {
      for (let i = 0; i < 1000; i++) {
        visited++
        if (i === 10) abort.abort()
        yield leaf(i + '.ts')
      }
    },
  }
  await assert.rejects(readBrowserDirectory(slow, { signal: abort.signal }), { name: 'AbortError' })
  assert.equal(visited, 11)
  const stop = new AbortController()
  let opened = 0
  const items = Array.from({ length: 100 }, (_, i): Child => ({
    kind: 'file',
    name: i + '.ts',
    async getFile() {
      opened++
      stop.abort()
      return fixture(i + '.ts')
    },
  }))
  await assert.rejects(readBrowserDirectory(folder('src', ...items), { signal: stop.signal }), {
    name: 'AbortError',
  })
  assert.ok(opened > 0 && opened <= 32)
  const filter = new AbortController()
  let accessed = 0
  const files = new Proxy({ length: 120_000 } as ArrayLike<File>, {
    get(target, key) {
      if (key === 'length') return target.length
      accessed++
      return fixture('node_modules/package.js')
    },
  })
  await assert.rejects(
    readBrowserFiles(files, false, { signal: filter.signal, report: () => filter.abort() }),
    { name: 'AbortError' },
  )
  assert.ok(accessed < 10)
})

test('the standard picker filters a six-figure selection without reading ignored contents', async () => {
  let forbidden = 0
  const files = new Proxy({ length: 120_002 } as ArrayLike<File>, {
    get(target, key) {
      if (key === 'length') return target.length
      const n = Number(key)
      if (n === 0) return fixture('web/index.ts')
      if (n === 120_001) return fixture('api/main.py')
      return {
        webkitRelativePath: 'app/ui/node_modules/temp/' + key.toString() + '.ts',
        get size() {
          forbidden++
          return 1
        },
      }
    },
  })
  let yielded = false
  const timer = setTimeout(() => {
    yielded = true
  }, 0)
  const result = await readBrowserFiles(files)
  clearTimeout(timer)
  assert.equal(forbidden, 0)
  assert.ok(yielded)
  assert.deepEqual(
    result.inputs.map((i) => i.path),
    ['api/main.py', 'web/index.ts'],
  )
})
