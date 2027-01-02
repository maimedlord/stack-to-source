import { setImmediate as nextTick, setTimeout as delay } from 'node:timers/promises'
import { engineOptions } from '../src/engine/options.ts'
import { Store } from './store.mjs'
import { inventory, indexFiles } from './inventory.mjs'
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
  constructor({ io, title, options, file, watchMs = 30000 }) {
    this.options = engineOptions(options)
    this.io = io
    this.title = title
    this.watchMs = watchMs
    if (this.options.persist && !file) throw Error('A saved index location is required.')
    this.store = new Store(this.options.persist ? file : '', this.options.memory)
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
  async yieldJob() {
    if (this.closed) throw Error('Session closed.')
    if (performance.now() - this.lastYield > 22) {
      await nextTick()
      this.lastYield = performance.now()
    }
    while (this.paused && !this.closed) await delay(80)
    if (this.closed) throw Error('Session closed.')
  }
  status() {
    return {
      title: this.title,
      phase: this.phase,
      paused: this.paused,
      active: this.active,
      epoch: this.epoch,
      count: { ...this.count },
      options: this.options,
      discovering: this.discover,
      overrides: this.overrides,
      memory: Math.round(process.memoryUsage.rss() / 1048576),
      error: this.error,
      elapsed: Math.max(0, (this.end ?? Date.now()) - this.startTime),
    }
  }
  start() {
    if (this.active || this.closed) throw Error('Wait for the current index to finish.')
    clearTimeout(this.timer)
    this.phase = 'inventory'
    this.paused = false
    this.count = counts()
    this.startTime = Date.now()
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
    const clean = store.get('clean') === 'yes'
    store.put('clean', 'no')
    store.put('epoch', this.epoch)
    await inventory(this)
    this.phase = 'indexing'
    await indexFiles(this)
    this.dirty = !clean || !!(count.changed || count.removed || count.errors)
    await graph(this)
    store.put('clean', 'yes')
    this.phase = 'ready'
  }
  async request(action, args = {}) {
    if (this.closed) throw Error('Session closed.')
    switch (action) {
      case 'status':
        return this.status()
      case 'pause':
        this.paused = this.active && args.paused === true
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
    clearTimeout(this.timer)
    await Promise.allSettled([...this.workers].map((w) => w.close()))
    await this.job
    this.store.close()
  }
}
