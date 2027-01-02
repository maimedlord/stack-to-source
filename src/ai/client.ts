import {
  adapters,
  binding,
  checkModel,
  discover,
  enforce,
  validateProfile,
  wireError,
  type Chat,
  type ModelInfo,
  type Policy,
  type Profile,
  type ReadJSON,
  type Result,
} from './providers'
import { bytes, type Usage, type Totals } from './usage'

export type Receipt = { usage: Usage; totals: Totals }
export type Reply = Receipt & { result: Result }
async function post<T>(action: string, args: object, signal?: AbortSignal): Promise<T> {
  const r = await fetch('/api/ai', {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-Stack-To-Source-Local': '1' },
    body: JSON.stringify({ action, ...args }),
  })
  if (!r.headers.get('content-type')?.includes('application/json'))
    throw Error('Start or restart the built local Stack to Source viewer to use AI.')
  const data = await r.json()
  if (!r.ok) {
    if (data.locked) {
      const handle = (args as { handle?: string }).handle
      for (const [owner, value] of handles) if (value === handle) handles.delete(owner)
    }
    throw Error(data.error || 'The AI request could not be completed.')
  }
  return data
}
const handles = new Map<string, string>()
if (typeof window !== 'undefined')
  window.addEventListener('pagehide', () => {
    for (const handle of handles.values()) {
      void fetch('/api/ai', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'X-Stack-To-Source-Local': '1' },
        body: JSON.stringify({ action: 'lock', handle }),
      }).catch(() => {})
    }
    handles.clear()
  })
export const unlocked = (p: Profile) => handles.has(binding(p))
export async function lock(p: Profile) {
  const handle = handles.get(binding(p))
  handles.delete(binding(p))
  if (handle) await post('lock', { handle }).catch(() => {})
}
export async function key(p: Profile, secret?: string, passphrase?: string, box?: string) {
  const profile = validateProfile(p, false)
  const value = await post<{ handle: string; box?: string }>('key', { profile, secret, passphrase, box })
  await lock(profile)
  handles.set(binding(profile), value.handle)
  return value.box
}
export const usage = (p: Profile) => post<Totals>('usage', { profile: p })
function loopback(p: Profile, signal: AbortSignal): ReadJSON {
  return ({ path, body }) =>
    new Promise((ok, fail) => {
      signal.throwIfAborted()
      const worker = new Worker('/ai-loopback.js')
      const finish = () => {
        worker.terminate()
        signal.removeEventListener('abort', cancel)
      }
      function cancel() {
        finish()
        fail(signal.reason)
      }
      const unavailable = () => {
        finish()
        fail(
          Error(
            'Could not reach the local model from this browser. Check the port, browser permissions and server CORS settings, or connect through the viewer server.',
          ),
        )
      }
      signal.addEventListener('abort', cancel, { once: true })
      worker.onerror = unavailable
      worker.onmessage = ({ data }) => {
        if (data.failed) return unavailable()
        finish()
        if (data.status) fail(Error(wireError(data.status)))
        else ok(data.data)
      }
      worker.postMessage({ url: p.endpoint + path, body })
    })
}
export async function models(raw: Profile, policy: Policy, stop: AbortSignal) {
  const profile = validateProfile(raw, false)
  enforce(profile, policy)
  const signal = AbortSignal.any([stop, AbortSignal.timeout(18000)])
  if (profile.route === 'browser') return discover(profile, loopback(profile, signal))
  return (
    await post<{ models: ModelInfo[] }>(
      'models',
      { profile, policy, handle: handles.get(binding(profile)) },
      signal,
    )
  ).models
}
export async function ask(raw: Profile, policy: Policy, chat: Chat, stop: AbortSignal): Promise<Reply> {
  const profile = validateProfile(raw)
  enforce(profile, policy)
  const signal = AbortSignal.any([stop, AbortSignal.timeout(245000)])
  signal.throwIfAborted()
  const args = { profile, policy, approved: true }
  if (profile.route === 'server')
    return post<Reply>('chat', { ...args, handle: handles.get(binding(profile)), chat }, signal)
  const read = loopback(profile, signal),
    adapter = adapters[profile.kind]
  await checkModel(profile, read)
  const wire = adapter.chat(profile, chat)
  const { ticket } = await post<{ ticket: string }>(
    'reserve',
    { ...args, length: bytes(JSON.stringify(wire.body)) },
    signal,
  )
  const result = adapter.answer(await read(wire))
  const receipt = await post<Receipt>('report', { ticket, input: result.input, output: result.output })
  return { result, ...receipt }
}
