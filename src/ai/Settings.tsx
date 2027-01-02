import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  CircleCheck,
  Cloud,
  Download,
  KeyRound,
  LoaderCircle,
  LockKeyhole,
  Monitor,
  Plus,
  Trash2,
  Upload,
} from 'lucide-react'
import { describeError } from '../engine/client'
import { size } from '../engine/Reader'
import {
  adapters,
  binding,
  keyAllowed,
  location,
  newProfile,
  validateProfile,
  enforce,
  type Profile,
  type Policy,
  type ModelInfo,
  type Kind,
} from './providers'
import {
  memoryFor,
  readPlugin,
  removeProfile,
  saveProfile,
  setPolicy,
  update,
  useAI,
  savedLocally,
  writePlugin,
} from './preferences'
import { key, lock, models, unlocked, usage } from './client'
import { money, type Totals } from './usage'

export function Meter({ total, p }: { total: Totals; p: Profile }) {
  return (
    <div className="ai-meter">
      <b>
        {total.month} UTC · {total.requests.toLocaleString()} requests
      </b>
      <span>
        {total.input.toLocaleString()} input · {total.output.toLocaleString()} output tokens
      </span>
      <span>
        {money(total.cost)} estimated{p.budget > 0 ? ' of ' + money(p.budget) : ''}
        {total.unpriced ? ' · excludes unpriced usage' : ''}
      </span>
      {!!total.estimated && (
        <small>
          {total.estimated} request(s) use conservative estimates, including any interrupted requests.
        </small>
      )}
    </div>
  )
}
const mib = (n: number) => size(n * 1048576)
const blank = () => newProfile('ollama')
export function AISettings({ project, close }: { project: string; close: () => void }) {
  const { config, policy, provider } = useAI(project)
  const [p, set] = useState<Profile>(() => provider ?? blank())
  const [choices, list] = useState<ModelInfo[]>([])
  const [ready, connected] = useState('')
  const [note, notify] = useState('')
  const [error, report] = useState('')
  const [busy, working] = useState('')
  const [confirm, remove] = useState(false)
  const [secret, enter] = useState('')
  const [password, phrase] = useState('')
  const [remember, check] = useState(false)
  const [box, encrypted] = useState<string | undefined>(config.boxes[p.id])
  const [totals, measure] = useState<Totals>()
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  const alive = useRef(true)
  const temporary = useRef<Profile | undefined>(undefined)
  const adapter = adapters[p.kind]
  const existing = config.profiles.find((v) => v.id === p.id)
  const usable = policy !== 'off'
  const remote = !!adapter.cloud
  let current: Profile | undefined
  try {
    current = validateProfile(p, false)
  } catch {
    /* Allow typing incomplete URLs. */
  }
  const canKey = current && keyAllowed(current)
  const locked = !!(current && box && !unlocked(current))
  const memory = current && memoryFor(current)
  function discardTemporary() {
    if (temporary.current) void lock(temporary.current)
    temporary.current = undefined
  }
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      pending.current?.abort()
      discardTemporary()
    }
  }, [])
  useEffect(() => {
    let live = true
    measure(undefined)
    if (existing && config.enabled)
      usage(existing)
        .then((data) => {
          if (live) measure(data)
        })
        .catch(() => {})
    return () => {
      live = false
    }
  }, [existing, config.enabled])
  useEffect(() => {
    pending.current?.abort()
    if (policy === 'off') {
      clearKey()
      encrypted(config.boxes[p.id])
      connected('')
      notify('')
      report('')
    }
  }, [policy])
  function clearKey() {
    discardTemporary()
    enter('')
    phrase('')
    check(false)
    encrypted(undefined)
  }
  function select(next: Profile, message = '') {
    clearKey()
    set(next)
    list([])
    connected('')
    remove(false)
    report('')
    notify(message)
    encrypted(config.boxes[next.id])
  }
  function edit(values: Partial<Profile>) {
    set((v) => ({ ...v, ...values }))
    report('')
    notify('')
    remove(false)
  }
  function network(values: Partial<Profile>) {
    if (values.endpoint) {
      try {
        values.shared = location({ endpoint: values.endpoint }) === 'loopback'
      } catch {
        /* Incomplete URL. */
      }
    }
    edit({ ...values, info: undefined })
    list([])
    connected('')
    clearKey()
  }
  async function work(label: string, fn: (signal: AbortSignal) => Promise<void>) {
    pending.current?.abort()
    const op = new AbortController()
    pending.current = op
    report('')
    notify('')
    working(label)
    try {
      await fn(op.signal)
    } catch (e) {
      if (!op.signal.aborted) report(describeError(e))
    } finally {
      if (pending.current === op) working('')
    }
  }
  async function unlockIfNeeded(profile: Profile) {
    if (!keyAllowed(profile)) return undefined
    if (!secret && !locked) return box
    if (remember && password.length < 12) throw Error('Use a passphrase with at least 12 characters.')
    const result = secret
      ? await key(profile, secret, remember ? password : undefined)
      : await key(profile, undefined, password, box)
    if (!alive.current || pending.current?.signal.aborted) {
      await lock(profile)
      throw Error('Settings closed.')
    }
    if (!existing || binding(existing) !== binding(profile)) temporary.current = profile
    const value = secret ? result : box
    encrypted(value)
    phrase('')
    enter('')
    check(false)
    return value
  }
  async function connect(label: string, find = false) {
    await work(label, async (signal) => {
      connected('')
      list([])
      let next = validateProfile(p, false)
      enforce(next, policy)
      await unlockIfNeeded(next)
      signal.throwIfAborted()
      let rows: ModelInfo[]
      if (find) {
        next = { ...next, endpoint: 'http://127.0.0.1:11434' }
        try {
          rows = await models(next, policy, signal)
        } catch {
          signal.throwIfAborted()
          next = { ...next, endpoint: 'http://127.0.0.1:11435' }
          rows = await models(next, policy, signal)
        }
      } else rows = await models(next, policy, signal)
      signal.throwIfAborted()
      const info = rows.find((i) => i.name === next.model) ?? (rows.length === 1 ? rows[0] : undefined)
      list(rows)
      set({ ...next, info, model: info?.name ?? next.model })
      connected(
        'Connected · ' + rows.length + (rows.length === 1 ? ' model available' : ' models available'),
      )
      if (!rows.length) notify('The server is reachable. Check that a local chat model is installed.')
    })
  }
  async function save() {
    await work('Saving', async (signal) => {
      const next = validateProfile(p)
      enforce(next, policy)
      const vault = await unlockIfNeeded(next)
      signal.throwIfAborted()
      if (remote && !unlocked(next)) throw Error('Enter an API key to enable this provider.')
      if (existing && (binding(existing) !== binding(next) || existing.route !== next.route))
        await lock(existing)
      signal.throwIfAborted()
      saveProfile(next, vault)
      temporary.current = undefined
      set(next)
      notify(
        savedLocally() ? 'Saved and selected.' : 'Browser storage unavailable. Kept for this tab only.',
      )
    })
  }
  async function importFile(file: File) {
    await work('Import', async () => {
      if (file.size > 16384) throw Error('Use a plugin file of 16 KiB or smaller.')
      select(
        readPlugin(await file.text()),
        'Imported for review. Check the endpoint and actions before connecting.',
      )
    })
  }
  function exportFile() {
    try {
      const target = URL.createObjectURL(new Blob([writePlugin(p)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = target
      a.download = 'stack-to-source-provider.json'
      a.click()
      setTimeout(() => URL.revokeObjectURL(target), 1000)
    } catch (e) {
      report(describeError(e))
    }
  }
  return (
    <>
      <div className="ai-settings timing-content">
        <div className="ai-opt">
          <label>
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => {
                pending.current?.abort()
                if (!e.target.checked) {
                  clearKey()
                  for (const v of [...config.profiles, p]) void lock(v)
                  connected('')
                  encrypted(config.boxes[p.id])
                }
                update({ enabled: e.target.checked })
              }}
            />
            <strong>Enable AI</strong>
          </label>
          <label className="ai-policy">
            This repository
            <select
              aria-label="AI access for this repository"
              disabled={!config.enabled}
              value={config.rules[project] ?? 'local'}
              onChange={(e) => {
                pending.current?.abort()
                setPolicy(project, e.target.value as Policy)
                report('')
                connected('')
              }}
            >
              <option value="off">AI off</option>
              <option value="local">Local only</option>
              <option value="review">Allow remote after review</option>
            </select>
          </label>
        </div>
        <p className="ai-fine">
          Every question opens a preview. You decide what leaves the viewer. The assistant can navigate
          the map and cannot change files or run code.
        </p>
        {!usable ? (
          <div className="ai-placeholder">
            <LockKeyhole size={22} />
            <b>AI is off</b>
            <p>
              Choose a local model or bring your own API key. Your map, journeys and indexing work
              without AI.
            </p>
          </div>
        ) : (
          <fieldset disabled={!!busy} className="ai-form">
            <div className="ai-row">
              <label className="grow">
                Saved providers
                <select
                  value={existing ? p.id : ''}
                  onChange={(e) =>
                    select(config.profiles.find((v) => v.id === e.target.value) ?? blank())
                  }
                >
                  <option value="">New provider</option>
                  {config.profiles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} · {v.model}
                      {v.id === config.active ? ' (active)' : ''}
                    </option>
                  ))}
                </select>
              </label>
              <button className="btn" onClick={() => select(blank())}>
                <Plus size={15} />
                Add provider
              </button>
            </div>
            <div className="ai-two">
              <label>
                Provider
                <select
                  aria-label="Provider type"
                  value={p.kind}
                  onChange={(e) => select(newProfile(e.target.value as Kind))}
                >
                  {Object.entries(adapters).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input maxLength={64} value={p.name} onChange={(e) => edit({ name: e.target.value })} />
              </label>
            </div>
            {remote ? (
              <div className="ai-note">
                <Cloud size={16} />
                <span>
                  {adapter.base} · Provider charges may apply.
                  {policy === 'local' ? ' Local-only mode blocks this endpoint.' : ''}
                </span>
              </div>
            ) : (
              <>
                <label>
                  Server address
                  <input
                    type="url"
                    spellCheck={false}
                    value={p.endpoint}
                    onChange={(e) => network({ endpoint: e.target.value })}
                  />
                </label>
                <div className="ai-row">
                  <label className="grow">
                    Connect from
                    <select
                      value={p.route}
                      onChange={(e) => network({ route: e.target.value as Profile['route'] })}
                    >
                      <option value="browser">This browser · loopback</option>
                      <option value="server">Viewer server · Node / WSL</option>
                    </select>
                  </label>
                  {p.kind === 'ollama' && p.route === 'browser' && (
                    <button
                      className="btn"
                      title="Check loopback ports 11434 and 11435"
                      onClick={() => void connect('Finding Ollama', true)}
                    >
                      Find Ollama
                    </button>
                  )}
                </div>
                <p className="ai-hint">
                  {p.route === 'browser'
                    ? 'Keyless local access, including Windows models when the viewer runs in WSL. The server must allow this browser origin.'
                    : 'Use a trusted private IPv4 address for a LAN server. Keys require HTTPS or loopback.'}{' '}
                  {p.kind === 'ollama' && p.route === 'browser'
                    ? 'Find checks ports 11434 and 11435.'
                    : ''}
                </p>
              </>
            )}

            {canKey && (
              <div className="ai-secrets">
                <label>
                  <span>
                    <KeyRound size={14} /> API key{!remote ? ' (optional)' : ''}
                  </span>
                  <input
                    type="password"
                    value={secret}
                    autoComplete="off"
                    maxLength={8192}
                    placeholder={
                      locked
                        ? 'Encrypted key saved'
                        : unlocked(p)
                          ? 'Key available · type to replace'
                          : 'Paste a key for this endpoint'
                    }
                    onChange={(e) => {
                      enter(e.target.value)
                      connected('')
                      report('')
                    }}
                  />
                </label>
                {secret && (
                  <label className="ai-check">
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => check(e.target.checked)}
                    />
                    Save an encrypted key on this computer
                  </label>
                )}
                {(secret ? remember : locked) && (
                  <label>
                    Key passphrase
                    <input
                      type="password"
                      autoComplete="new-password"
                      placeholder="At least 12 characters"
                      maxLength={512}
                      value={password}
                      onChange={(e) => phrase(e.target.value)}
                    />
                  </label>
                )}
                <p className="ai-hint">
                  The local viewer holds unlocked keys in memory for up to eight idle hours. Saved keys
                  require the passphrase after reload. Keys stay out of plugins, exports and AI prompts.
                </p>
                {(box || unlocked(p)) && (
                  <div className="ai-row">
                    <small>{locked ? 'Locked' : box ? 'Encrypted · unlocked' : 'Session key'}</small>
                    {locked ? (
                      <button
                        className="text-btn"
                        onClick={() =>
                          void work('Unlocking', async () => {
                            await unlockIfNeeded(validateProfile(p, false))
                            notify('Key unlocked.')
                          })
                        }
                      >
                        Unlock key
                      </button>
                    ) : (
                      <button
                        className="text-btn"
                        onClick={() =>
                          void work('Locking', async () => {
                            await lock(p)
                            connected('')
                            notify('Key locked.')
                          })
                        }
                      >
                        Lock key
                      </button>
                    )}
                    {box && (
                      <button
                        className="text-btn"
                        onClick={() =>
                          void work('Removing key', async () => {
                            await lock(p)
                            clearKey()
                            connected('')
                            const boxes = { ...config.boxes }
                            delete boxes[p.id]
                            update({ boxes })
                            notify('Encrypted copy removed.')
                          })
                        }
                      >
                        Forget key
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            <div className="ai-row ai-tests">
              <button type="button" className="btn" onClick={() => void connect('Testing connection')}>
                Test connection
              </button>
              <button className="btn" onClick={() => void connect('Discovering models')}>
                Discover models
              </button>
              {ready && (
                <span className="ai-success">
                  <CircleCheck size={14} />
                  {ready}
                </span>
              )}
            </div>
            <div className={choices.length ? 'ai-two' : ''}>
              <label>
                Model ID
                <input
                  spellCheck={false}
                  maxLength={200}
                  placeholder="Enter ID or discover models"
                  value={p.model}
                  onChange={(e) =>
                    edit({ model: e.target.value, info: choices.find((v) => v.name === e.target.value) })
                  }
                />
              </label>
              {!!choices.length && (
                <label>
                  Available models
                  <select
                    value={choices.some((v) => v.name === p.model) ? p.model : ''}
                    onChange={(e) =>
                      edit({
                        model: e.target.value,
                        info: choices.find((v) => v.name === e.target.value),
                      })
                    }
                  >
                    <option value="">Select a chat model</option>
                    {choices.map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name}
                        {v.size ? ' · ' + size(v.size) : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {current && location(current) === 'private' && (
              <p className="ai-warn">
                Use a trusted server. A private network connection sends data to another host and the
                host can forward requests.
              </p>
            )}
            {current && location(current) !== 'public' && (
              <>
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={p.shared}
                    onChange={(e) => edit({ shared: e.target.checked })}
                  />
                  This model shares the viewer computer’s memory
                </label>
                {memory && (
                  <div className="ai-memory">
                    <div className="ai-note">
                      <Monitor size={17} />
                      <b>
                        {memory.unknown
                          ? 'Model size unknown'
                          : memory.additional
                            ? mib(memory.additional) + ' extra for local AI'
                            : 'Model currently loaded'}
                      </b>
                    </div>
                    <p>
                      {p.info?.size ? 'On disk ' + size(p.info.size) + ' · ' : ''}
                      {memory.resident !== null
                        ? 'Loaded RAM ' + mib(memory.resident) + ' · GPU ' + mib(memory.gpu ?? 0) + '. '
                        : ''}
                      {memory.manual
                        ? 'Manual reserve. '
                        : memory.additional
                          ? 'Estimate uses model size plus loading and context overhead. '
                          : ''}
                      Discover models to refresh. The next index assessment uses this reserve.
                    </p>
                    <label>
                      Additional memory (MiB){' '}
                      <input
                        type="number"
                        min={0}
                        max={1048576}
                        value={p.reserve || ''}
                        placeholder="Automatic"
                        onChange={(e) => edit({ reserve: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                )}
              </>
            )}
            <details className="ai-limits">
              <summary>Usage and spending limits</summary>
              <div className="ai-two">
                {(
                  [
                    ['maxOutput', 'Maximum output tokens'],
                    ['budget', 'Monthly limit (USD)'],
                    ['inputRate', 'Input USD per million tokens'],
                    ['outputRate', 'Output USD per million tokens'],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field}>
                    {label}
                    <input
                      type="number"
                      min={field === 'maxOutput' ? 128 : 0}
                      max={field === 'maxOutput' ? 8192 : 100000}
                      step={field === 'maxOutput' ? 1 : 'any'}
                      value={p[field] || ''}
                      placeholder={field === 'budget' ? 'No limit' : 'Unpriced'}
                      onChange={(e) => edit({ [field]: Number(e.target.value) })}
                    />
                  </label>
                ))}
              </div>
              <p className="ai-fine">
                Enter the provider’s current rates. The limit applies per saved provider each UTC month.
                Before sending, the viewer reserves one token per request byte plus overhead and the full
                output limit. Interrupted requests can retain that estimate. Provider invoices may
                differ.
              </p>
              {totals && <Meter total={totals} p={p} />}
            </details>
            <details className="ai-limits" open={p.actions.length > 0}>
              <summary>Provider plugin and actions</summary>
              {p.actions.map((a) => (
                <div className="ai-plugin-action" key={a.label}>
                  <b>{a.label}</b>
                  <p>{a.instruction}</p>
                </div>
              ))}
              <p className="ai-fine">
                A JSON plugin can add a server, model and up to six prompts. Check imported addresses and
                instructions. Exports omit keys, conversations, pricing and project settings.
              </p>
              <div className="ai-row">
                <input
                  hidden
                  ref={picker}
                  type="file"
                  accept=".json,application/json"
                  aria-label="AI plugin file"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) void importFile(f)
                  }}
                />
                <button className="btn" onClick={() => picker.current?.click()}>
                  <Upload size={14} />
                  Import plugin
                </button>
                <button className="btn" onClick={exportFile}>
                  <Download size={14} />
                  Export plugin
                </button>
              </div>
            </details>
          </fieldset>
        )}
      </div>
      {(busy || error || note) && (
        <div className={'ai-msg ' + (error ? 'warn' : '')} role={error ? 'alert' : 'status'}>
          {busy ? (
            <>
              <LoaderCircle size={15} className="ai-spin" />
              {busy}…
            </>
          ) : (
            error || note
          )}
        </div>
      )}
      <div className="ai-bottom">
        {usable &&
          existing &&
          (confirm ? (
            <>
              <button className="text-btn" onClick={() => remove(false)}>
                Cancel
              </button>
              <button
                className="btn danger"
                onClick={() => {
                  void lock(existing)
                  removeProfile(existing.id)
                  select(blank())
                }}
              >
                Confirm removal
              </button>
            </>
          ) : (
            <button
              className="icon-btn"
              disabled={!!busy}
              aria-label="Remove provider"
              title="Remove provider"
              onClick={() => remove(true)}
            >
              <Trash2 size={16} />
            </button>
          ))}
        <span className="grow" />
        <button className="btn" onClick={close}>
          Done
        </button>
        {usable && !confirm && (
          <button className="btn primary" disabled={!!busy} onClick={save}>
            {existing ? <Check size={15} /> : <ChevronRight size={15} />}Save and use
          </button>
        )}
      </div>
    </>
  )
}
