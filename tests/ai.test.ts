import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { buildModel } from '../src/analysis/build'
import { fileID } from '../src/model'
import { compose, gather, interpret, tourQuestion, gapQuestion } from '../src/ai/evidence'
import { redact, sensitive, snippet } from '../src/ai/privacy'
import {
  access,
  configuration,
  memoryFor,
  repoKey,
  readPlugin,
  writePlugin,
} from '../src/ai/preferences'
import {
  adapters,
  checkModel,
  discover,
  enforce,
  keyAllowed,
  location,
  newProfile,
  validateEndpoint,
  validateProfile,
  type Kind,
} from '../src/ai/providers'
import { assess, concerns, headroom, type Survey } from '../src/engine/planning'

const advance = () => new AbortController().signal
const model = (kind: Kind) => ({ ...newProfile(kind), model: 'local-guide:small' })
const chat = { system: 'Read only.', prompt: 'What is checkout?' }

test('new projects and providers default to off, then to local only with isolated overrides', () => {
  const prefs = configuration()
  const id = repoKey('private name')
  assert.equal(access(prefs, id), 'off')
  const enabled = { ...prefs, enabled: true, rules: { [id]: 'review' as const } }
  assert.equal(access(enabled, id), 'review')
  assert.equal(access(enabled, repoKey('another project')), 'local')
  assert.doesNotMatch(id, /private/)
  for (const kind of Object.keys(adapters) as Kind[])
    assert.throws(() => enforce(model(kind), 'off'), /disabled/)
})

test('only explicit loopback or private network endpoints can run in local mode', () => {
  for (const kind of ['openai', 'claude', 'gemini'] as const) {
    assert.throws(() => enforce(model(kind), 'local'), /Local-only/)
    assert.throws(() => validateEndpoint('https://other.example/v1', kind), /fixed/)
    assert.doesNotThrow(() => enforce(model(kind), 'review'))
  }
  const p = model('compatible')
  assert.equal(location(p), 'loopback')
  for (const host of ['10.0.0.1', '192.168.0.2', '172.16.1.2', '172.31.255.1']) {
    const lan = validateProfile({ ...p, endpoint: 'http://' + host + ':8989/v1' })
    assert.equal(location(lan), 'private')
    assert.equal(keyAllowed(lan), false)
    enforce(lan, 'local')
  }
  const hosted = validateProfile({ ...p, endpoint: 'https://gateway.example.net/v1/' })
  assert.equal(hosted.endpoint, 'https://gateway.example.net/v1')
  assert.throws(() => enforce(hosted, 'local'), /Local-only/)
  for (const endpoint of [
    'file:///tmp/',
    'http://172.32.0.1',
    'http://192.168.1.1.example.com',
    'http://127.0.0.1@elsewhere.test',
    'https://user:pw@example.net',
    'https://example.org/?token=hidden',
    'https://example.org/#x',
    'https://example.org/../test',
  ]) {
    assert.throws(() => validateEndpoint(endpoint, 'compatible'))
  }
  assert.throws(
    () => validateProfile({ ...p, endpoint: 'http://10.0.0.1:1234', route: 'browser' }),
    /Browser/,
  )
  assert.throws(() => validateProfile({ ...p, maxOutput: 0 }), /limits/)
  assert.throws(() => validateProfile({ ...p, budget: 1 }), /prices/)
  assert.throws(() => validateProfile({ ...p, model: '../admin' }), /chat model/)
  assert.equal(validateEndpoint('http://localhost:11434/api/', 'ollama'), 'http://127.0.0.1:11434')
  assert.equal(validateEndpoint('http://localhost:1234/v1/', 'lmstudio'), 'http://127.0.0.1:1234')
})

