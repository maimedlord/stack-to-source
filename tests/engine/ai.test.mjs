import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Gateway } from '../../ai/gateway.mjs'
import { Keys } from '../../ai/keys.mjs'
import { Meter } from '../../ai/meter.mjs'
import { target, connect } from '../../ai/transport.mjs'
import { adapters, newProfile, validateProfile } from '../../src/ai/providers.ts'
import { reservation } from '../../src/ai/usage.ts'

const profile = (kind = 'compatible') => ({
  ...newProfile(kind),
  model: 'demo',
  inputRate: 1,
  outputRate: 3,
})
const chat = { system: 'Read only', prompt: 'Explain a test flow' }
const secret = 'local-fixture-only'
const phrase = 'sample passphrase for tests'
const signal = () => new AbortController().signal

test('an optional key envelope needs its original endpoint, profile and passphrase', async (t) => {
  const p = profile()
  const keys = new Keys()
  t.after(() => keys.close())
  const session = await keys.put(p, { secret })
  assert.equal(session.box, undefined)
  assert.equal(keys.read(p, session.handle), secret)
  keys.forget(session.handle)
  assert.throws(() => keys.read(p, session.handle), /locked/)
  assert.equal(keys.read(p, undefined), '')
  await assert.rejects(keys.put({ ...p, route: 'browser' }, { secret }), /HTTPS/)
  await assert.rejects(keys.put({ ...p, endpoint: 'http://192.168.0.2:1234' }, { secret }), /HTTPS/)
  await assert.rejects(keys.put(p, { secret, passphrase: 'short' }), /passphrase/)
  const { box, handle } = await keys.put(p, { secret, passphrase: phrase })
  assert.equal(typeof box, 'string')
  assert.ok(!JSON.stringify({ box, handle }).includes(secret))
  assert.throws(() => keys.read({ ...p, id: crypto.randomUUID() }, handle), /locked/)
  const other = { ...p, endpoint: 'https://another.example.net' }
  assert.throws(() => keys.read(other, handle), /locked/)
  await assert.rejects(keys.put(other, { box, passphrase: phrase }), /Cannot unlock/)
  await assert.rejects(keys.put(p, { box, passphrase: phrase + 'wrong' }), /Cannot unlock/)
  const altered = Buffer.from(box, 'base64')
  altered[altered.length - 1] ^= 1
  await assert.rejects(
    keys.put(p, { box: altered.toString('base64'), passphrase: phrase }),
    /Cannot unlock/,
  )
  const restored = await keys.put(p, { box, passphrase: phrase })
  assert.equal(keys.read(p, restored.handle), secret)
  keys.close()
  assert.throws(() => keys.read(p, restored.handle), /locked/)
})

test('a paid adapter requires explicit policy, approval, a bound credential and enough budget', async (t) => {
  const calls = []
  const gw = new Gateway(
    (p, key) => async (wire) => {
      assert.equal(key, secret)
      assert.equal(p.kind, 'openai')
      calls.push(wire)
      if (wire.path === '/models') return { data: [{ id: 'demo' }] }
      return {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
        usage: { input_tokens: 5, output_tokens: 7 },
      }
    },
    new Meter(':memory:'),
  )
  t.after(() => gw.close())
  const p = profile('openai')
  const args = { action: 'chat', profile: p, chat, approved: true, policy: 'review' }
  await assert.rejects(gw.call(args), /key/)
  const { handle } = await gw.call({ action: 'key', profile: p, secret })
  const request = { ...args, handle }
  await assert.rejects(gw.call({ ...request, policy: 'local' }), /Local-only/)
  await assert.rejects(gw.call({ ...request, policy: 'off' }), /disabled/)
  await assert.rejects(gw.call({ ...request, approved: false }), /Review/)
  await assert.rejects(gw.call({ ...request, profile: { ...p, budget: 0.00001 } }), /Monthly/)
  assert.equal(calls.length, 0)
  const { models } = await gw.call({ ...request, action: 'models' })
  assert.equal(models[0].name, 'demo')
  const response = await gw.call(request)
  assert.deepEqual(
    calls.map((v) => v.path),
    ['/models', '/responses'],
  )
  assert.deepEqual(calls[1], adapters.openai.chat(p, chat))
  assert.doesNotMatch(JSON.stringify(calls), /local-fixture-only/)
  assert.equal(response.result.text, 'OK')
  assert.equal(response.usage.output, 7)
  assert.equal(response.totals.requests, 1)
  assert.equal(response.totals.cost, 26 / 1e6)
  await gw.call({ action: 'lock', handle })
  await assert.rejects(gw.call(request), /locked/)
  assert.equal(calls.length, 2)
})

