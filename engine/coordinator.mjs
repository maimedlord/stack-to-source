import { parentPort, workerData } from 'node:worker_threads'
import { localIO, remoteIO } from './io.mjs'
import { Engine } from './engine.mjs'
import { indexPath, deleteIndex } from './store.mjs'

const { root, title, options, identity, approval, custom, archive, ai } = workerData
let counter = 0
const waiting = new Map()
function request(op, args) {
  return new Promise((resolve, reject) => {
    const io = ++counter
    const timer = setTimeout(() => {
      waiting.delete(io)
      reject(Error('Folder read timed out.'))
    }, 120000)
    waiting.set(io, (msg) => {
      clearTimeout(timer)
      if (msg.error) reject(Error('Folder unavailable.'))
      else resolve(msg.value)
    })
    parentPort.postMessage({ io, op, args })
  })
}
let engine,
  file,
  archiveReader,
  closing = false
parentPort.on('message', async (msg) => {
  if (msg.stop) {
    closing = true
    for (const settle of waiting.values()) settle({ error: true })
    waiting.clear()
    await engine?.close()
    archiveReader?.close()
    if (msg.forget && file) deleteIndex(file)
    parentPort.close()
    return
  }
  if (closing) return
  if (msg.io) {
    waiting.get(msg.io)?.(msg)
    waiting.delete(msg.io)
    return
  }
  const { action, args, seq } = msg
  try {
    let value
    if (action === 'start' && !engine) {
      file = options.persist ? indexPath(root, identity) : undefined
      if (archive) {
        const { archiveIO } = await import('../github/archive.mjs')
        if (closing) return
        archiveReader = archiveIO(archive)
      }
      engine = new Engine({
        title,
        options,
        file,
        approval,
        custom,
        ai,
        io: archiveReader ?? (root ? localIO(root) : remoteIO(request, true)),
      })
      value = engine.start()
    } else value = await engine.request(action, args)
    parentPort.postMessage({ seq, value })
  } catch (e) {
    // Keep local filesystem paths and SQLite diagnostics off the wire.
    const detail = e.code
      ? 'Unable to open the local index. Check access or close any other viewer using it.'
      : e.message
    parentPort.postMessage({ seq, error: detail })
  }
})