test('Ollama discovery excludes remote models, pairs memory data and rechecks before generation', async () => {
  const p = model('ollama')
  const read = async ({ path }: { path: string }) =>
    path === '/api/tags'
      ? {
          models: [
            { name: p.model, size: 1234 },
            { name: 'another:cloud' },
            { name: 'hosted', remote_model: 'other' },
            { name: 'alias', remote_host: 'example.org' },
            { name: p.model },
            { name: '<invalid>' },
          ],
        }
      : { models: [{ name: p.model, size: 3000, size_vram: 2300 }] }
  const found = await discover(p, read)
  assert.equal(found.length, 1)
  assert.equal(found[0].size, 1234)
  assert.equal(found[0].ram, 700)
  assert.equal(found[0].vram, 2300)
  await checkModel(p, read)
  await assert.rejects(checkModel({ ...p, model: 'alias' }, read), /installed local/)
  await assert.rejects(
    checkModel(p, async () => ({ models: [] })),
    /installed local/,
  )
  assert.throws(() => validateProfile({ ...p, model: 'remote:cloud' }), /installed local/)
  const wire = adapters.ollama.chat(p, chat)
  assert.equal(wire.path, '/api/chat')
  assert.equal((wire.body as { stream: boolean }).stream, false)
  assert.equal(
    adapters.ollama.answer({ message: { content: 'OK' }, prompt_eval_count: 10, eval_count: 5 }).output,
    5,
  )
})

test('LM Studio uses native metadata when available and compatible discovery on older servers', async () => {
  const p = model('lmstudio')
  const found = await discover(p, async () => ({
    models: [
      { key: 'guide', type: 'llm', size_bytes: 1234 },
      { key: 'embed', type: 'embedding' },
    ],
  }))
  assert.equal(found.length, 1)
  assert.equal(found[0].size, 1234)
  const tried: string[] = []
  const fallback = await discover(p, async ({ path }) => {
    tried.push(path)
    return { data: [{ id: 'guide' }] }
  })
  assert.deepEqual(tried, ['/api/v1/models', '/v1/models'])
  assert.equal(fallback[0].name, 'guide')
  assert.equal(adapters.lmstudio.chat(p, chat).path, '/v1/chat/completions')
})

test('adapters normalize provider text, output limits, usage and no tool execution', async () => {
  const { claude, openai, gemini, compatible } = adapters
  const requests = [
    [
      openai,
      model('openai'),
      '/responses',
      {
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
        usage: { input_tokens: 7, output_tokens: 4 },
        status: 'incomplete',
      },
    ],
    [
      claude,
      model('claude'),
      '/messages',
      {
        content: [
          { type: 'thinking', text: 'private' },
          { type: 'text', text: 'OK' },
        ],
        usage: {
          input_tokens: 4,
          cache_read_input_tokens: 2,
          cache_creation_input_tokens: 1,
          output_tokens: 4,
        },
        stop_reason: 'max_tokens',
      },
    ],
    [
      gemini,
      { ...model('gemini'), model: 'guide' },
      '/models/guide:generateContent',
      {
        candidates: [
          {
            content: { parts: [{ thought: true, text: 'private' }, { text: 'OK' }] },
            finishReason: 'MAX_TOKENS',
          },
        ],
        usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 2 },
      },
    ],
    [
      compatible,
      model('compatible'),
      '/chat/completions',
      {
        choices: [{ message: { content: 'OK' }, finish_reason: 'length' }],
        usage: { prompt_tokens: 7, completion_tokens: 4 },
      },
    ],
  ] as const
  for (const [a, p, path, body] of requests) {
    const wire = a.chat(p, chat)
    assert.equal(wire.path, path)
    const payload = JSON.stringify(wire.body)
    assert.ok(
      payload.includes(chat.prompt) &&
        payload.includes(chat.system) &&
        payload.includes(String(p.maxOutput)),
    )
    assert.doesNotMatch(payload, /tools|api_key|authorization/i)
    assert.deepEqual(a.answer(body), { text: 'OK', input: 7, output: 4, partial: true })
    assert.throws(() => a.answer({}), /No answer/)
  }
  assert.equal((openai.chat(model('openai'), chat).body as { store: boolean }).store, false)
  assert.deepEqual(
    await gemini.models(async () => ({
      models: [
        { name: 'models/example', supportedGenerationMethods: ['generateContent'] },
        { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
      ],
    })),
    [{ name: 'example' }],
  )
})

