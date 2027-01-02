import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine } from '../../engine/engine.mjs'
import { localIO, remoteIO } from '../../engine/io.mjs'
import { engineOptions, safePath, blockSize, defaultReadSize } from '../../src/engine/options.ts'
import { deleteIndex } from '../../engine/store.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'stack-engine-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'repo')
  mkdirSync(root)
  const put = (path, data) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), data)
  }
  return { put, root, file: join(dir, 'cache.sqlite') }
}
async function run(e) {
  e.start()
  await e.job
  assert.ifError(e.failure)
  assert.equal(e.phase, 'ready')
  return e.count
}
function open(t, root, options = {}, file, extra = {}) {
  const e = new Engine({ title: 'test', io: localIO(root), options, file, ...extra })
  t.after(() => e.close())
  return e
}
test('The same analyzer yields line-backed journeys, service rollups and paged map views', async (t) => {
  const e = open(t, 'examples/marketplace')
  const c = await run(e)
  assert.equal(c.browser, 3)
  assert.equal(c.verified, 2)
  assert.equal(c.services, 5)
  const overview = await e.request('view')
  assert.equal(overview.rows.length, 5)
  const group = overview.edges.find((l) => l.kind === 'request' && l.weight === 3)
  assert.ok(group)
  const refs = await e.request('connections', { from: group.src, to: group.dst, kind: group.kind })
  assert.equal(refs.rows.length, 3)
  for (const ref of refs.rows) {
    assert.ok(ref.source.startsWith('web/'))
    assert.ok(ref.destination.startsWith('api/'))
    assert.ok(
      (await e.request('source', { id: ref.id })).text.split('\n')[ref.line - 1].includes('fetch('),
    )
  }
  assert.equal(JSON.stringify(overview).includes('onClick'), false)
  const page = await e.request('journeys', { filter: 'verified' })
  assert.equal(page.rows.length, 2)
  const map = await e.request('view', { journey: page.rows[0].id })
  for (const b of map.journey.branches)
    for (const h of b.hops)
      for (const p of h.proof) {
        const f = map.rows.find((f) => f.path === p.file)
        assert.ok(f && p.line > 0 && p.line <= f.lines)
        assert.ok((await e.request('source', { id: f.id, line: p.line })).text)
      }
  const clean = await run(e)
  assert.equal(clean.bytes, 0)
  assert.equal(clean.reused, c.processed)
  assert.equal(clean.reusedWindows, 1)
  assert.equal(clean.relationships, c.relationships)
})

