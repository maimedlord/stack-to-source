// Deterministic model responses bound to loopback only. Keep all test
// indexes and usage totals out of the user's cache.
import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
const home = mkdtempSync(join(tmpdir(), 'stack-to-source-ai-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))

const model = 'local-guide:small'
const api = createServer(async (req, res) => {
  const origin = req.headers.origin
  if (origin && !['http://127.0.0.1:47173', 'http://127.0.0.1:47177'].includes(origin))
    return res.writeHead(403).end()
  if (origin) res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.setHeader('Content-Type', 'application/json')
  if (req.method === 'OPTIONS') return res.writeHead(204).end()
  const send = (data) => res.end(JSON.stringify(data))
  if (req.url.startsWith('/v1/') && req.headers.authorization !== 'Bearer local-fixture-only')
    return res.writeHead(401).end()
  if (req.url === '/v1/models') return send({ data: [{ id: model }] })
  if (req.url === '/api/tags')
    return send({
      models: [
        { name: model, size: 1024 * 1024 * 1024 },
        { name: 'skip:cloud' },
        { name: 'skip', remote_model: 'cloud' },
      ],
    })
  if (req.url === '/api/ps') return send({ models: [] })
  if (!['/api/chat', '/v1/chat/completions'].includes(req.url)) return res.writeHead(404).end()
  try {
    let raw = ''
    for await (const part of req) {
      raw += part
      if (raw.length > 50000) return res.writeHead(413).end()
    }
    const request = JSON.parse(raw)
    const { evidence, question, previous } = JSON.parse(request.messages[1].content)
    if (!evidence.length || request.model !== model || raw.includes('local-fixture-only'))
      return res.writeHead(400).end()
    if (question === 'Wait for cancellation') return
    const content = JSON.stringify({
      summary:
        (previous ? 'Follow-up. ' : '') +
        'Reviewed ' +
        evidence.length +
        ' items. First: ' +
        evidence[0].id +
        '.',
      steps: [
        ...evidence.slice(0, 5).map((v) => ({ id: v.id, note: 'Check ' + v.title + '.' })),
        { id: 'S999', file: 'invented.ts', line: 99, note: 'Bogus stop' },
      ],
      gaps: ['Runtime behavior is uncertain.'],
    })
    if (req.url === '/api/chat')
      return send({
        message: { role: 'assistant', content },
        prompt_eval_count: 234,
        eval_count: 45,
        done_reason: 'stop',
      })
    return send({
      choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 234, completion_tokens: 45 },
    })
  } catch {
    res.writeHead(400).end()
  }
})
api.listen(47178, '127.0.0.1')
await once(api, 'listening')
await import('../../server.mjs')
