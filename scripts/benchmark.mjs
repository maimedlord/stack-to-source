// A reproducible load test. No fixture tree, real repository or cache file
// required. By default 1% is application code and 99% installed packages.
import assert from 'node:assert/strict'
import { Engine } from '../engine/engine.mjs'
const n = Number(process.argv[2] || 100000)
const scope = process.argv[3] || 'application'
if (!Number.isInteger(n) || n < 100 || n > 10000000) throw Error('Choose 100 to 10,000,000 files.')
const sources = Math.floor(n / 100)
const body = Buffer.from('export function inspect(value: number) { return value + 1 }\n')
async function* chunks(size, get) {
  for (let i = 0; i < size; i += 512)
    yield Array.from({ length: Math.min(512, size - i) }, (_, j) => get(i + j))
}
const directory = (name) => [name, 'dir', 0, '']
const io = {
  async *list(path) {
    if (!path) {
      yield [directory('app'), directory('node_modules')]
      return
    }
    const [root, child] = path.split('/')
    const count = root === 'app' ? sources : n - sources
    if (!child) {
      yield* chunks(Math.ceil(count / 1000), (i) => directory('group' + i))
      return
    }
    const start = Number(child.slice(5)) * 1000
    yield* chunks(Math.min(1000, count - start), (i) => [
      'file' + (i + start) + '.ts',
      'file',
      body.length,
      'v1',
    ])
  },
  async read(requests) {
    return requests.map(({ at, max }) => ({
      data: body.subarray(at, at + max),
      version: 'v1',
      size: body.length,
    }))
  },
}
const e = new Engine({ title: 'Generated', io, options: { scope, memory: 512 } })
let peak = 0
const monitor = setInterval(() => {
  peak = Math.max(peak, e.status().memory)
}, 100)
try {
  for (let pass = 0; pass < 2; pass++) {
    e.start()
    await e.job
    assert.ifError(e.failure)
    const { count, elapsed } = e.status()
    assert.equal(count.discovered, n)
    assert.equal(count.indexed, ['complete', 'dependencies'].includes(scope) ? n : sources)
    if (pass) assert.equal(count.bytes, 0)
    const last = (await e.request('catalog', { query: 'file' + (n - sources - 1) + '.ts' })).rows.at(-1)
    assert.ok(last)
    const view = await e.request('view', { folder: last.parent, all: true })
    assert.ok(view.rows.length <= view.pageSize)
    assert.equal((await e.request('source', { id: last.id })).text, body.toString())
    console.log(
      JSON.stringify({
        pass: pass + 1,
        scope,
        elapsedMs: elapsed,
        peakRSSMiB: peak,
        discovered: count.discovered,
        indexed: count.indexed,
        reused: count.reused,
        windows: count.windows,
        reusedWindows: count.reusedWindows,
        errors: count.errors,
      }),
    )
  }
} finally {
  clearInterval(monitor)
  await e.close()
}
