import { useState } from 'react'
import { Database, FolderOpen, HardDrive, ShieldCheck, X } from 'lucide-react'
import { canPickDirectory, pickDirectory } from '../folders'
import {
  defaults,
  engineOptions,
  parseLimit,
  scopes,
  scopeDetail,
  type EngineOptions,
  type Scope,
} from './options'
import { describeError, type EngineClient } from './client'
import { getApproval, setApproval, type Approval } from './preferences'
import type { Budget } from './planning'
import type { EngineRequest, FolderHandle } from './types'
import { size } from './Reader'

const toggles = [
  [
    'persist',
    'Save index on this computer',
    'Reuse file metadata, names, relationships and journey evidence on the next open. Source bodies stay out of the index.',
  ],
  ['watch', 'Refresh automatically', 'Check for changes every 30 seconds after indexing finishes.'],
  ['stream', 'Stream large files', 'Read oversized files in pages and index their line positions.'],
  [
    'journeys',
    'Find journeys in the background',
    'When off, start journey discovery from the Journeys tab.',
  ],
] as const

export function BudgetFields({ value, set }: { value: Budget; set: (budget: Budget) => void }) {
  return (
    <>
      <div className="eng-fields">
        <label>
          Memory budget (MiB)
          <input
            type="number"
            min={256}
            max={8192}
            value={value.memory || ''}
            required
            onChange={(e) => set({ ...value, memory: Number(e.target.value) })}
          />
        </label>
        <label>
          Analysis workers
          <input
            type="number"
            min={1}
            max={8}
            value={value.workers || ''}
            required
            onChange={(e) => set({ ...value, workers: Number(e.target.value) })}
          />
        </label>
      </div>
      <p>
        Working target for indexing. Allow 128 MiB per worker. Runtime overhead and browser memory are
        separate. Full-file analysis up to {size(parseLimit(value.memory))} per supported file.
      </p>
    </>
  )
}

export function Preferences({
  mode,
  select,
  remember,
  toggle,
  handle,
}: {
  mode: Approval
  select: (mode: Approval) => void
  remember?: boolean
  toggle?: (value: boolean) => void
  handle?: boolean
}) {
  return (
    <div className="eng-preferences">
      <label className="eng-approval">
        <span>When opening a repository</span>
        <select value={mode} onChange={(event) => select(event.target.value as Approval)}>
          <option value="ask">Always ask before indexing</option>
          <option value="auto">Use recommended settings automatically</option>
        </select>
      </label>
      {mode === 'auto' && (
        <small>
          Use a remembered budget when available. You’ll still review uncertain or low resources.
        </small>
      )}
      {toggle && (
        <label className="eng-remember">
          <input type="checkbox" checked={remember} onChange={(e) => toggle(e.target.checked)} />
          <span>
            <b>Remember settings for this repository</b>
            <small>
              Keep the memory budget and worker count in this browser.
              {handle ? ' This also stores a folder handle.' : ''}
            </small>
          </span>
        </label>
      )}
    </div>
  )
}

