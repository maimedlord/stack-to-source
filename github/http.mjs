import { Downloads, message } from './jobs.mjs'
import { limits } from './archive.mjs'

let instance
export function downloads(base) {
  if (!instance) {
    instance = new Downloads(base)
    process.once('exit', () => instance.shutdown())
    for (const signal of ['SIGINT', 'SIGTERM']) {
      if (!process.listenerCount(signal)) process.once(signal, () => process.exit(0))
    }
  }
  return instance
}
export async function githubRequest(req, res, send, base) {
  const json = (status, value) => send(status, JSON.stringify(value), 'application/json; charset=utf-8')
  const controller = new AbortController()
  const abort = () => controller.abort()
  res.once('close', abort)
  try {
    const type = req.headers['content-type']?.split(';')[0]
    if (type === 'application/zip') {
      const size = Number(req.headers['content-length'])
      if (!Number.isSafeInteger(size) || size <= 0 || size > limits.download)
        return json(413, { error: 'Invalid ZIP length.' })
      const ticket = req.headers['x-stack-download']
      return json(200, await downloads(base).upload(ticket, req))
    }
    if (type !== 'application/json') return json(415, { error: 'Use JSON.' })
    const parts = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 8192) return json(413, { error: 'Request too long.' })
      parts.push(chunk)
    }
    const { action, args = {} } = JSON.parse(Buffer.concat(parts).toString('utf8'))
    const service = downloads(base)
    if (action === 'file') return await service.sendFile(args.ticket, res)
    const result = await service.call(action, args, controller.signal)
    if (!res.destroyed) json(200, result)
  } catch (e) {
    if (res.headersSent || res.destroyed) return res.destroy()
    json(400, { error: message(e) })
  } finally {
    res.removeListener('close', abort)
  }
}
