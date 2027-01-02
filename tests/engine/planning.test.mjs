import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../../engine/engine.mjs'
import { machineProbe, ResourceMonitor } from '../../engine/resources.mjs'
import { assess, concerns } from '../../src/engine/planning.ts'
import { engineOptions } from '../../src/engine/options.ts'

const MiB = 1048576
const host = { environment: 'WSL', available: 8192, total: 16384, threads: 8, disk: 65536 }
function session(t, { io, ...args } = {}) {
  const e = new Engine({
    title: 'Fixture',
    io: io ?? fixture(),
    approval: 'ask',
    probe: () => host,
    ...args,
  })
  t.after(() => e.close())
  return e
}
function fixture() {
  const large = Buffer.from('export function check(){ return true }\n' + ' '.repeat(600000))
  const listed = [],
    reads = []
  return {
    listed,
    reads,
    async *list(path) {
      listed.push(path)
      if (!path)
        yield [
          ['src', 'dir', 0, ''],
          ['node_modules', 'dir', 0, ''],
          ['.env', 'file', -1, ''],
          ['dist', 'dir', 0, ''],
        ]
      else if (path === 'src') yield [['a.ts', 'file', large.length, 'v1']]
      else yield [['outside.ts', 'file', -1, '']]
    },
    async read(requests) {
      return requests.map(({ path, version, at, max }) => {
        reads.push(path)
        assert.equal(path, 'src/a.ts')
        return { version, size: large.length, data: large.subarray(at, at + max) }
      })
    },
  }
}
async function until(ready) {
  const end = Date.now() + 5000
  while (!ready() && Date.now() < end) await wait(10)
  assert.ok(ready(), 'phase did not arrive in time')
}
async function approval(e, budget = { memory: 512, workers: 1 }) {
  await until(() => e.phase === 'assessment')
  await e.request('approve', { epoch: e.epoch, ...budget })
  await e.job
  assert.ifError(e.failure)
  assert.equal(e.phase, 'ready')
}

test('inventory stops before reading any bodies, applies a valid plan to the same inventory and refreshes without another prompt', async (t) => {
  const io = fixture()
  const e = session(t, { io })
  e.start()
  await until(() => e.phase === 'assessment')
  const status = await e.request('status')
  assert.equal(status.count.discovered, 4)
  assert.equal(status.count.eligible, 1)
  assert.equal(status.survey.files, 4)
  assert.equal(status.survey.unknown, 3)
  assert.equal(status.survey.source, 1)
  assert.equal(status.survey.dependencies, 1)
  assert.equal(status.survey.generated, 1)
  assert.equal(status.survey.scopedBytes, status.survey.largestSource)
  assert.equal(status.survey.bytes, status.survey.largest)
  assert.deepEqual(status.survey.branches, ['src', 'node_modules', 'dist'])
  assert.equal(status.monitor.capacity.environment, 'WSL')
  assert.equal(status.assessment.recommended, 'balanced')
  assert.ok(status.assessment.extraDisk > 0)
  assert.equal(e.workers.size, 0)
  for (const action of ['view', 'source', 'refresh', 'include', 'discover'])
    await assert.rejects(e.request(action, { id: 1 }), /assessment/)
  await assert.rejects(e.request('approve', { epoch: 0 }), /no longer/)
  await assert.rejects(e.request('approve', { epoch: 1, memory: 256, workers: 3 }), /128 MiB/)
  assert.deepEqual(io.reads, [])
  await approval(e, { memory: 512, workers: 1, persist: true, scope: 'complete' })
  await assert.rejects(e.request('approve', { epoch: 1 }), /no longer/)
  assert.equal(e.options.persist, false)
  assert.equal(e.options.scope, 'application')
  assert.equal(e.options.memory, 512)
  assert.equal(e.store.sql('PRAGMA cache_size').get().cache_size, -512 * 96)
  e.store.setBudget(8192)
  assert.equal(e.store.sql('PRAGMA cache_size').get().cache_size, -48 * 1024)
  e.store.setBudget(512)
  assert.equal(e.count.streamed, 1)
  assert.deepEqual(io.listed.sort(), ['', 'dist', 'node_modules', 'src'])
  assert.ok(io.reads.length > 0)
  await e.request('refresh')
  await e.job
  assert.equal(e.phase, 'ready')
  assert.equal(e.count.reused, 1)
  assert.equal(e.count.bytes, 0)
})