test('JSON plugins round-trip instructions without keys, pricing or executable options', () => {
  const sample = readPlugin(readFileSync('docs/architecture-review.ai.json', 'utf8'))
  assert.equal(sample.actions.length, 3)
  assert.equal(sample.kind, 'ollama')
  const p = {
    ...model('ollama'),
    key: 'fake-key',
    inputRate: 19,
    actions: [{ label: 'Review', instruction: 'What are the boundaries?' }],
  }
  const text = writePlugin(p)
  assert.doesNotMatch(text, /fake-key|inputRate|reserve|budget|secret|profile|passphrase|handle/)
  const imported = readPlugin(text)
  assert.notEqual(imported.id, p.id)
  assert.deepEqual(imported.actions, p.actions)
  assert.equal(imported.model, p.model)
  for (const extra of [
    { version: 2 },
    { adapter: 'constructor' },
    { apiKey: 'fake' },
    { script: 'x' },
    { actions: [{ ...p.actions[0], run: 'x' }] },
    { actions: Array(7).fill(p.actions[0]) },
  ]) {
    assert.throws(() => readPlugin(JSON.stringify({ ...JSON.parse(text), ...extra })))
  }
  assert.throws(() => readPlugin('✨'.repeat(6400)), /16 KiB/)
})

test('sensitive paths, authorization values, URIs, common tokens and local paths stay out of snippets', () => {
  for (const name of [
    '.env.production',
    'a/.ssh/config',
    'key.pem',
    'tokens.txt',
    'private_key.pub',
    'keys/data.sqlite',
    'project/auth_token.txt',
    'service-account.json',
    'src/secrets.ts',
    'sub\\.aws\\config',
    'src/error.log',
  ]) {
    assert.ok(sensitive(name), name)
  }
  assert.equal(sensitive('api/checkout.ts'), false)
  const example = 'fakeSensitiveValue'
  const cases = [
    'password: "' + example + '"',
    'const secret = "' + example + '"',
    '"apiKey": "' + example + '"',
    'Authorization: Bearer ' + example,
    'https://user:' + example + '@internal.test',
    'ssh://' + example + '@example.org',
    '/home/' + example + '/src',
    'C:\\Users\\' + example + '\\app',
    'ghp_' + example,
    'sk-proj-' + example,
    'access key = ' + example,
  ]
  for (const raw of cases) assert.ok(!redact(raw).includes(example), raw)
  assert.equal(snippet('-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----', 2), '')
  assert.match(
    snippet('a\npassword="hidden"\nvalue()\nz\nq\nextra', 13, 11),
    /^11 a\n12 \[redacted\]\n13 value\(\)\n14 z\n15 q$/,
  )
  assert.equal(snippet('x', 500), '')
})

const root = './examples/marketplace/'
const inputs = readdirSync(root, { recursive: true, encoding: 'utf8' })
  .filter((path) => statSync(root + path).isFile())
  .map((path) => ({ path, text: readFileSync(root + path, 'utf8') }))
const demo = buildModel({ title: 'Example', inputs, sample: true })
const journey = demo.journeys.find((j) => j.name.includes('checkout'))!

test('questions and selection gather bounded references, with source only when requested', async () => {
  const e = await gather(demo, { journey }, tourQuestion, true, advance())
  assert.equal(e.items.length, 16)
  assert.match(e.items[0].source!, /Place order/)
  assert.ok(e.items[0].verified)
  const global = await gather(demo, {}, 'What happens in checkout?', false, advance())
  assert.equal(global.items[0].file, e.items[0].file)
  assert.ok(global.items.every((a) => !a.source))
  const scoped = await gather(
    demo,
    { node: fileID('web/pages/Cart.tsx'), line: 8 },
    'Explain this',
    false,
    advance(),
  )
  assert.equal(scoped.items[0].line, 8)
  const next = compose(
    'token = shouldDisappear',
    { ...e, items: e.items.slice(1, 2) },
    { question: 'prior', answer: 'password=shouldDisappear' },
  )
  assert.doesNotMatch(next.prompt, /shouldDisappear|Place order/)
  const data = JSON.parse(next.prompt)
  assert.equal(data.evidence.length, 1)
  assert.equal(data.evidence[0].id, 'S2')
  assert.equal(data.previous.question, 'prior')
  const op = new AbortController()
  op.abort()
  await assert.rejects(gather(demo, { journey }, 'Explain', false, op.signal), /abort/i)
})