test('incremental saved index handles edits, moves and removals and never stores source bodies', async (t) => {
  const { put, root, file } = fixture(t)
  const marker = 'PRIVATE_RAW_MARKER_9ef1a5'
  put('src/script.ts', "import {hi} from './helper'\nexport function entry(){return hi()}\n")
  put('src/helper.ts', "export function hi(){return '" + marker + "'}")
  put('src/remove.ts', 'export class Old {}')
  const e = open(t, root, { persist: true }, file)
  let c = await run(e)
  assert.equal(c.indexed, 3)
  assert.ok((await e.request('catalog', { query: 'entry', filter: 'symbols' })).rows.length)
  assert.ok((await e.request('catalog', { query: 'entry', filter: 'references' })).rows.length)
  assert.ok(c.relationships >= 1)
  await e.close()
  assert.equal(readFileSync(file).includes(marker), false)
  const again = open(t, root, { persist: true }, file)
  c = await run(again)
  assert.equal(c.reused, 3)
  put('src/helper.ts', 'export function bye(){return 0}')
  renameSync(join(root, 'src/remove.ts'), join(root, 'src/new.ts'))
  c = await run(again)
  assert.equal(c.changed, 2)
  assert.equal(c.removed, 1)
  assert.equal(c.reused, 1)
  assert.equal((await again.request('catalog', { query: 'hi', filter: 'symbols' })).rows.length, 0)
  assert.equal((await again.request('catalog', { query: 'bye', filter: 'symbols' })).rows.length, 1)
  assert.equal((await again.request('catalog', { query: 'remove.ts' })).rows.length, 0)
  await again.close()
  deleteIndex(file)
  assert.throws(() => readFileSync(file))
})
test('every scope inventories files, protects private names and avoids symlinks', async (t) => {
  const { put, root } = fixture(t)
  put('a.ts', "import {lib} from 'lib'\nlib()")
  put('tests/check.py', 'def check():pass')
  put('docs/notes.md', '## About')
  put('node_modules/lib/index.ts', 'export function lib(){}')
  put('dist/bundle.js', 'export class Generated {}')
  put('misc.bin', Buffer.from([0, 10, 255]))
  put('misc.xyz', 'any text')
  put('.env', 'FAKE=do-not-index')
  put('.git/config', 'do-not-index-either')
  symlinkSync(join(root, '.env'), join(root, 'alias.ts'))
  symlinkSync(root, join(root, 'cycle'))
  for (const [scope, indexed] of Object.entries({
    application: 1,
    extended: 3,
    dependencies: 4,
    complete: 5,
  })) {
    const local = localIO(root)
    const seen = new Set()
    const e = open(t, root, { scope }, undefined, {
      io: {
        ...local,
        read: async (batch) => {
          for (const q of batch) seen.add(q.path)
          return local.read(batch)
        },
      },
    })
    const c = await run(e)
    assert.equal(c.discovered, 11)
    assert.equal(c.indexed, indexed)
    assert.equal(c.protected, 2)
    assert.equal(c.metadata, 2)
    assert.equal(c.binary, scope === 'complete' ? 1 : 0)
    assert.ok(![...seen].some((s) => s.startsWith('.') || s.startsWith('alias')))
    const file = (await e.request('catalog', { query: '.env' })).rows[0]
    await assert.rejects(e.request('source', { id: file.id }), /permission/)
    assert.equal((await e.request('source', { id: file.id, reveal: true })).text, 'FAKE=do-not-index')
    await assert.rejects(e.request('include', { id: file.id, include: true }), /Protected/)
    if (scope === 'application') {
      const folder = (await e.request('catalog')).rows.find((r) => r.name === 'node_modules')
      await e.request('include', { id: folder.id, include: true })
      await e.job
      assert.equal(e.count.indexed, 2)
      assert.ok(e.count.relationships > 0)
      await e.request('include', { id: folder.id, include: false })
      await e.job
      assert.equal(e.count.indexed, 1)
    }
    await e.close()
  }
})
test('multi-page readers handle UTF-8, very long lines, exact jumps, changes and disabling streaming', async (t) => {
  const { put, root } = fixture(t)
  const body = '👋'.repeat(172000) + '\n' + 'long line\n'.repeat(62000) + 'after'
  put('huge.txt', body)
  const e = open(t, root, { scope: 'complete', memory: 256, workers: 1 })
  const c = await run(e)
  assert.equal(c.streamed, 1)
  const { id, lines } = (await e.request('catalog')).rows[0]
  assert.equal(lines, 62002)
  let text = '',
    at = 0,
    last
  do {
    last = await e.request('source', { id, at })
    assert.ok(Buffer.byteLength(last.text) <= defaultReadSize)
    text += last.text
    at = last.next
  } while (at)
  assert.equal(text, body)
  assert.equal((await e.request('source', { id, line: 62002 })).text, 'after')
  let prev = ''
  let before = Buffer.byteLength(body)
  while (before) {
    const part = await e.request('source', { id, before })
    prev = part.text + prev
    before = part.start
  }
  assert.equal(prev, body)
  const limited = open(t, root, { scope: 'complete', memory: 256, stream: false })
  assert.equal((await run(limited)).oversized, 1)
  await assert.rejects(
    limited.request('source', { id: (await limited.request('catalog')).rows[0].id }),
    /streaming/,
  )
  put('huge.txt', 'replaced')
  await assert.rejects(e.request('source', { id }), /changed/)
})
test('watch refresh, pause, background opt-out and on-demand analysis', async (t) => {
  const { root, put } = fixture(t)
  put('a.ts', 'export function one(){}')
  const e = open(t, root, { watch: true, journeys: false }, undefined, { watchMs: 100 })
  e.start()
  await e.request('pause', { paused: true })
  await wait(150)
  assert.equal(e.active, true)
  assert.equal(e.paused, true)
  await e.request('pause', { paused: false })
  await e.job
  assert.equal(e.phase, 'ready')
  put('b.ts', 'export function two(){}')
  const due = Date.now() + 6000
  while ((e.epoch === 1 || e.active) && Date.now() < due) await wait(20)
  assert.equal(e.count.indexed, 2)
  assert.equal(e.count.reused, 1)
  await e.request('discover')
  await e.job
  assert.ok(e.discover)
})
test('bounds checking, browser bridge and path validation fail closed', async () => {
  for (const p of ['/abs', '../bad', 'a/../b', 'C:\\users', '..', 'a//b', 'x\0y'])
    assert.throws(() => safePath(p))
  assert.throws(() => engineOptions({ memory: 100 }))
  assert.throws(() => engineOptions({ memory: 256, workers: 8 }))
  assert.throws(() => engineOptions({ scope: '__proto__' }))
  const io = remoteIO(async () => [{ size: 2, version: 'v', data: 'YWI=' }])
  assert.equal((await io.read([{ path: 'a', at: 0, max: 1 }]))[0].error, 'unavailable')
  assert.equal((await io.read([{ path: 'a', at: 0, max: blockSize, version: 'z' }]))[0].error, 'changed')
})