test('closing during assessment releases the checkpoint and never requests source', async (t) => {
  const io = fixture(),
    e = session(t, { io })
  e.start()
  await until(() => e.phase === 'assessment')
  await e.close()
  assert.deepEqual(io.reads, [])
  assert.equal(e.workers.size, 0)
  await assert.rejects(e.request('status'), /closed/)
})

test('saved indexes reclassify parsed, streamed and skipped files without stale symbols or a second folder walk', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'engine-approved-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'analysis.sqlite')
  for (const [i, [memory, stream, expected]] of [
    [1024, true, 'indexed'],
    [512, true, 'streamed'],
    [512, true, 'streamed'],
    [512, false, 'oversized'],
    [1024, false, 'indexed'],
    [512, false, 'oversized'],
    [512, true, 'streamed'],
  ].entries()) {
    const io = fixture()
    const e = session(t, { io, file, options: { persist: true, stream } })
    e.start()
    await approval(e, { memory, workers: 1 })
    assert.equal(e.count[expected], 1)
    assert.equal(e.count.processed + e.count.oversized, e.count.eligible)
    assert.equal(e.count.reused, i === 2 ? 1 : 0)
    assert.equal(e.count.symbols, expected === 'indexed' ? 1 : 0)
    assert.equal(io.listed.length, 4)
    assert.equal(io.reads.length === 0, expected === 'oversized' || i === 2)
    assert.equal(e.assessment.previousSize !== null, i > 0)
    await e.close()
  }
})

test('presets scale with work and usable capacity and report scratch space, cache reuse and uncertainty', () => {
  const survey = { scopedBytes: 1024 * MiB, parseBytes: 512 * MiB, largestSource: 2900000 }
  const first = assess(survey, 90000, host, 50, null)
  assert.equal(first.presets.balanced.memory, 3072)
  assert.equal(first.presets.balanced.workers, 4)
  assert.deepEqual(concerns(host, first, first.presets.balanced), [])
  assert.ok(first.extraDisk > 50)
  const saved = assess(survey, 90000, host, first.indexSize, first.indexSize, 90000)
  assert.equal(saved.indexSize, first.indexSize)
  assert.ok(saved.extraDisk < first.extraDisk)
  assert.equal(assess(survey, 5, { ...host, available: 640 }, 0, null).recommended, 'lightweight')
  for (const available of [null, 0, 200, 600, 780, 1024, 1600, 5000, 64000]) {
    for (const threads of [1, 2, 19]) {
      const env = { ...host, available, threads }
      const { lightweight, balanced, performance } = assess(survey, 100000, env, 0, null).presets
      for (const budget of [lightweight, balanced, performance]) {
        engineOptions(budget)
        assert.ok(budget.workers <= threads)
        if (available >= 512) assert.ok(budget.memory <= available)
      }
      assert.ok(lightweight.memory <= balanced.memory && balanced.memory <= performance.memory)
    }
  }
  assert.equal(
    concerns({ ...host, available: null, disk: null }, first, first.presets.balanced).length,
    2,
  )
  const real = machineProbe()()
  assert.ok(real.threads > 0 && real.environment)
  assert.ok(real.available === null || real.available <= real.total)
  assert.ok(real.disk === null || real.disk >= 0)
})

