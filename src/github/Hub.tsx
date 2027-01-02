import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Check,
  FolderArchive,
  GitBranch,
  Link2,
  LoaderCircle,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import { describeError } from '../engine/client'
import { defaults, type Scope } from '../engine/options'
import { size } from '../engine/Reader'
import type { EngineRequest } from '../engine/types'
import { github, openDownload, type Transfer } from './client'
import { Browse, emptySearch, type Browsing } from './Browse'
import { Review } from './Review'
import { Downloads } from './Downloads'
import { GitHubMark } from './Links'
import { parseAddress, type Preview, type Ref } from './shared'

type Tab = 'address' | 'browse' | 'downloads'
const tabs = [
  ['address', 'Open from GitHub', Link2],
  ['browse', 'Browse GitHub', Search],
  ['downloads', 'Downloads', FolderArchive],
] as const

function Progress({ progress, cancel }: { progress?: Transfer; cancel: () => void }) {
  if (!progress)
    return (
      <div className="gh-empty">
        <LoaderCircle className="gh-spinner" size={24} />
        <span role="status">Preparing download…</span>
        <button onClick={cancel} className="btn">
          Cancel
        </button>
      </div>
    )
  const { state: j, location, written, repo, reopening } = progress
  const saving = ['saving', 'folder'].includes(j.phase)
  const stages = [
    reopening ? 'Verifying saved ZIP' : 'Downloading repository',
    'Extracting files',
    ...(location === 'temporary' || reopening ? [] : ['Saving ZIP']),
    'Discovering files',
    'Assessing resources',
    'Building map',
  ]
  const stage = saving ? 2 : j.phase === 'extracting' ? 1 : j.phase === 'ready' ? stages.length - 3 : 0
  const total = stage === 1 ? j.entries : saving ? j.saved?.bytes : j.total
  const done = stage === 1 ? j.processed : saving ? (written ?? 0) : j.received
  const percent =
    total && (!saving || written !== undefined)
      ? Math.min(100, Math.floor((100 * done) / total))
      : undefined
  return (
    <>
      <div className="gh-body gh-progress">
        <div className="gh-row">
          <span className="gh-motion">
            <GitBranch size={22} />
          </span>
          <div>
            <h3 aria-live="polite">{stages[stage]}</h3>
            <span>{repo}</span>
          </div>
          <span className="grow" />
          <strong>{percent !== undefined ? percent + '%' : ''}</strong>
        </div>
        <div
          className="eng-track"
          role="progressbar"
          aria-label={stages[stage]}
          aria-valuenow={percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {percent === undefined ? (
            <span className="eng-sweep" />
          ) : (
            <span style={{ width: percent + '%' }} />
          )}
        </div>
        <p>
          {stage === 1
            ? done.toLocaleString() + ' of ' + j.entries.toLocaleString() + ' entries · ' + size(j.bytes)
            : saving && written === undefined
              ? 'Saving the verified archive…'
              : size(done) + (total ? ' of ' + size(total) : ' received')}
        </p>
        <ol>
          {stages.map((label, i) => (
            <li key={label} className={i < stage ? 'done' : i === stage ? 'now' : ''}>
              {i < stage ? <Check size={14} /> : <span>{i + 1}</span>}
              {label}
            </li>
          ))}
        </ol>
      </div>
      <div className="gh-footer">
        <button className="btn" onClick={cancel}>
          Cancel download
        </button>
      </div>
    </>
  )
}

export function Hub({ close, open }: { close: () => void; open: (request: EngineRequest) => void }) {
  const [tab, change] = useState<Tab>('address')
  const [address, enter] = useState('')
  const [query, setQuery] = useState<Browsing>({ query: emptySearch })
  const [preview, review] = useState<Preview>()
  const [loading, wait] = useState<'preview' | 'transfer'>()
  const [progress, show] = useState<Transfer>()
  const [error, report] = useState('')
  const [lifetime] = useState(() => new AbortController())
  const pending = useRef<AbortController | undefined>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(
    () => () => {
      lifetime.abort()
      pending.current?.abort()
    },
    [lifetime],
  )
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
  }, [tab, preview, query.result, loading])
  function cancel() {
    pending.current?.abort()
    pending.current = undefined
    wait(undefined)
    show(undefined)
    report('')
  }
  function go(target: Tab) {
    cancel()
    review(undefined)
    change(target)
  }
  function start(mode: 'preview' | 'transfer') {
    cancel()
    wait(mode)
    pending.current = new AbortController()
    return pending.current.signal
  }
  async function inspect(input: string, ref?: Ref) {
    const signal = start('preview')
    try {
      const parsed = parseAddress(input)
      const path = ref?.kind === 'branch' ? 'tree' : ref?.kind === 'release' ? 'releases/tag' : 'commit'
      enter(
        ref
          ? 'https://github.com/' +
              parsed.repo +
              '/' +
              path +
              '/' +
              ref.value.split('/').map(encodeURIComponent).join('/')
          : input,
      )
      const p = await github<Preview>(
        'inspect',
        { address: parsed.repo, ref: ref ?? parsed.ref },
        signal,
      )
      if (!signal.aborted) review(p)
    } catch (e) {
      if (!signal.aborted) {
        review(undefined)
        if (ref) change('address')
        report(describeError(e))
      }
    } finally {
      if (!signal.aborted) wait(undefined)
    }
  }
  async function run(op: Parameters<typeof openDownload>[0], scope: Scope, persist: boolean) {
    const signal = start('transfer')
    try {
      const snapshot = await openDownload(op, signal, show)
      if (signal.aborted) return
      const { saved } = snapshot
      pending.current = undefined
      close()
      open({
        engine: true,
        title: saved.repo,
        snapshot,
        repositoryId: saved.repositoryId,
        options: { ...defaults, scope, persist },
      })
    } catch (e) {
      if (!signal.aborted) {
        if (!(e instanceof DOMException && e.name === 'AbortError')) report(describeError(e))
        wait(undefined)
        show(undefined)
      }
    }
  }
  const busy = loading === 'transfer'
  return (
    <div className="gh-hub">
      <div className="dialog-title">
        <div className="gh-heading">
          <GitHubMark size={25} />
          <h2>GitHub</h2>
          <span>Public repositories</span>
        </div>
        <button className="icon-btn" aria-label="Close GitHub" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {!busy && (
        <nav aria-label="GitHub sections">
          {tabs.map(([key, label, Icon]) => (
            <button key={key} aria-pressed={key === tab} onClick={() => go(key)}>
              <Icon size={15} />
              {label}
            </button>
          ))}
        </nav>
      )}
      {error && (
        <div className="gh-alert gh-top-error" role="alert">
          {error}
        </div>
      )}
      {loading === 'preview' ? (
        <div className="gh-empty">
          <LoaderCircle size={24} className="gh-spinner" />
          <span role="status">Checking revision and estimating sizes…</span>
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
        </div>
      ) : busy ? (
        <Progress progress={progress} cancel={cancel} />
      ) : preview ? (
        <Review
          key={preview.token}
          preview={preview}
          back={() => go(tab)}
          revise={(ref) => void inspect(preview.repo, ref)}
          start={(location, folder, scope, persist) =>
            void run({ preview, location, folder }, scope, persist)
          }
        />
      ) : (
        <div className="gh-body" ref={scroll}>
          {tab === 'address' && (
            <>
              <form
                className="gh-address"
                onSubmit={(e) => {
                  e.preventDefault()
                  void inspect(address)
                }}
              >
                <label htmlFor="gh-address">Repository URL or owner/repository</label>
                <div className="gh-entry">
                  <div className="gh-input">
                    <Link2 size={17} />
                    <input
                      id="gh-address"
                      data-first
                      type="text"
                      required
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={700}
                      placeholder="https://github.com/owner/repository"
                      value={address}
                      onChange={(e) => {
                        enter(e.target.value)
                        report('')
                      }}
                    />
                  </div>
                  <button type="submit" className="btn primary" disabled={!address.trim()}>
                    Preview
                    <ArrowRight size={15} />
                  </button>
                </div>
                <p>Start with the default branch or paste a branch, release or commit link.</p>
              </form>
              <button className="gh-example" onClick={() => void inspect('maimedlord/stack-to-source')}>
                <GitBranch size={17} />
                <span>
                  <b>Try Stack to Source</b>
                  <small>maimedlord/stack-to-source</small>
                </span>
                <span className="grow" />
                <ArrowRight size={15} />
              </button>
              <p className="gh-note">
                <ShieldCheck size={16} />
                GitHub receives your repository request. Indexing runs locally. No sign-in or code
                execution. Optional AI requests have a separate review.
              </p>
            </>
          )}
          {tab === 'browse' && (
            <Browse
              view={query}
              set={setQuery}
              signal={lifetime.signal}
              choose={(name) => void inspect(name)}
            />
          )}
          {tab === 'downloads' && (
            <Downloads
              add={() => go('address')}
              select={(v) => void inspect(v.repo, v.ref)}
              open={(record, scope, persist) => void run({ record }, scope, persist)}
            />
          )}
        </div>
      )}
    </div>
  )
}