test('a source edit during linking cannot leave stale symbols or suppress unrelated journeys', async (t) => {
  const io = localIO('examples/marketplace')
  let once = false
  const e = open(t, 'examples/marketplace', {}, undefined, {
    io: {
      ...io,
      read: async (batch) => {
        const results = await io.read(batch)
        return results.map((row, i) => {
          if (!once && e.phase === 'journeys' && batch[i].path.endsWith('Account.tsx')) {
            once = true
            return { error: 'changed' }
          }
          return row
        })
      },
    },
  })
  const c = await run(e)
  assert.ok(once)
  assert.equal(c.errors, 1)
  assert.equal(c.verified, 2)
  assert.equal(c.browser, 2)
  const issues = await e.request('catalog', { filter: 'issues' })
  assert.deepEqual(
    issues.rows.map((f) => f.name),
    ['Account.tsx'],
  )
  assert.equal(e.store.sql('SELECT count(*) AS n FROM defs WHERE file=?').get(issues.rows[0].id).n, 0)
  assert.equal((await run(e)).browser, 3)
  assert.equal(e.count.errors, 0)
  assert.equal(e.count.reused, 17)
})
test('jumps land at the true beginning of a long line across multiple block boundaries', async (t) => {
  const { root, put } = fixture(t)
  const line = 'START' + 'x'.repeat(850000)
  put('test.txt', 'intro\n' + line + '\nsecond\n')
  const e = open(t, root, { scope: 'complete', memory: 256 })
  await run(e)
  const id = (await e.request('catalog')).rows[0].id
  assert.equal((await e.request('source', { id, line: 2 })).start, 6)
  assert.ok((await e.request('source', { id, line: 2 })).text.startsWith('START'))
  assert.equal((await e.request('source', { id, line: 3 })).text, 'second\n')
})
test('separate analysis groups reuse unaffected results with a small budget', async (t) => {
  const { root, put } = fixture(t)
  for (let i = 0; i < 825; i++)
    put('pkg/m' + String(i).padStart(4, '0') + '.ts', 'export function sample' + i + '(){return 1}')
  const e = open(t, root, { memory: 256, workers: 1 })
  const initial = await run(e)
  assert.ok(initial.windows > 1)
  put('pkg/m0002.ts', 'export function renamed(){return 8}')
  const edited = await run(e)
  assert.equal(edited.reused, 824)
  assert.equal(edited.windows, 1)
  assert.equal(edited.reusedWindows, initial.windows - 1)
  const view = await e.request('view', { folder: (await e.request('catalog')).rows[0].id })
  assert.ok(view.more)
  assert.equal(view.rows.length, 120)
})
