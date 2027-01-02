// This module is shared by the local gateway and the viewer. Adapters only
// translate data. The transport owns credentials, network policy and limits.
export type Kind = 'ollama' | 'lmstudio' | 'compatible' | 'openai' | 'claude' | 'gemini'
export type Policy = 'off' | 'local' | 'review'
export type Action = { label: string; instruction: string }
export type ModelInfo = { name: string; size?: number; ram?: number; vram?: number; observed?: number }
export type Profile = {
  id: string
  name: string
  kind: Kind
  endpoint: string
  route: 'browser' | 'server'
  model: string
  shared: boolean
  reserve: number
  info?: ModelInfo
  actions: Action[]
  maxOutput: number
  inputRate: number
  outputRate: number
  budget: number
}
export type Chat = { system: string; prompt: string }
export type Result = { text: string; input?: number; output?: number; partial?: boolean }
export type Wire = { path: string; body?: object }
export type ReadJSON = (wire: Wire) => Promise<unknown>
export type Adapter = {
  label: string
  base: string
  cloud?: boolean
  models: (read: ReadJSON) => Promise<ModelInfo[]>
  chat: (p: Profile, c: Chat) => Wire
  answer: (raw: unknown) => Result
  headers: (key: string) => Record<string, string>
}

type Data = Record<string, unknown>
export const object = (r: unknown): Data =>
  r && typeof r === 'object' && !Array.isArray(r) ? (r as Data) : {}
const list = (r: unknown) => (Array.isArray(r) ? r.map(object) : [])
const str = (r: unknown) => (typeof r === 'string' ? r : '')
const count = (r: unknown) =>
  typeof r === 'number' && Number.isSafeInteger(r) && r >= 0 ? r : undefined
const textParts = (value: unknown) =>
  list(value)
    .filter((x) => x.thought !== true && x.type !== 'thinking')
    .map((x) => str(x.text))
    .join('\n')
function complete(text: string, input: unknown, output: unknown, partial = false): Result {
  if (!text.trim())
    throw Error('No answer text came back. Check the selected chat model and output limit.')
  return { text: text.trim().slice(0, 48000), input: count(input), output: count(output), partial }
}
const bearer = (key: string): Record<string, string> => (key ? { Authorization: 'Bearer ' + key } : {})
const messages = (c: Chat) => [
  { role: 'system', content: c.system },
  { role: 'user', content: c.prompt },
]
const byID = async (read: ReadJSON) =>
  list(object(await read({ path: '/models' })).data).map((v) => ({ name: str(v.id) }))
