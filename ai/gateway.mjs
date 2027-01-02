import { randomBytes } from 'node:crypto'
import { adapters, validateProfile, checkModel, discover, enforce } from '../src/ai/providers.ts'
import { bytes } from '../src/ai/usage.ts'
import { Keys, LockedKeyError } from './keys.mjs'
import { Meter } from './meter.mjs'
import { connect } from './transport.mjs'

export class Gateway {
  constructor(transport = connect, meter) {
    this.transport = transport
    this.keys = new Keys()
    this.meter = meter
    this.receipts = new Map()
    this.active = 0
  }
  close() {
    this.keys.close()
    this.meter?.close()
    this.receipts.clear()
  }
  async call(args, signal = new AbortController().signal) {
    const { action, handle, policy, approved, chat } = args
    if (action === 'lock') {
      this.keys.forget(handle)
      return { ok: true }
    }
    if (action === 'report') {
      const done = this.receipts.get(args.ticket)
      if (!done || done.until < Date.now()) throw Error('The local usage receipt expired.')
      this.receipts.delete(args.ticket)
      const valid = (v) => (Number.isSafeInteger(v) && v >= 0 && v <= 10000000 ? v : undefined)
      return done.finish({ input: valid(args.input), output: valid(args.output) })
    }
    const p = validateProfile(args.profile, ['chat', 'reserve'].includes(action))
    if (action === 'key') return this.keys.put(p, args)
    if (action === 'usage') return (this.meter ??= new Meter()).get(p.id)
    enforce(p, policy)
    if (action === 'reserve') {
      if (p.route !== 'browser' || approved !== true) throw Error('Review the local request first.')
      for (const [ticket, item] of this.receipts)
        if (item.until < Date.now()) this.receipts.delete(ticket)
      if (this.receipts.size >= 100) throw Error('Finish another local request first.')
      const ticket = randomBytes(24).toString('hex')
      const finish = (this.meter ??= new Meter()).reserve(p, args.length)
      this.receipts.set(ticket, { finish, until: Date.now() + 600000 })
      return { ticket }
    }
    if (!['chat', 'models'].includes(action) || p.route !== 'server')
      throw Error('Unknown provider action.')
    const key = this.keys.read(p, handle)
    const adapter = adapters[p.kind]
    if (adapter.cloud && !key) throw Error('Enter or unlock your provider key first.')
    if (this.active >= 6) throw Error('Finish another model request first.')
    this.active++
    try {
      const read = this.transport(p, key, signal)
      if (action === 'models') return { models: await discover(p, read) }
      if (
        approved !== true ||
        typeof chat?.system !== 'string' ||
        typeof chat?.prompt !== 'string' ||
        !chat.prompt.trim() ||
        chat.system.length > 5000 ||
        chat.prompt.length > 48000
      )
        throw Error('Review the exact request before sending.')
      const wire = adapter.chat(p, chat)
      await checkModel(p, read)
      signal.throwIfAborted()
      const finish = (this.meter ??= new Meter()).reserve(p, bytes(JSON.stringify(wire.body)))
      const result = adapter.answer(await read(wire))
      return { result, ...finish(result) }
    } finally {
      this.active--
    }
  }
}
let gateway
export async function aiRequest(req, res, send) {
  const json = (code, obj) => send(code, JSON.stringify(obj), 'application/json; charset=utf-8')
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    return json(415, { error: 'Use JSON.' })
  const abort = new AbortController()
  const disconnect = () => abort.abort()
  res.once('close', disconnect)
  try {
    const parts = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > 175000) return json(413, { error: 'AI request is too large.' })
      parts.push(chunk)
    }
    const args = JSON.parse(Buffer.concat(parts).toString())
    const timeout = AbortSignal.timeout(args.action === 'chat' ? 240000 : 20000)
    const signal = AbortSignal.any([abort.signal, timeout])
    const data = await (gateway ??= new Gateway()).call(args, signal)
    if (!res.destroyed) json(200, data)
  } catch (e) {
    if (res.destroyed || res.headersSent) return
    // Never forward provider error bodies, network diagnostics or secrets.
    const error =
      e.name === 'AbortError'
        ? 'The provider request timed out or was cancelled.'
        : e.code || e instanceof TypeError || e instanceof SyntaxError
          ? 'Could not reach this provider or read its response. Check its base URL, connection method and permissions.'
          : e.message
    json(400, { error, locked: e instanceof LockedKeyError })
  } finally {
    res.removeListener('close', disconnect)
  }
}
