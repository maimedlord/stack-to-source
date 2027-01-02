import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  ChevronDown,
  Download,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  HardDrive,
  ShieldCheck,
  Tag,
} from 'lucide-react'
import { canPickDirectory } from '../folders'
import { size } from '../engine/Reader'
import { scopes, scopeDetail, type Scope } from '../engine/options'
import { describeError } from '../engine/client'
import {
  githubLink,
  validateRef,
  type Choice,
  type Location,
  type Preview,
  type Ref,
  type RefKind,
} from './shared'
import { chooseLocation } from './folder'
import { github } from './client'
import { About } from './Browse'

const available = (value: number | null) => (value === null ? 'Unknown' : size(value))
function Revision({ preview: p, select }: { preview: Preview; select: (ref?: Ref) => void }) {
  const [kind, setKind] = useState(p.ref.kind)
  const [value, change] = useState(p.ref.value)
  const [choices, list] = useState<Choice[]>([])
  const [error, fail] = useState('')
  const [page, next] = useState(1)
  const [more, remaining] = useState(false)
  const [loading, wait] = useState(false)
  useEffect(() => {
    if (kind === 'commit') return
    const controller = new AbortController()
    wait(true)
    github<{ rows: Choice[]; more: boolean }>('refs', { repo: p.repo, kind, page }, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return
        list((old) => (page === 1 ? data.rows : [...old, ...data.rows]))
        remaining(data.more)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e))
      })
      .finally(() => {
        if (!controller.signal.aborted) wait(false)
      })
    return () => controller.abort()
  }, [kind, page, p.repo])
  return (
    <form
      className="gh-revisions"
      onSubmit={(e) => {
        e.preventDefault()
        try {
          select(validateRef({ kind, value: value.trim() }))
        } catch (err) {
          fail(describeError(err))
        }
      }}
    >
      <div className="gh-row">
        <label>
          Revision type
          <select
            value={kind}
            onChange={(e) => {
              const type = e.target.value as RefKind
              setKind(type)
              change(type === 'branch' ? p.project.branch : '')
              next(1)
              list([])
              remaining(false)
              fail('')
              wait(false)
            }}
          >
            <option value="branch">Branch</option>
            <option value="release">Release or tag</option>
            <option value="commit">Commit</option>
          </select>
        </label>
        {kind !== 'commit' && (
          <label className="grow">
            {kind === 'branch' ? 'Branches' : 'Releases'}
            <select
              aria-label={kind === 'branch' ? 'Branches' : 'Releases'}
              value={choices.find((v) => v.name === value)?.name ?? ''}
              onChange={(e) => change(e.target.value)}
            >
              <option value="">
                {loading ? 'Loading…' : choices.length ? 'Select or enter below' : 'Enter a name below'}
              </option>
              {choices.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {more && (
          <button
            type="button"
            disabled={loading}
            className="text-btn"
            onClick={() => next((n) => n + 1)}
          >
            Load more
          </button>
        )}
      </div>
      <label>
        {kind === 'branch' ? 'Branch name' : kind === 'release' ? 'Release tag' : 'Commit ID'}
        <input
          required
          maxLength={255}
          value={value}
          autoComplete="off"
          spellCheck={false}
          placeholder={
            kind === 'commit'
              ? 'Commit SHA or short ID'
              : kind === 'branch'
                ? p.project.branch
                : 'v1.0.0'
          }
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {error && (
        <div className="gh-alert" role="alert">
          {error}
        </div>
      )}
      <div className="gh-row">
        <button type="button" className="text-btn" onClick={() => select()}>
          Cancel
        </button>
        <span className="grow" />
        <button className="btn primary" disabled={!value.trim()}>
          Review revision
        </button>
      </div>
    </form>
  )
}
export function Options({
  temporary,
  scope,
  change,
  persist,
  toggle,
}: {
  temporary: boolean
  scope: Scope
  change: (s: Scope) => void
  persist: boolean
  toggle: (b: boolean) => void
}) {
  return (
    <div className="gh-options">
      <label>
        Analysis scope
        <select value={scope} onChange={(e) => change(e.target.value as Scope)}>
          {(Object.keys(scopes) as Scope[]).map((k) => (
            <option key={k} value={k}>
              {scopes[k]}
            </option>
          ))}
        </select>
      </label>
      {temporary ? (
        <small>Temporary session · No saved index</small>
      ) : (
        <label className="gh-check">
          <input type="checkbox" checked={persist} onChange={(e) => toggle(e.target.checked)} />
          Save index for faster reopening
        </label>
      )}
      <small>{scopeDetail[scope]}</small>
    </div>
  )
}
export function Review({
  preview: p,
  back,
  revise,
  start,
}: {
  preview: Preview
  back: () => void
  revise: (ref: Ref) => void
  start: (
    location: Location,
    folder: FileSystemDirectoryHandle | undefined,
    scope: Scope,
    persist: boolean,
  ) => void
}) {
  const [revision, edit] = useState(false)
  const [folder, pick] = useState<FileSystemDirectoryHandle>()
  const [location, choose] = useState<Location>('library')
  const [scope, change] = useState<Scope>('application')
  const [persist, toggle] = useState(false)
  const [error, fail] = useState('')
  const { space } = p
  const Icon = p.ref.kind === 'commit' ? GitCommitHorizontal : p.ref.kind === 'release' ? Tag : GitBranch
  async function browse() {
    try {
      fail('')
      const dir = await chooseLocation()
      pick(dir)
      choose('folder')
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) fail(describeError(e))
    }
  }
  const warning = location === 'library' ? p.libraryBlocked : p.blocked
  return (
    <>
      <div className="gh-body gh-review">
        <About project={p.project} />
        <div className="gh-row gh-ref">
          <span>
            <Icon size={14} />
            {p.ref.value}
          </span>
          <a
            className="gh-external"
            title={p.sha}
            href={githubLink(p)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {p.sha.slice(0, 10)}
            <ArrowUpRight size={13} />
          </a>
          <span className="grow" />
          <button className="text-btn" aria-expanded={revision} onClick={() => edit(!revision)}>
            Change revision
            <ChevronDown size={13} />
          </button>
        </div>
        {revision ? (
          <Revision
            preview={p}
            select={(ref) => {
              if (ref) revise(ref)
              else edit(false)
            }}
          />
        ) : (
          <>
            <div className="gh-sizes">
              <div>
                <span>Estimated ZIP</span>
                <b>{available(p.compressed)}</b>
              </div>
              <div>
                <span>Estimated extracted</span>
                <b>{available(p.expanded)}</b>
              </div>
              <div>
                <span>Files</span>
                <b>{p.count === null ? 'Unknown' : p.count.toLocaleString()}</b>
              </div>
              <div>
                <span>{space.wsl ? 'Free in WSL' : 'Free for analysis'}</span>
                <b>{available(space.temporary)}</b>
              </div>
            </div>
            {p.rough && (
              <small>
                GitHub’s file list is incomplete. These rough estimates use the reported repository size.
              </small>
            )}
            <fieldset className="gh-destination">
              <legend>Save location</legend>
              <label className={location === 'library' ? 'selected' : ''}>
                <input
                  type="radio"
                  name="storage"
                  checked={location === 'library'}
                  onChange={() => choose('library')}
                />
                <span>
                  <b>Local library{space.wsl ? ' in WSL' : ''}</b>
                  <small>
                    {space.library} · {available(space.available)} free
                  </small>
                </span>
                <HardDrive size={17} />
              </label>
              {canPickDirectory() && (
                <div className={location === 'folder' ? 'selected' : ''}>
                  <label>
                    <input
                      type="radio"
                      name="storage"
                      checked={location === 'folder'}
                      onChange={() => {
                        if (folder) choose('folder')
                        else void browse()
                      }}
                    />
                    <span>
                      <b>{folder ? folder.name : 'Folder on this computer'}</b>
                      <small>
                        {folder
                          ? 'Check free space on this drive. You may need to select the folder again.'
                          : 'Choose where to save the ZIP using your browser.'}
                      </small>
                    </span>
                  </label>
                  <button className="btn" onClick={() => void browse()}>
                    <FolderOpen size={14} />
                    Browse…
                  </button>
                </div>
              )}
              <label className={location === 'temporary' ? 'selected' : ''}>
                <input
                  type="radio"
                  name="storage"
                  checked={location === 'temporary'}
                  onChange={() => choose('temporary')}
                />
                <span>
                  <b>Temporary download</b>
                  <small>Remove when this session ends. No ZIP or index is kept.</small>
                </span>
              </label>
            </fieldset>
            {!canPickDirectory() && (
              <small>
                To change the library, start the viewer with <code>--downloads PATH</code>.
              </small>
            )}
            {error && (
              <div role="alert" className="gh-alert">
                {error}
              </div>
            )}
            <Options {...{ scope, change, persist, toggle }} temporary={location === 'temporary'} />
            <p className="gh-note">
              <ShieldCheck size={16} />
              The engine unpacks a read-only copy for local analysis. It never runs downloaded code.
            </p>
          </>
        )}
      </div>
      {!revision && (
        <div className="gh-footer">
          {warning && (
            <div className="gh-alert" role="alert">
              {warning}
            </div>
          )}
          <button className="text-btn" onClick={back}>
            Back
          </button>
          <span className="grow" />
          <button
            className="btn primary"
            disabled={!!warning}
            onClick={() => start(location, folder, scope, location !== 'temporary' && persist)}
          >
            <Download size={15} />
            Download and open
          </button>
        </div>
      )}
    </>
  )
}
