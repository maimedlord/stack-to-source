import { mkdtemp, unlink } from 'node:fs/promises'
import { createReadStream, readdirSync, lstatSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { limits, transfer, unpack } from './archive.mjs'
import { Library, identifier, indexKey, publicRecord } from './library.mjs'
import { PublicGitHub } from './remote.mjs'

export function message(e) {
  if (e?.name === 'AbortError') return 'Download cancelled.'
  if (e?.code === 'ENOSPC') return 'There is not enough disk space to complete this operation.'
  if (e?.code === 'ENOENT') return 'The saved ZIP or its folder is unavailable.'
  if (e?.code || e instanceof TypeError || e instanceof SyntaxError)
    return 'Unable to complete this request. Check the connection, folder permissions and disk space.'
  return e?.message || 'Unable to open this snapshot.'
}
function required(estimate, space, location) {
  const { compressed, expanded, count, rough } = estimate
  if (!rough && count > limits.entries) return 'This repository exceeds the 500,000 entry limit.'
  if (!rough && expanded > limits.expanded) return 'The estimated extraction exceeds 8 GiB.'
  if (!rough && compressed && expanded) {
    const zip = location === 'library' ? compressed : 0
    if (
      space.temporary !== null &&
      space.temporary < expanded + compressed + limits.reserve + (space.shared ? zip : 0)
    )
      return 'Not enough space for the temporary analysis files.'
    if (zip && space.available !== null && space.available < zip + limits.reserve)
      return 'Not enough space in the download library. Choose another location.'
  }
}
const expired = () => Error('The download session expired. Open the repository again.')
function cleanup(dir) {
  if (!dir) return
  let meta
  try {
    meta = lstatSync(dir)
  } catch (e) {
    if (e.code === 'ENOENT') return
    throw e
  }
  if (
    !meta.isDirectory() ||
    realpathSync(dir) !== dir ||
    (process.getuid && meta.uid !== process.getuid())
  )
    return
  for (const name of ['archive.zip', 'contents.sqlite']) {
    try {
      unlinkSync(join(dir, name))
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
  }
  try {
    rmdirSync(dir)
  } catch (e) {
    if (e.code !== 'ENOENT' && e.code !== 'ENOTEMPTY') throw e
  }
}

class Job {
  constructor(library, remote, settings) {
    this.library = library
    this.remote = remote
    this.settings = settings
    this.controller = new AbortController()
    this.signal = this.controller.signal
    this.last = Date.now()
    this.state = {
      ticket: identifier(),
      phase: 'downloading',
      total: null,
      received: 0,
      entries: 0,
      processed: 0,
      bytes: 0,
    }
    this.id = settings.row?.id ?? identifier()
    this.unlock = library.lock(this.id)
  }
  async dispose() {
    if (this.disposed) return this.disposed
    this.disposed = Promise.resolve()
      .then(() => cleanup(this.dir))
      .finally(this.unlock)
    return this.disposed
  }
  async stop() {
    if (this.attached) throw Error('End the active session before removing this download.')
    this.controller.abort()
    try {
      await this.task
    } finally {
      await this.dispose()
    }
  }
  async run(upload) {
    const { row, plan, location, folder, verifyOnly } = this.settings
    const { signal, state } = this
    try {
      if (verifyOnly) {
        state.phase = 'checking'
        await transfer(upload, undefined, signal, state, row)
        state.phase = 'verified'
        return
      }
      this.dir = await mkdtemp(join(this.library.dir, 'work-' + process.pid + '-'))
      this.zip = join(this.dir, 'archive.zip')
      this.contents = join(this.dir, 'contents.sqlite')
      let meta
      if (row) {
        state.phase = 'checking'
        state.total = row.bytes
        if (upload) await transfer(upload, this.zip, signal, state, row)
        else await this.library.verify(row, this.zip, signal, state)
      } else {
        const response = await this.remote.archive(plan.pinned, signal)
        const length = Number(response.headers.get('content-length'))
        if (length > limits.download) {
          await response.body.cancel()
          throw Error('The ZIP exceeds the 2 GiB download limit.')
        }
        state.total = length || null
        meta = await transfer(response.body, this.zip, signal, state)
        if (length && meta.bytes !== length) throw Error('The download stopped early. Please try again.')
      }
      signal.throwIfAborted()
      state.phase = 'extracting'
      const result = await unpack(this.zip, this.contents, row?.sha ?? plan.pinned.sha, signal, state)
      signal.throwIfAborted()
      this.row =
        row ?? this.library.describe(plan.pinned, this.id, location, folder, { ...meta, ...result })
      state.saved = publicRecord(this.row)
      if (!row && location === 'folder') {
        state.phase = 'folder'
        return
      }
      if (!row && location === 'library') {
        state.phase = 'saving'
        await this.library.keep(this.row, this.zip, signal)
      }
      await this.ready()
    } catch (e) {
      state.phase = 'error'
      state.error = message(e)
      await this.dispose().catch(() => {})
    }
  }
  async ready() {
    await unlink(this.zip)
    this.state.phase = 'ready'
  }
  attach(persist) {
    if (this.attached || this.state.phase !== 'ready' || this.signal.aborted) throw expired()
    if (this.row.location === 'temporary' && persist)
      throw Error('Save the download before keeping its index.')
    this.attached = true
    return {
      file: this.contents,
      identity: indexKey(this.id),
      title: this.row.repo,
      release: async (restart) => {
        this.attached = false
        this.last = Date.now()
        if (!restart) await this.stop()
      },
    }
  }
}

export class Downloads {
  constructor(base, remote = new PublicGitHub()) {
    this.remote = remote
    this.library = new Library(base)
    this.plans = new Map()
    this.jobs = new Map()
    // Also reclaim interrupted temporary workspaces after a server exit.
    for (const name of readdirSync(this.library.dir)) {
      const m = /^work-(\d{1,10})-[A-Za-z0-9]{6}$/.exec(name)
      if (!m) continue
      try {
        process.kill(Number(m[1]), 0)
      } catch (e) {
        if (e.code === 'ESRCH') {
          try {
            cleanup(join(this.library.dir, name))
          } catch {
            /* Leave inaccessible files in place. */
          }
        }
      }
    }
    this.timer = setInterval(() => this.sweep(), 30000).unref()
  }
  shutdown() {
    clearInterval(this.timer)
    for (const job of this.jobs.values()) {
      job.controller.abort()
      try {
        cleanup(job.dir)
      } catch {
        /* A later startup can retry once handles are closed. */
      }
      job.unlock()
    }
  }
  sweep() {
    const now = Date.now()
    for (const [id, job] of this.jobs) {
      if (job.attached || job.sending) continue
      if (now - job.last > 180000) {
        this.jobs.delete(id)
        void job.stop().catch(() => {})
      }
    }
    for (const [token, plan] of this.plans) if (now - plan.last > 1800000) this.plans.delete(token)
  }
  lookup(ticket) {
    const job = this.jobs.get(ticket)
    if (!job || job.signal.aborted) throw expired()
    job.last = Date.now()
    return job
  }
  attach(ticket, persist) {
    const job = this.lookup(ticket)
    const lease = job.attach(persist)
    return {
      ...lease,
      release: async (restart) => {
        if (!restart) this.jobs.delete(ticket)
        await lease.release(restart)
      },
    }
  }
  start(settings) {
    const active = [...this.jobs.values()].filter((j) => !j.attached && !j.disposed)
    if (active.length >= 3) throw Error('Finish another download first.')
    const job = new Job(this.library, this.remote, settings)
    this.jobs.set(job.state.ticket, job)
    if (settings.row) job.state.phase = 'checking'
    if (settings.row?.location === 'folder') {
      job.state.phase = 'upload'
      job.state.total = settings.row.bytes
    } else job.task = job.run()
    return { ...job.state }
  }
  async upload(ticket, req) {
    const job = this.lookup(ticket)
    if (job.state.phase !== 'upload' || job.task) throw expired()
    if (Number(req.headers['content-length']) !== job.settings.row.bytes)
      throw Error('The local ZIP size changed. It has been left untouched.')
    job.state.phase = 'checking'
    job.task = job.run(req)
    await job.task
    return { ...job.state }
  }
  async sendFile(ticket, res) {
    const job = this.lookup(ticket)
    if (job.state.phase !== 'folder' || job.sending) throw expired()
    job.sending = true
    try {
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': job.row.bytes,
        'Content-Disposition': 'attachment; filename="' + job.row.file + '"',
        'Cache-Control': 'no-store',
        'Cross-Origin-Resource-Policy': 'same-origin',
        'X-Content-Type-Options': 'nosniff',
      })
      await pipeline(createReadStream(job.zip), res, { signal: job.signal })
      job.last = Date.now()
      job.sent = true
    } finally {
      job.sending = false
    }
  }
  async preview(args, signal) {
    const data = await this.remote.resolve(args.address, args.ref, signal)
    const estimate = await this.remote.estimate(data, signal)
    const token = identifier()
    if (this.plans.size >= 40) this.plans.delete(this.plans.keys().next().value)
    const space = this.library.space()
    this.plans.set(token, { ...data, estimate, last: Date.now() })
    return {
      ...data.pinned,
      project: data.project,
      token,
      ...estimate,
      space,
      blocked: required(estimate, space, 'temporary'),
      libraryBlocked: required(estimate, space, 'library'),
    }
  }
  async call(action, args = {}, signal = new AbortController().signal) {
    switch (action) {
      case 'search':
        return this.remote.search(args, signal)
      case 'refs':
        return this.remote.choices(args, signal)
      case 'inspect':
        return this.preview(args, signal)
      case 'library':
        return { rows: this.library.list(), space: this.library.space() }
      case 'updates': {
        const row = this.library.read(args.id)
        return this.remote.latest(row, signal)
      }
      case 'download': {
        const { location, folder, token } = args
        if (
          !['library', 'folder', 'temporary'].includes(location) ||
          (location === 'folder' &&
            (typeof folder !== 'string' || !folder || folder.length > 255 || /[\\/\0]/.test(folder)))
        )
          throw Error('Choose a valid save location.')
        const plan = this.plans.get(token)
        if (!plan || Date.now() - plan.last > 1800000)
          throw Error('Refresh the repository preview before downloading.')
        const reason = required(plan.estimate, this.library.space(), location)
        if (reason) throw Error(reason)
        return this.start({ plan, location, folder })
      }
      case 'reopen': {
        const row = this.library.read(args.id)
        return this.start({ row })
      }
      case 'saved': {
        const job = this.lookup(args.ticket)
        if (job.state.phase !== 'folder' || !job.sent || job.sending) throw expired()
        job.state.phase = 'saving'
        job.task = (async () => {
          await this.library.keep(job.row, job.zip, job.signal)
          await job.ready()
        })()
        await job.task
        return job.state
      }
      case 'status':
        return { ...this.lookup(args.ticket).state }
      case 'cancel': {
        const job = this.lookup(args.ticket)
        await job.stop()
        this.jobs.delete(args.ticket)
        return { ok: true }
      }
      case 'remove': {
        if (!args.id || args.confirm !== args.id) throw Error('Confirm the download to remove.')
        const row = this.library.read(args.id)
        if (row.location === 'folder' && args.forget !== true)
          return this.start({ row, verifyOnly: true })
        const unlock = this.library.lock(row.id)
        try {
          await this.library.remove(row, args.forget === true, signal)
        } finally {
          unlock()
        }
        return { ok: true }
      }
      case 'removed': {
        const job = this.lookup(args.ticket)
        if (!job.settings.verifyOnly || job.state.phase !== 'verified' || args.confirm !== job.id)
          throw expired()
        try {
          await this.library.remove(job.settings.row, true, signal)
        } finally {
          await job.stop()
          this.jobs.delete(args.ticket)
        }
        return { ok: true }
      }
      default:
        throw Error('Unknown download action.')
    }
  }
}
