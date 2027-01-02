import { Worker } from 'node:worker_threads'
import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import { engineOptions } from '../src/engine/options.ts'
import { checkedReserve } from '../src/engine/planning.ts'

const sessions = new Map()
const expired = 'The local session ended. Open the folder again.'
const id = () => randomBytes(32).toString('hex')
const error = (message) => ({ error: message })

class Session {
  constructor(root, title, identity, options, approval, custom, archive, ai) {
    this.key = id()
    this.remote = !root && !archive
    this.archive = archive
    this.saved = options.persist ? (root ? 'cli' : 'folder:' + identity) : null
    if (this.saved && [...sessions.values()].some((s) => s.saved === this.saved))
      throw Error('This saved index is open in another tab. Close that session first.')
    this.last = Date.now()
    this.seq = 0
    this.pending = new Map()
    this.waiters = []
    this.reads = []
    this.outstanding = new Set()
    this.worker = new Worker(new URL('./coordinator.mjs', import.meta.url), {
      execArgv: [],
      workerData: { root, title, options, identity, approval, custom, ai, archive: archive?.file },
      resourceLimits: { maxOldGenerationSizeMb: Math.max(96, Math.floor(options.memory * 0.29)) },
    })
    this.worker.on('error', () =>
      this.stop('The local engine stopped. Check memory, folder permissions and index access.'),
    )
    this.worker.on('exit', () => this.stop(expired))
    this.worker.on('message', (msg) => {
      if (msg.io) {
        this.outstanding.add(msg.io)
        const send = this.waiters.shift()
        if (send) send(msg)
        else this.reads.push(msg)
      } else {
        this.pending.get(msg.seq)?.(msg)
        this.pending.delete(msg.seq)
      }
    })
    sessions.set(this.key, this)
  }
  async call(action, args) {
    if (this.closed) throw Error(expired)
    if (this.pending.size >= 40) throw Error('Too many pending requests. Try again shortly.')
    const seq = ++this.seq
    return new Promise((resolve) => {
      this.pending.set(seq, resolve)
      this.worker.postMessage({ seq, action, args })
    })
  }
  pull() {
    if (!this.remote || this.waiters.length >= 4) throw Error('Unexpected folder request.')
    if (this.reads.length) return this.reads.shift()
    return new Promise((resolve) => {
      const send = (msg) => {
        clearTimeout(timeout)
        resolve(msg)
      }
      const timeout = setTimeout(() => {
        this.waiters = this.waiters.filter((f) => f !== send)
        resolve({ idle: true })
      }, 12000)
      this.waiters.push(send)
    })
  }
  supply(msg) {
    if (!this.remote || !this.outstanding.delete(msg.io)) throw Error('Invalid response.')
    this.worker.postMessage({ io: msg.io, value: msg.value, error: !!msg.error })
  }
  async stop(message = expired, forget = false, restart = false) {
    if (this.closed) return
    this.closed = true
    for (const send of this.waiters) send(error(message))
    for (const resolve of this.pending.values()) resolve(error(message))
    this.pending.clear()
    const timer = setTimeout(() => {
      void this.worker.terminate()
    }, 4000)
    try {
      if (this.worker.threadId === -1) return
      const done = new Promise((resolve) => this.worker.once('exit', resolve))
      this.worker.postMessage({ stop: true, forget })
      const code = await done
      if (forget && code !== 0) throw Error('Could not clear the saved index.')
    } finally {
      sessions.delete(this.key)
      clearTimeout(timer)
      await this.archive?.release(restart).catch(() => {})
    }
  }
}
// A closed tab normally sends a keepalive close. If an active GitHub tab
// disappears with its connection, allow five missed status polls before
// reclaiming the snapshot. Background tabs can have heavily throttled timers.
setInterval(() => {
  const now = Date.now()
  for (const session of sessions.values()) {
    const disconnected = session.foregroundSocket?.destroyed && !session.pending.size
    const lifetime = disconnected ? 15000 : 180000
    if (now - session.last > lifetime) void session.stop()
  }
}, 5000).unref()

export async function engineRequest(req, send, root, defaults, downloads) {
  function json(status, value) {
    send(status, JSON.stringify(value), 'application/json; charset=utf-8')
  }
  try {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json')
      return json(415, error('Use JSON.'))
    const chunks = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > 6 * 1024 * 1024) return json(413, error('Message too large.'))
      chunks.push(chunk)
    }
    const { action, args = {} } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (action === 'open') {
      if (sessions.size >= 6) throw Error('Close another engine session first.')
      const picker = args.mode === 'picker'
      const snapshot = args.mode === 'github' && !!downloads
      if (!picker && !snapshot && (!root || args.mode !== 'local'))
        throw Error('Start the viewer with --large --repo to open a server folder.')
      const options = engineOptions(args.options ?? (picker || snapshot ? {} : defaults))
      if (picker && options.persist && !/^[a-f0-9]{64}$/.test(args.identity))
        throw Error('Unable to identify the saved folder.')
      const archive = snapshot ? downloads().attach(args.ticket, options.persist) : undefined
      let s
      try {
        s = new Session(
          picker || snapshot ? undefined : root,
          archive?.title ?? (picker ? String(args.title || 'Repository').slice(0, 256) : basename(root)),
          archive?.identity ?? (picker ? args.identity : undefined),
          options,
          ['auto', 'manual'].includes(args.approval) ? args.approval : 'ask',
          args.custom === true,
          archive,
          checkedReserve(args.ai),
        )
        const reply = await s.call('start', {})
        if (reply.error) throw Error(reply.error)
        return json(200, { key: s.key, status: reply.value })
      } catch (error) {
        if (s) await s.stop()
        else await archive?.release(false)
        throw error
      }
    }
    const s = sessions.get(req.headers['x-stack-session'])
    if (!s || s.closed) return json(410, error(expired))
    s.last = Date.now()
    if (s.archive && action === 'status')
      s.foregroundSocket = args.foreground === true ? req.socket : undefined
    if (action === 'close' || action === 'forget') {
      await s.stop(expired, action === 'forget', args.restart === true)
      return json(200, { closed: true })
    }
    if (action === 'pull') return json(200, await s.pull())
    if (action === 'supply') {
      s.supply(args)
      return json(200, { ok: true })
    }
    if (action === 'start') return json(400, error('Invalid action.'))
    const response = await s.call(action, args)
    if (response.error) return json(400, error(response.error))
    json(200, response.value)
  } catch (e) {
    json(400, error(e instanceof SyntaxError ? 'Malformed JSON.' : e.message || 'Local engine error.'))
  }
}