const compat: Adapter = {
  label: 'OpenAI-compatible',
  base: 'http://127.0.0.1:8080/v1',
  headers: bearer,
  models: byID,
  chat: (p, c) => ({
    path: '/chat/completions',
    body: { model: p.model, messages: messages(c), stream: false, max_tokens: p.maxOutput },
  }),
  answer(raw) {
    const r = object(raw),
      choice = list(r.choices)[0] ?? {},
      msg = object(choice.message),
      u = object(r.usage)
    return complete(
      str(msg.content) || textParts(msg.content),
      u.prompt_tokens,
      u.completion_tokens,
      choice.finish_reason === 'length',
    )
  },
}
export const cloudModel = (name: string) => /(?:^|[:/@_.-])cloud(?:$|[:/@_.-])/i.test(name)
export const adapters: Record<Kind, Adapter> = {
  ollama: {
    label: 'Ollama',
    base: 'http://127.0.0.1:11434',
    headers: bearer,
    async models(read) {
      const tags = await ollamaTags(read)
      let loaded: Data[] = []
      try {
        loaded = list(object(await read({ path: '/api/ps' })).models)
      } catch {
        /* Older servers may omit running-model statistics. */
      }
      return tags.map((v) => {
        const name = str(v.name) || str(v.model)
        const row = loaded.find((x) => x.name === name || x.model === name)
        const vram = count(row?.size_vram)
        const ram =
          row && count(row.size) !== undefined && vram !== undefined
            ? Math.max(0, Number(row.size) - vram)
            : undefined
        return { name, size: count(v.size), ram, vram, observed: Date.now() }
      })
    },
    chat: (p, c) => ({
      path: '/api/chat',
      body: {
        model: p.model,
        messages: messages(c),
        stream: false,
        format: 'json',
        think: false,
        options: {
          num_predict: p.maxOutput,
          temperature: 0.15,
          num_ctx: Math.max(
            8192,
            Math.min(16384, Math.ceil((c.prompt.length + c.system.length) / 2) + p.maxOutput + 512),
          ),
        },
      },
    }),
    answer(raw) {
      const r = object(raw)
      return complete(
        str(object(r.message).content),
        r.prompt_eval_count,
        r.eval_count,
        r.done_reason === 'length',
      )
    },
  },
  lmstudio: {
    ...compat,
    label: 'LM Studio',
    base: 'http://127.0.0.1:1234',
    chat: (p, c) => ({ ...compat.chat(p, c), path: '/v1/chat/completions' }),
    async models(read) {
      try {
        const rows = list(object(await read({ path: '/api/v1/models' })).models)
        if (rows.length)
          return rows
            .filter((v) => v.type !== 'embedding')
            .map((v) => ({
              name: str(v.key) || str(v.id),
              size: count(v.size_bytes),
              observed: Date.now(),
            }))
      } catch {
        /* Older versions expose only the compatible model list. */
      }
      return byID(() => read({ path: '/v1/models' }))
    },
  },
  openai: {
    label: 'OpenAI',
    base: 'https://api.openai.com/v1',
    cloud: true,
    headers: bearer,
    models: byID,
    chat: (p, c) => ({
      path: '/responses',
      body: {
        model: p.model,
        instructions: c.system,
        input: c.prompt,
        max_output_tokens: p.maxOutput,
        store: false,
      },
    }),
    answer(raw) {
      const r = object(raw),
        u = object(r.usage)
      const text = list(r.output)
        .filter((v) => v.type === 'message')
        .map((v) => textParts(v.content))
        .join('\n')
      return complete(
        text || str(r.output_text),
        u.input_tokens,
        u.output_tokens,
        r.status === 'incomplete',
      )
    },
  },
  claude: {
    label: 'Claude',
    base: 'https://api.anthropic.com/v1',
    cloud: true,
    headers: (key) => ({ 'x-api-key': key, 'anthropic-version': '2023-06-01' }),
    models: byID,
    chat: (p, c) => ({
      path: '/messages',
      body: {
        model: p.model,
        system: c.system,
        messages: [{ role: 'user', content: c.prompt }],
        max_tokens: p.maxOutput,
      },
    }),
    answer(raw) {
      const r = object(raw),
        u = object(r.usage)
      const n = count(u.input_tokens)
      return complete(
        textParts(r.content),
        n === undefined
          ? undefined
          : n + (count(u.cache_read_input_tokens) ?? 0) + (count(u.cache_creation_input_tokens) ?? 0),
        u.output_tokens,
        r.stop_reason === 'max_tokens',
      )
    },
  },
  gemini: {
    label: 'Gemini',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    cloud: true,
    headers: (key) => ({ 'x-goog-api-key': key }),
    async models(read) {
      return list(object(await read({ path: '/models?pageSize=200' })).models)
        .filter(
          (v) =>
            !Array.isArray(v.supportedGenerationMethods) ||
            v.supportedGenerationMethods.includes('generateContent'),
        )
        .map((v) => ({ name: str(v.name).replace(/^models\//, '') }))
    },
    chat: (p, c) => ({
      path: '/models/' + encodeURIComponent(p.model) + ':generateContent',
      body: {
        systemInstruction: { parts: [{ text: c.system }] },
        contents: [{ role: 'user', parts: [{ text: c.prompt }] }],
        generationConfig: { maxOutputTokens: p.maxOutput, responseMimeType: 'application/json' },
      },
    }),
    answer(raw) {
      const r = object(raw),
        u = object(r.usageMetadata),
        c = list(r.candidates)[0] ?? {}
      const n = count(u.candidatesTokenCount)
      return complete(
        textParts(object(c.content).parts),
        u.promptTokenCount,
        n === undefined ? undefined : n + (count(u.thoughtsTokenCount) ?? 0),
        c.finishReason === 'MAX_TOKENS',
      )
    },
  },
  compatible: compat,
}
async function ollamaTags(read: ReadJSON) {
  const r = object(await read({ path: '/api/tags' }))
  if (!Array.isArray(r.models)) throw Error('The selected endpoint did not return an Ollama model list.')
  return list(r.models).filter(
    (v) => !v.remote_host && !v.remote_model && !cloudModel(str(v.name)) && !cloudModel(str(v.model)),
  )
}
export async function checkModel(p: Profile, read: ReadJSON) {
  // A locally reachable Ollama can also offer models backed by a cloud service.
  if (p.kind !== 'ollama') return
  const tags = await ollamaTags(read)
  if (
    !tags.some(
      (v) => [v.name, v.model].includes(p.model) || [v.name, v.model].includes(p.model + ':latest'),
    )
  )
    throw Error(
      'Choose an installed local Ollama model. Remote models and automatic downloads are disabled.',
    )
}
export async function discover(p: Profile, read: ReadJSON) {
  const seen = new Set<string>()
  return (await adapters[p.kind].models(read))
    .filter((v) => {
      if (!validModel(v.name) || seen.has(v.name)) return false
      seen.add(v.name)
      return true
    })
    .slice(0, 500)
}
export function validModel(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 200 && /^[\w][\w.\-:/@+]*$/.test(v) && !v.includes('..')
}
export function newProfile(kind: Kind, id = crypto.randomUUID() as string): Profile {
  const a = adapters[kind]
  return {
    id,
    kind,
    name: a.label,
    model: '',
    endpoint: a.base,
    route: kind === 'ollama' || kind === 'lmstudio' ? 'browser' : 'server',
    shared: !a.cloud,
    reserve: 0,
    actions: [],
    maxOutput: 1200,
    inputRate: 0,
    outputRate: 0,
    budget: 0,
  }
}
export function location(p: Pick<Profile, 'endpoint'>) {
  const url = new URL(p.endpoint)
  const host = url.hostname
  if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') return 'loopback'
  if (
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)\d+\./.test(host) &&
    /^\d+\.\d+\.\d+\.\d+$/.test(host)
  )
    return 'private'
  return 'public'
}
export function validateEndpoint(value: unknown, kind: Kind): string {
  const a = adapters[kind]
  if (
    !a ||
    typeof value !== 'string' ||
    value.length > 500 ||
    !/^(?:http|https):\/\/[a-z\d.\-:[\]]+(?:\/[\w./~-]*)?$/i.test(value) ||
    value.includes('..')
  )
    throw Error('Enter a server URL without credentials, query parameters or a fragment.')
  const u = new URL(value)
  if (u.username || u.password || u.search || u.hash || u.pathname.includes('//'))
    throw Error('Invalid provider address.')
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1'
  const normalized = u.href.replace(/\/+$/, '')
  if (a.cloud && normalized !== a.base) throw Error('This provider has a fixed endpoint.')
  if (location({ endpoint: normalized }) === 'public' && u.protocol !== 'https:')
    throw Error('Use HTTPS for a public API endpoint.')
  if (kind === 'lmstudio') return normalized.replace(/\/(?:api\/)?v1$/, '')
  if (kind === 'ollama') return normalized.replace(/\/api$/, '')
  return normalized
}
export function checkActions(raw: unknown): Action[] {
  if (!Array.isArray(raw) || raw.length > 6) throw Error('Use at most six custom actions.')
  return raw.map((v) => {
    const { label, instruction } = object(v)
    if (
      Object.keys(object(v)).some((k) => k !== 'label' && k !== 'instruction') ||
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 55 ||
      typeof instruction !== 'string' ||
      !instruction.trim() ||
      instruction.length > 900
    )
      throw Error('Check the custom action name and instruction.')
    return { label, instruction }
  })
}
export function validateProfile(raw: Profile, requireModel = true): Profile {
  const p = object(raw)
  if (
    typeof p.id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(p.id) ||
    typeof p.kind !== 'string' ||
    !Object.hasOwn(adapters, p.kind)
  )
    throw Error('Unknown provider.')
  const kind = p.kind as Kind
  const endpoint = validateEndpoint(p.endpoint, kind)
  const route = p.route
  if (route !== 'browser' && route !== 'server') throw Error('Choose how to connect.')
  if (
    route === 'browser' &&
    (!endpoint.startsWith('http://127.0.0.1:') || location({ endpoint }) !== 'loopback')
  )
    throw Error(
      'Browser connections require http://127.0.0.1 and an explicit port. Use the viewer server for other hosts.',
    )
  const name = str(p.name).trim(),
    model = str(p.model).trim()
  if (!name || name.length > 64) throw Error('Enter a provider name up to 64 characters.')
  if ((requireModel || model) && !validModel(model))
    throw Error('Choose a chat model or enter its model ID.')
  if (kind === 'ollama' && cloudModel(model))
    throw Error('Only installed local Ollama models are supported.')
  if (kind === 'gemini' && model.includes('/'))
    throw Error('Enter a Gemini model ID without the models/ prefix.')
  function number(v: unknown, min: number, max: number, integer = false) {
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      v < min ||
      v > max ||
      (integer && !Number.isInteger(v))
    )
      throw Error('Check the model limits and rates.')
    return v
  }
  const maxOutput = number(p.maxOutput, 128, 8192, true)
  const reserve = number(p.reserve, 0, 1048576, true)
  const [inputRate, outputRate, budget] = [p.inputRate, p.outputRate, p.budget].map((v) =>
    number(v, 0, 100000),
  )
  if (budget > 0 && (!inputRate || !outputRate))
    throw Error('Enter both token prices to use a monthly spending limit.')
  const info = object(p.info)
  return {
    id: p.id,
    name,
    kind,
    endpoint,
    model,
    route,
    maxOutput,
    reserve,
    inputRate,
    outputRate,
    budget,
    shared: !!p.shared,
    actions: checkActions(p.actions),
    info:
      info.name === model
        ? {
            name: model,
            size: count(info.size),
            ram: count(info.ram),
            vram: count(info.vram),
            observed: count(info.observed),
          }
        : undefined,
  }
}
export function enforce(p: Profile, policy: Policy) {
  if (policy !== 'review' && policy !== 'local') throw Error('AI is disabled for this repository.')
  if (policy === 'local' && (adapters[p.kind].cloud || location(p) === 'public' || cloudModel(p.model)))
    throw Error(
      'Local-only mode blocks this provider. Select a local model or change repository access.',
    )
}
export function binding(p: Profile) {
  return [p.id, p.kind, p.endpoint].join('|')
}
export function keyAllowed(p: Profile) {
  return p.route === 'server' && (p.endpoint.startsWith('https://') || location(p) === 'loopback')
}
export function wireError(status: number) {
  return status === 401 || status === 403
    ? 'The provider rejected access. Check the API key and model permissions.'
    : status === 429
      ? 'The provider is rate limiting requests. Check your quota or try later.'
      : status === 404
        ? 'No model or API was found at this address. Check the model ID and base URL.'
        : status >= 300 && status < 400
          ? 'Provider redirects are blocked. Enter the final endpoint.'
          : 'The provider returned HTTP ' + status + '. Check the endpoint, model and request limits.'
}