test('untrusted replies cannot add anchors, erase static gaps, change a path, or increase verified counts', async () => {
  const partial = {
    ...journey,
    branches: [
      { ...journey.branches[0], status: 'partial' as const, gaps: ['Missing runtime dispatch'] },
    ],
  }
  const before = JSON.stringify(partial)
  const e = await gather(demo, { journey: partial }, gapQuestion, false, advance())
  const answer = interpret(
    JSON.stringify({
      summary: 'Likely flow',
      steps: [
        { id: 'S1', note: 'First step', file: 'private.env', line: 1000 },
        { id: 'S99', note: 'Fake' },
        { id: 'S1', note: 'Duplicate' },
        { id: 'S2', command: 'open' },
        { id: 'S3', note: 'Follow evidence' },
      ],
      gaps: ['Another question'],
    }),
    e,
  )
  assert.equal(answer.steps.length, 2)
  assert.equal(answer.unlinked, 2)
  assert.equal(answer.steps[0].anchor, e.items[0])
  assert.equal(answer.steps[0].anchor.file, 'web/pages/Cart.tsx')
  assert.ok(answer.gaps.includes('Missing runtime dispatch') && answer.gaps.includes('Another question'))
  assert.equal(JSON.stringify(partial), before)
  const plain = interpret('Try opening /etc/unknown:1 or S4', e)
  assert.equal(plain.steps.length, 0)
})

test('resource plans account for model load, measured RAM, unknowns and explicit reserves', () => {
  const now = 1000000,
    MiB = 1048576
  const p = model('ollama')
  const host = { environment: 'WSL', available: 2048, total: 8192, threads: 8, disk: 10240 }
  const survey: Survey = {
    files: 64,
    source: 60,
    dependencies: 1,
    generated: 2,
    bytes: 16000,
    unknown: 0,
    scopedBytes: 14000,
    largest: 8000,
    largestSource: 4000,
    parseBytes: 13000,
    path: '',
    branches: [],
  }
  const local = { ...p, info: { name: p.model, size: 1024 * MiB } }
  const reserve = memoryFor(local, now)!
  assert.equal(reserve.additional, 1741)
  assert.equal(headroom(host, reserve), 307)
  const normal = assess(survey, 60, host, 1, null)
  const plan = assess(survey, 60, host, 1, null, 0, reserve)
  assert.equal(plan.recommended, 'lightweight')
  assert.ok(plan.presets.balanced.memory < normal.presets.balanced.memory)
  assert.match(concerns(host, plan, plan.presets.balanced).join(), /local AI/)
  const loaded = { ...p, info: { ...local.info, ram: 500 * MiB, vram: 800 * MiB, observed: now } }
  assert.equal(memoryFor(loaded, now)?.additional, 0)
  assert.equal(memoryFor(loaded, now)?.gpu, 800)
  assert.equal(memoryFor(loaded, now + 60000)?.additional, reserve.additional)
  assert.equal(memoryFor({ ...loaded, reserve: 333 }, now)?.additional, 333)
  assert.equal(memoryFor({ ...p, shared: false }), undefined)
  assert.equal(memoryFor(model('openai')), undefined)
  assert.match(
    concerns(host, { ...normal, ai: memoryFor(p) }, normal.presets.lightweight).join(),
    /unknown/,
  )
  assert.throws(() => assess(survey, 60, host, 1, null, 0, { ...reserve, additional: -1 }), /Invalid/)
})