test('browser reservations are single-use and estimates survive an interrupted request', async (t) => {
  const gw = new Gateway(() => assert.fail('must not forward browser requests'), new Meter(':memory:'))
  t.after(() => gw.close())
  const p = profile('ollama')
  const args = { action: 'reserve', policy: 'local', approved: true, profile: p, length: 1200 }
  await assert.rejects(gw.call({ ...args, approved: false }), /Review/)
  const { ticket } = await gw.call(args)
  const report = { action: 'report', ticket, input: 150, output: 30 }
  const { usage, totals } = await gw.call(report)
  assert.equal(usage.estimated, false)
  assert.equal(totals.input, 150)
  await assert.rejects(gw.call(report), /expired/)
  await gw.call(args)
  const next = await gw.call({ action: 'usage', profile: p })
  assert.equal(next.requests, 2)
  assert.equal(next.estimated, 1)
  assert.equal(next.input, 150 + args.length + 128)
  assert.equal(next.output, 30 + p.maxOutput)
})

test('monthly reservations apply across viewer connections and never store request content', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'stack-ai-meter-'))
  const path = join(dir, 'totals.sqlite')
  const first = new Meter(path),
    second = new Meter(path)
  t.after(() => {
    first.close()
    second.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = profile()
  p.budget = reservation(p, 512).cost * 1.5
  const done = first.reserve(p, 512)
  assert.throws(() => second.reserve(p, 512), /Monthly/)
  const { totals } = done({ input: 20, output: 5, text: secret })
  assert.equal(totals.estimated, 0)
  assert.equal(totals.cost, 35 / 1e6)
  assert.throws(() => done({}), /already/)
  assert.deepEqual(second.get(p.id), totals)
  assert.equal(second.get(p.id, '2000-01').requests, 0)
  assert.ok(!readFileSync(path).includes(secret))
  const unpriced = { ...profile(), outputRate: 0 }
  const actual = second.reserve(unpriced, 512)({})
  assert.equal(actual.totals.unpriced, 1)
  assert.throws(() => first.reserve({ ...unpriced, outputRate: 5, budget: 1 }, 512), /unpriced/)
  assert.throws(() => first.reserve(p, -1), /too large/)
})

test('public endpoints are pinned to public addresses and local literals do not need DNS', async () => {
  const p = { ...profile(), endpoint: 'https://provider.example.test' }
  for (const address of [
    '127.0.0.1',
    '0.0.0.0',
    '10.0.0.2',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    '224.0.0.1',
  ]) {
    await assert.rejects(
      target(p, async () => ({ address })),
      /public HTTPS/,
    )
  }
  assert.equal(await target(p, async () => ({ address: '1.1.1.1' })), '1.1.1.1')
  assert.equal(await target(profile(), () => assert.fail('unexpected DNS')), '127.0.0.1')
})

test('local HTTP transport confines credentials to headers, bounds responses and blocks redirects', async (t) => {
  let calls = 0
  const server = createServer(async (req, res) => {
    calls++
    if (req.url === '/v1/redirect') return res.writeHead(307, { Location: '/v1/models' }).end()
    if (req.url === '/v1/denied') return res.writeHead(401).end(secret)
    if (req.url === '/v1/large') return res.end('x'.repeat(2 * 1024 * 1024 + 1))
    let text = ''
    for await (const chunk of req) text += chunk
    res.end(
      JSON.stringify({
        path: req.url,
        authorized: req.headers.authorization === 'Bearer ' + secret,
        body: JSON.parse(text),
      }),
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const p = validateProfile({
    ...profile(),
    endpoint: 'http://127.0.0.1:' + server.address().port + '/v1',
  })
  const read = connect(p, secret, signal())
  const wire = adapters.compatible.chat(p, chat)
  const response = await read(wire)
  assert.ok(response.authorized)
  assert.equal(response.path, '/v1/chat/completions')
  assert.deepEqual(response.body, wire.body)
  await assert.rejects(read({ path: '/redirect' }), /redirects/)
  await assert.rejects(
    read({ path: '/denied' }),
    (e) => !e.message.includes(secret) && /rejected/.test(e.message),
  )
  await assert.rejects(read({ path: '/large' }), /too much/)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(connect(p, secret, abort.signal)(wire), /abort/i)
  assert.equal(calls, 4)
})