test('automatic approval uses fresh recommendations or explicit limits and waits for review when estimates are unsafe', async (t) => {
  const automatic = session(t, { approval: 'auto' })
  automatic.start()
  await automatic.job
  assert.equal(automatic.phase, 'ready')
  assert.equal(automatic.options.workers, automatic.assessment.presets.balanced.workers)
  const custom = session(t, { approval: 'auto', custom: true, options: { workers: 1, memory: 512 } })
  custom.start()
  await custom.job
  assert.equal(custom.count.streamed, 1)
  let available = host.available
  const e = session(t, { approval: 'auto', probe: () => ({ ...host, available, disk: null }) })
  e.start()
  await until(() => e.phase === 'assessment')
  assert.equal(e.io.reads.length, 0)
  available = 600
  await assert.rejects(
    e.request('approve', { epoch: e.epoch, memory: 1024, workers: 2 }),
    /Available resources/,
  )
  assert.equal(e.io.reads.length, 0)
  await approval(e, { memory: 512, workers: 1, acceptWarnings: true })
  assert.equal(e.count.streamed, 1)
})

test('pressure backs off immediately and requires stable recovery, even with missing metrics', () => {
  let capacity = host
  const monitor = new ResourceMonitor(() => capacity, 0)
  assert.equal(monitor.limit(6), 6)
  capacity = { ...host, available: 600 }
  monitor.poll()
  assert.equal(monitor.limit(6), 3)
  assert.equal(monitor.batch, 6)
  capacity = { ...host, disk: 12 }
  monitor.poll()
  assert.equal(monitor.blocked, true)
  assert.equal(monitor.limit(6), 0)
  capacity = host
  monitor.poll()
  // A single healthy reading followed by missing measurements is not recovery.
  capacity = { ...host, disk: null }
  monitor.poll()
  monitor.poll()
  assert.equal(monitor.blocked, true)
  capacity = host
  monitor.poll()
  assert.equal(monitor.blocked, true)
  monitor.poll()
  assert.equal(monitor.blocked, false)
  assert.equal(monitor.batch, 24)
  assert.match(monitor.events.at(-1).message, /restored/i)
  assert.equal(monitor.events.length, 3)
  capacity = { ...host, available: 64 }
  monitor.poll()
  capacity = { ...host, available: null, disk: 145 }
  monitor.poll()
  monitor.poll()
  assert.equal(monitor.blocked, true)
  assert.match(monitor.reason, /RAM/)
  capacity = { ...host, disk: 145 }
  monitor.poll()
  monitor.poll()
  assert.equal(monitor.pressure, 'reduced')
  assert.match(monitor.reason, /disk/)
})

test('real scheduling shrinks batches, pauses for disk pressure, preserves manual pause, and recovers', async (t) => {
  let cap = { ...host, available: 700 }
  const batches = []
  const io = {
    async *list() {
      yield Array.from({ length: 200 }, (_, i) => ['item' + i + '.xyz', 'file', 4, 'v'])
    },
    async read(requests) {
      batches.push(requests.length)
      if (batches.length === 2) cap = { ...host, disk: 16 }
      await wait(6)
      return requests.map(() => ({ data: Buffer.from('data'), size: 4, version: 'v' }))
    },
  }
  const e = session(t, {
    io,
    options: { scope: 'complete', workers: 4 },
    approval: 'manual',
    probe: () => cap,
    sampleMs: 1,
  })
  e.start()
  await until(() => e.monitor.blocked)
  assert.equal(e.monitor.pressure, 'critical')
  assert.deepEqual(batches, [6, 6])
  assert.ok(e.status().monitor.reason.includes('disk'))
  await e.request('pause', { paused: true })
  cap = host
  await until(() => e.monitor.pressure === 'normal')
  await wait(100)
  assert.equal(e.paused, true)
  assert.equal(batches.length, 2)
  await e.request('pause', { paused: false })
  await e.job
  assert.equal(e.phase, 'ready')
  assert.equal(e.count.readable, 200)
  assert.ok(batches.includes(24))
  assert.equal(e.options.workers, 4)
  assert.equal(e.workers.size, 0)
})

test('cancellation ends an automatic pause without entering the tree', async (t) => {
  const e = session(t, { probe: () => ({ ...host, available: 25 }), sampleMs: 1 })
  e.start()
  await wait(50)
  assert.equal(e.monitor.blocked, true)
  await e.close()
  assert.equal(e.io.listed.length, 0)
})
