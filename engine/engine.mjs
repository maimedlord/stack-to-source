import { setImmediate as nextTick, setTimeout as delay } from 'node:timers/promises'
import { engineOptions } from '../src/engine/options.ts'
import { Store } from './store.mjs'
import { machineProbe, ResourceMonitor } from './resources.mjs'
import { assess, concerns } from '../src/engine/planning.ts'
import { inventory, prepareSizes, indexFiles } from './inventory.mjs'
import { graph } from './graph.mjs'
import { sourcePage } from './source.mjs'
import { catalog, view, journeyList, architecture, connections } from './view.mjs'

function counts() {
  return {
    discovered: 0,
    folders: 0,
    eligible: 0,
    protected: 0,
    excluded: 0,
    metadata: 0,
    processed: 0,
    changed: 0,
    removed: 0,
    reused: 0,
    bytes: 0,
    indexed: 0,
    limited: 0,
    readable: 0,
    streamed: 0,
    binary: 0,
    oversized: 0,
    errors: 0,
    services: 0,
    symbols: 0,
    references: 0,
    relationships: 0,
    journeys: 0,
    browser: 0,
    verified: 0,
    partitioned: false,
    windows: 0,
    reusedWindows: 0,
    limitedWindows: 0,
    failedWindows: 0,
  }
}
// All writes belong to one coordinator. No transaction is held across an
// await. The host stays responsive to browser reads, cancellation and pause.
export class Engine {
  constructor({
    io,
    title,
    options,
    file,
    watchMs = 30000,
    approval = 'manual',
    custom = false,
    probe,
    sampleMs,
    ai,
  }) {
    this.ai = ai
    this.options = engineOptions(options)
    this.io = io
    this.title = title
    this.watchMs = watchMs
    if (this.options.persist && !file) throw Error('A saved index location is required.')
    this.store = new Store(this.options.persist ? file : '', this.options.memory)
    this.monitor = new ResourceMonitor(
      probe ?? machineProbe(this.options.persist ? file : undefined),
      sampleMs,
    )
    this.approval = approval
    this.custom = custom
    this.reviewPending = approval !== 'manual'
    this.startTime = Date.now()
    this.epoch = Number(this.store.get('epoch') || 0)
    this.discover = this.options.journeys
    this.overrides = this.store
      .sql('SELECT path FROM overrides')
      .all()
      .map((r) => r.path)
    this.workers = new Set()
    this.paused = false
    this.phase = 'idle'
    this.count = counts()
    this.closed = false
    this.lastYield = 0
  }
  get active() {
    return !['ready', 'error', 'idle'].includes(this.phase)
  }
  // Only count time spent working. An approval dialog can stay open for
  // minutes and must not distort elapsed time or the discovery rate.
  updateClock() {
    const waiting = this.paused || this.monitor.blocked || this.phase === 'assessment'
    if (waiting) this.heldAt ??= Date.now()
    else if (this.heldAt !== undefined) {
      this.startTime += Date.now() - this.heldAt
      this.heldAt = undefined
    }
  }
  sample(force = false) {
    const monitor = this.monitor
    if (!monitor.poll(force)) return
    this.updateClock()
    if (monitor.reduced) {
      // Return idle parser heaps to the OS. Active batches finish normally.
      for (const p of this.workers) p.release()
      this.store.db.exec('PRAGMA shrink_memory')
    }
  }
  async yieldJob() {
    if (this.closed) throw Error('Session closed.')
    if (performance.now() - this.lastYield > 22) {
      await nextTick()
      this.lastYield = performance.now()
    }
    this.sample()
    if (this.monitor.blocked) for (const worker of this.workers) worker.release()
    while ((this.paused || this.monitor.blocked) && !this.closed) {
      await delay(100)
      this.sample()
    }
    if (this.closed) throw Error('Session closed.')
  }
  status() {
    return {
      title: this.title,
      phase: this.phase,
      reviewPending: this.reviewPending,
      survey: this.survey,
      assessment: this.assessment,
      monitor: this.monitor.snapshot(this.options.workers),
      step: this.step,
      running: [...this.workers].filter((p) => p.busy).length,
      paused: this.paused,
      active: this.active,
      epoch: this.epoch,
      count: { ...this.count },
      options: this.options,
      discovering: this.discover,
      overrides: this.overrides,
      memory: Math.round(process.memoryUsage.rss() / 1048576),
      error: this.error,
      elapsed: Math.max(0, (this.heldAt ?? this.end ?? Date.now()) - this.startTime),
      indexBytes: this.indexBytes,
    }
  }
  // The inventory is already in SQLite. This checkpoint holds neither a
  // transaction nor an analyzer while the user considers the plan.
  async review() {
    if (this.closed) throw Error('Session closed.')
    this.sample(true)
    const bytes = this.store.size()
    const prior = Number(this.store.get('indexBytes')) || null
    this.assessment = assess(
      this.survey,
      this.count.eligible,
      this.monitor.capacity,
      bytes / 1048576,
      prior ? prior / 1048576 : null,
      this.count.reused,
      this.ai,
    )
    if (!this.reviewPending) return
    const plan = this.assessment
    const proposed = this.custom ? this.options : plan.presets[plan.recommended]
    if (
      this.approval === 'auto' &&
      !this.monitor.reduced &&
      !concerns(this.monitor.capacity, plan, proposed).length
    ) {
      this.applyBudget(proposed)
      return
    }
    this.phase = 'assessment'
    this.updateClock()
    await new Promise((resolve) => {
      this.continue = resolve
    })
    this.continue = undefined
    if (this.closed) throw Error('Session closed.')
  }
  applyBudget({ memory, workers }) {
    const next = engineOptions({ ...this.options, memory, workers })
    this.store.setBudget(next.memory)
    this.options = next
    this.reviewPending = false
  }
  start() {
    if (this.active || this.closed) throw Error('Wait for the current index to finish.')
    clearTimeout(this.timer)
    this.phase = 'inventory'
    this.paused = false
    this.count = counts()
    this.assessment = undefined
    this.indexBytes = undefined
    this.step = undefined
    this.survey = {
      files: 0,
      source: 0,
      dependencies: 0,
      generated: 0,
      bytes: 0,
      unknown: 0,
      scopedBytes: 0,
      largest: 0,
      largestSource: 0,
      parseBytes: 0,
      path: '',
      branches: [],
    }
    this.startTime = Date.now()
    this.heldAt = undefined
    this.updateClock()
    this.end = undefined
    this.error = undefined
    this.failure = undefined
    this.epoch++
    this.job = this.scan()
      .catch((e) => {
        this.phase = 'error'
        this.error = e.message.startsWith('Unable to read this repository')
          ? e.message
          : 'Indexing stopped. Check folder access and free disk space, then refresh.'
        this.failure = e
      })
      .finally(() => {
        this.end = Date.now()
        if (!this.closed && this.options.watch && this.phase === 'ready')
          this.timer = setTimeout(() => {
            if (!this.closed && !this.active) this.start()
          }, this.watchMs)
      })
    return this.status()
  }
  async scan() {
    const { store, count } = this
    await this.yieldJob()
    const clean = store.get('clean') === 'yes'
    store.put('clean', 'no')
    store.put('epoch', this.epoch)
    await inventory(this)
    await this.review()
    this.phase = 'indexing'
    await this.yieldJob()
    await prepareSizes(this)
    await indexFiles(this)
    this.dirty = !clean || !!(count.changed || count.removed || count.errors)
    await graph(this)
    this.indexBytes = store.size()
    store.put('indexBytes', this.indexBytes)
    store.put('clean', 'yes')
    this.phase = 'ready'
  }
  async request(action, args = {}) {
    if (this.closed) throw Error('Session closed.')
    if (
      this.reviewPending &&
      !(action === 'refresh' && this.phase === 'error') &&
      !['status', 'pause', 'approve'].includes(action)
    )
      throw Error('Review the repository assessment before opening files.')
    switch (action) {
      case 'status':
        if (this.active) this.sample()
        return this.status()
      case 'approve': {
        if (this.phase !== 'assessment' || !this.continue || args.epoch !== this.epoch)
          throw Error('This assessment is no longer waiting for approval.')
        this.sample(true)
        const next = engineOptions({ ...this.options, memory: args.memory, workers: args.workers })
        const warnings = concerns(this.monitor.capacity, this.assessment, next)
        if (warnings.length && args.acceptWarnings !== true)
          throw Error('Available resources changed. Check the updated estimate before continuing.')
        this.applyBudget(next)
        this.phase = 'indexing'
        this.updateClock()
        this.continue()
        return this.status()
      }
      case 'pause':
        this.paused = this.active && this.phase !== 'assessment' && args.paused === true
        this.updateClock()
        return this.status()
      case 'refresh':
        return this.start()
      case 'discover':
        if (this.active) throw Error('Wait for indexing to finish.')
        this.discover = true
        return this.start()
      case 'include': {
        if (this.active) throw Error('Wait for indexing to finish.')
        const row = this.store
          .sql("SELECT path,tag FROM entries WHERE id=? AND kind IN ('dir','file')")
          .get(args.id)
        if (!row || row.tag === 'protected')
          throw Error('Protected files can only be viewed individually.')
        if (args.include) {
          if (this.overrides.length >= 256)
            throw Error('Choose a broader scope or remove another inclusion.')
          this.store.sql('INSERT OR IGNORE INTO overrides VALUES(?)').run(row.path)
        } else this.store.sql('DELETE FROM overrides WHERE path=?').run(row.path)
        this.overrides = this.store
          .sql('SELECT path FROM overrides')
          .all()
          .map((r) => r.path)
        return this.start()
      }
      case 'catalog':
        return catalog(this, args)
      case 'architecture':
        return architecture(this, args)
      case 'journeys':
        return journeyList(this, args)
      case 'connections':
        return connections(this, args)
      case 'view':
        return view(this, args)
      case 'source':
        return sourcePage(this, args)
      default:
        throw Error('Unknown engine action.')
    }
  }
  async close() {
    if (this.closed) return
    this.closed = true
    this.continue?.()
    clearTimeout(this.timer)
    await Promise.allSettled([...this.workers].map((w) => w.close()))
    await this.job
    this.store.close()
  }
}
