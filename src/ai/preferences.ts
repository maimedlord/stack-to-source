import { useSyncExternalStore } from 'react'
import {
  adapters,
  checkActions,
  enforce,
  location,
  newProfile,
  object,
  validateProfile,
  type Policy,
  type Profile,
  type Kind,
} from './providers'
import { lock } from './client'
import type { AIReserve } from '../engine/planning'
const storage = 'stack-to-source.ai.v1'
type Config = {
  enabled: boolean
  profiles: Profile[]
  active: string
  rules: Record<string, Policy>
  boxes: Record<string, string>
}
const defaults = (): Config => ({ enabled: false, profiles: [], active: '', rules: {}, boxes: {} })
const subscribers = new Set<() => void>()
let persistent = true
function load(): Config {
  try {
    const raw = object(JSON.parse(localStorage.getItem(storage) ?? 'null'))
    const profiles = Array.isArray(raw.profiles)
      ? raw.profiles.slice(0, 32).map((p) => validateProfile(p))
      : []
    const boxes: Record<string, string> = {}
    for (const p of profiles) {
      const box = object(raw.boxes)[p.id]
      if (typeof box === 'string' && box.length < 12000) boxes[p.id] = box
    }
    const rules = Object.fromEntries(
      Object.entries(object(raw.rules)).filter(
        ([k, v]) =>
          /^r[a-z0-9-]{1,55}$/.test(k) &&
          ['off', 'local', 'review'].includes(String(v)) &&
          typeof v === 'string',
      ),
    ) as Config['rules']
    return {
      enabled: raw.enabled === true,
      profiles,
      boxes,
      active: profiles.find((p) => p.id === raw.active)?.id ?? '',
      rules,
    }
  } catch {
    persistent = false
    return defaults()
  }
}
let state: Config | undefined
export const configuration = () => (state ??= load())
export const savedLocally = () => persistent
function emit() {
  for (const fn of subscribers) fn()
}
function subscribe(fn: () => void) {
  subscribers.add(fn)
  return () => {
    subscribers.delete(fn)
  }
}
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === storage || !e.key) {
      const previous = state
      const next = load()
      state = next
      for (const p of previous?.profiles ?? []) {
        const current = next.profiles.find((v) => v.id === p.id)
        if (
          !next.enabled ||
          !current ||
          current.endpoint !== p.endpoint ||
          current.kind !== p.kind ||
          current.route !== p.route ||
          previous?.boxes[p.id] !== next.boxes[p.id]
        )
          void lock(p)
      }
      emit()
    }
  })
export function update(patch: Partial<Config>) {
  state = { ...configuration(), ...patch }
  try {
    localStorage.setItem(storage, JSON.stringify(state))
    persistent = true
  } catch {
    persistent = false
  }
  emit()
}
export const active = (c: Config) => c.profiles.find((p) => p.id === c.active)
export const access = (c: Config, id: string): Policy => (c.enabled ? (c.rules[id] ?? 'local') : 'off')
export function useAI(id: string) {
  const config = useSyncExternalStore(subscribe, configuration)
  return { config, provider: active(config), policy: access(config, id) }
}
// Keep project names, file paths and source out of the preference record.
// This is a preference key only. Each send still requires a separate review.
export function repoKey(input: string) {
  let a = 5381,
    b = 9781
  for (const c of input) {
    a = Math.imul(a, 33) ^ c.charCodeAt(0)
    b = Math.imul(b, 65599) + c.charCodeAt(0)
  }
  return 'r' + (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36)
}
export function setPolicy(id: string, policy: Policy) {
  update({ rules: { ...configuration().rules, [id]: policy } })
}
export function saveProfile(raw: Profile, box?: string) {
  const profile = validateProfile(raw),
    s = configuration()
  if (!s.profiles.some((p) => p.id === profile.id) && s.profiles.length >= 32)
    throw Error('Remove a provider before adding another.')
  const boxes = { ...s.boxes }
  if (box) boxes[profile.id] = box
  else delete boxes[profile.id]
  const profiles = s.profiles.filter((p) => p.id !== profile.id)
  update({ profiles: [profile, ...profiles], active: profile.id, boxes })
}
export function removeProfile(id: string) {
  const s = configuration(),
    profiles = s.profiles.filter((p) => p.id !== id),
    boxes = { ...s.boxes }
  delete boxes[id]
  update({ profiles, boxes, active: id === s.active ? (profiles[0]?.id ?? '') : s.active })
}
export function memoryFor(p: Profile, now = Date.now()): AIReserve | undefined {
  if (!p.shared || adapters[p.kind].cloud || location(p) === 'public') return
  const mb = (n: number) => Math.ceil(n / 1048576)
  const info = p.info?.name === p.model ? p.info : undefined
  const fresh = !!info?.observed && now >= info.observed && now - info.observed < 60000
  const resident = fresh && info.ram !== undefined ? mb(info.ram) : null
  const gpu = fresh && info.vram !== undefined ? mb(info.vram) : null
  const estimate = p.reserve || (info?.size ? Math.ceil(mb(info.size) * 1.2) + 512 : 0)
  const additional = p.reserve || resident === null ? estimate : 0
  return { additional, resident, gpu, unknown: !estimate && resident === null, manual: !!p.reserve }
}
export function aiAllowance(id: string) {
  const c = configuration(),
    p = active(c)
  if (!p) return
  try {
    enforce(p, access(c, id))
    return memoryFor(p)
  } catch {
    return
  }
}

const pluginFields = ['version', 'adapter', 'name', 'baseURL', 'model', 'actions']
export function readPlugin(text: string) {
  if (new TextEncoder().encode(text).length > 16384) throw Error('AI plugins must be 16 KiB or smaller.')
  const data = object(JSON.parse(text))
  if (
    data.version !== 1 ||
    typeof data.adapter !== 'string' ||
    !Object.hasOwn(adapters, data.adapter) ||
    Object.keys(data).some((k) => !pluginFields.includes(k))
  )
    throw Error(
      'Use a version 1 Stack to Source AI plugin with a supported adapter. Scripts and keys are not accepted.',
    )
  for (const field of ['name', 'baseURL', 'model'])
    if (field in data && typeof data[field] !== 'string')
      throw Error('Plugin names, URLs and model IDs must be text.')
  const p = newProfile(data.adapter as Kind)
  if (typeof data.name === 'string') p.name = data.name
  if (typeof data.baseURL === 'string') p.endpoint = data.baseURL
  if (typeof data.model === 'string') p.model = data.model
  p.actions = checkActions(data.actions ?? [])
  if (p.route === 'browser' && !/^http:\/\/(?:127\.0\.0\.1|localhost):/.test(p.endpoint))
    p.route = 'server'
  const result = validateProfile(p, false)
  result.shared = location(result) === 'loopback'
  return result
}
export function writePlugin(profile: Profile) {
  const p = validateProfile(profile, false)
  const json = JSON.stringify(
    {
      version: 1,
      adapter: p.kind,
      name: p.name,
      baseURL: p.endpoint,
      model: p.model,
      actions: p.actions,
    },
    null,
    2,
  )
  if (new TextEncoder().encode(json).length > 16384)
    throw Error('Shorten the prompts to keep this plugin within 16 KiB.')
  return json
}