export function Resources({
  initial,
  client,
  apply,
  launch = false,
  handle = false,
  forget,
}: {
  initial: EngineOptions
  client?: EngineClient
  apply: (options: EngineOptions, mode: Approval) => Promise<void>
  launch?: boolean
  handle?: boolean
  forget?: () => Promise<void>
}) {
  const [value, set] = useState(initial)
  const [mode, select] = useState(getApproval)
  const [remember, toggle] = useState(client?.remembered ?? false)
  const [working, work] = useState(false)
  const [warning, warn] = useState('')
  const [confirm, ask] = useState(false)
  async function run(action: () => Promise<void>) {
    work(true)
    warn('')
    try {
      await action()
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) warn(describeError(e))
    } finally {
      work(false)
    }
  }
  const checks = toggles
    .filter(([key]) => key !== 'watch' || !client?.config.snapshot)
    .map(([key, label, help]) =>
      key === 'persist' && client?.config.snapshot?.saved.location === 'temporary' ? (
        <p key={key}>Temporary downloads use a private index. Download a saved copy to keep an index.</p>
      ) : (
        <label key={key}>
          <input
            type="checkbox"
            checked={value[key]}
            onChange={(e) => set({ ...value, [key]: e.target.checked })}
          />
          <span>
            <b>{label}</b>
            <small>
              {help}
              {key === 'persist' && handle
                ? ' Your browser also remembers a folder handle to match the index.'
                : ''}
            </small>
          </span>
        </label>
      ),
    )
  return (
    <form
      className="eng-resources"
      onSubmit={(e) => {
        e.preventDefault()
        void run(async () => {
          const validated = engineOptions(value)
          if (client) await client.preferences(mode, remember, validated)
          await apply(validated, mode)
        })
      }}
    >
      <fieldset disabled={working}>
        <legend>Analysis scope</legend>
        <div className="eng-scopes">
          {(Object.keys(scopes) as Scope[]).map((k) => (
            <label key={k} className={k === value.scope ? 'chosen' : ''}>
              <input
                type="radio"
                name="scope"
                value={k}
                checked={value.scope === k}
                onChange={() => set({ ...value, scope: k })}
              />
              <span>
                <b>{scopes[k]}</b>
                <small>{scopeDetail[k]}</small>
              </span>
            </label>
          ))}
        </div>
        <p>
          All scopes list the full folder. Protected names require an explicit reveal. Links and binary
          files are metadata only.
        </p>
        {!launch && <BudgetFields value={value} set={(change) => set({ ...value, ...change })} />}
        <div className="eng-checks">
          {launch ? (
            <>
              {checks[0]}
              <details>
                <summary>Streaming, refresh and journeys</summary>
                {checks.slice(1)}
              </details>
            </>
          ) : (
            checks
          )}
        </div>
        <Preferences
          mode={mode}
          select={select}
          remember={remember}
          toggle={client ? toggle : undefined}
          handle={handle}
        />
        {warning && (
          <p className="eng-error" role="alert">
            {warning}
          </p>
        )}
        {!launch && (
          <p>
            Applying settings restarts this session. Private indexes are discarded. Turning off saving
            leaves an existing saved index in place.
          </p>
        )}
        {forget &&
          (confirm ? (
            <div className="eng-actions">
              <span>Permanently clear this saved index?</span>
              <button type="button" className="btn danger" onClick={() => void run(forget)}>
                Clear and restart privately
              </button>
              <button type="button" className="btn" onClick={() => ask(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className="text-btn" onClick={() => ask(true)}>
              Clear saved index…
            </button>
          ))}
        <div className="eng-actions">
          <button
            type="button"
            className="btn"
            onClick={() => {
              set(defaults)
              select('ask')
              toggle(false)
            }}
          >
            Restore defaults
          </button>
          <span className="grow" />
          <button className="btn primary" disabled={launch && !canPickDirectory()}>
            {launch ? <FolderOpen size={15} /> : <Database size={15} />}
            {launch ? 'Choose folder' : 'Apply and restart'}
          </button>
        </div>
      </fieldset>
    </form>
  )
}
export function EngineLaunch({
  open,
  close,
}: {
  open: (req: EngineRequest) => void
  close: () => void
}) {
  const native = canPickDirectory()
  return (
    <>
      <div className="dialog-title">
        <div>
          <h2>Large repository engine</h2>
          <p>Optional · Runs on your local Stack to Source server</p>
        </div>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <X size={18} />
        </button>
      </div>
      <div className="eng-body">
        <div className="eng-notice">
          <ShieldCheck size={19} />
          <span>
            <b>Read-only access</b>
            <small>
              The local server checks folder metadata before reading in-scope files. By default, you
              approve an indexing plan first. No repository code runs.
            </small>
          </span>
        </div>
        {!native && (
          <div className="eng-notice">
            <HardDrive size={18} />
            <span>
              Your browser lacks a read-only directory picker. Use the local command{' '}
              <code>npm start -- --large --repo /path/to/project</code>.
            </span>
          </div>
        )}
        <Resources
          initial={defaults}
          launch
          handle
          apply={async (options, mode) => {
            const handle = (await pickDirectory()) as FolderHandle
            if (
              typeof handle.getDirectoryHandle !== 'function' ||
              typeof handle.getFileHandle !== 'function'
            )
              throw Error('This folder cannot serve on-demand reads. Use the server --large option.')
            setApproval(mode)
            close()
            open({ engine: true, title: handle.name, options, handle })
          }}
        />
      </div>
    </>
  )
}
