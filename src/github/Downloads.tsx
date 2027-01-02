import { useEffect, useState } from 'react'
import { ArrowUpRight, FolderArchive, RefreshCw, Trash2, Database, ChevronRight } from 'lucide-react'
import type { Download, Space, Pinned } from './shared'
import { githubLink } from './shared'
import { github, removeDownload } from './client'
import type { Scope } from '../engine/options'
import { size } from '../engine/Reader'
import { describeError } from '../engine/client'
import { Options } from './Review'

export function Downloads({
  select,
  open,
  add,
}: {
  select: (snapshot: Pinned) => void
  open: (row: Download, scope: Scope, persist: boolean) => void
  add: () => void
}) {
  const [rows, set] = useState<Download[]>()
  const [space, measure] = useState<Space>()
  const [error, report] = useState('')
  const [notice, notify] = useState('')
  const [version, refresh] = useState(0)
  const [selection, pick] = useState<{ row: Download; action: 'remove' | 'open' }>()
  const [scope, change] = useState<Scope>('application')
  const [persist, toggle] = useState(false)
  const [busy, wait] = useState('')
  const [updates, update] = useState<Record<string, Pinned>>({})
  useEffect(() => {
    const controller = new AbortController()
    github<{ rows: Download[]; space: Space }>('library', {}, controller.signal)
      .then((data) => {
        set(data.rows)
        measure(data.space)
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(describeError(e))
      })
    return () => controller.abort()
  }, [version])
  function reset() {
    report('')
    notify('')
    pick(undefined)
  }
  async function check(row: Download) {
    reset()
    wait(row.id)
    try {
      const result = await github<Pinned>('updates', { id: row.id })
      update((old) => ({ ...old, [row.id]: result }))
    } catch (e) {
      report(describeError(e))
    } finally {
      wait('')
    }
  }
  async function remove(row: Download, forget = false) {
    report('')
    wait(row.id)
    try {
      await removeDownload(row, forget)
      notify(
        forget
          ? 'Removed the listing and index. The ZIP was left untouched.'
          : 'Deleted the ZIP and its saved index.',
      )
      set((current) => current?.filter((v) => v.id !== row.id))
      pick(undefined)
      refresh((n) => n + 1)
    } catch (e) {
      report(describeError(e))
    } finally {
      wait('')
    }
  }
  if (selection) {
    const { row, action } = selection
    const deleting = action === 'remove'
    return (
      <div className="gh-confirm">
        <h3>{deleting ? 'Delete download?' : 'Reopen download'}</h3>
        <p>
          {row.repo} · {row.sha.slice(0, 10)}
        </p>
        <code>
          {row.folder}/{row.file}
        </code>
        {deleting ? (
          <>
            <p>
              The ZIP ({size(row.bytes)}) and{' '}
              {row.index ? 'its saved index (' + size(row.index) + ')' : 'any associated index'} will be
              removed. Modified files are protected. The repository on GitHub stays unchanged.
            </p>
            <button disabled={!!busy} className="text-btn" onClick={() => void remove(row, true)}>
              Keep the ZIP and remove only the listing and index
            </button>
          </>
        ) : (
          <>
            <p>
              Open this revision offline using the saved ZIP. A copy is unpacked temporarily for
              analysis.
            </p>
            <Options {...{ scope, change, persist, toggle }} temporary={false} />
          </>
        )}
        {error && (
          <div className="gh-alert" role="alert">
            {error}
          </div>
        )}
        <div className="gh-row">
          <button className="btn" disabled={!!busy} onClick={reset}>
            Cancel
          </button>
          <span className="grow" />
          {deleting ? (
            <button
              disabled={!!busy || !!row.problem}
              className="btn danger"
              onClick={() => void remove(row)}
            >
              <Trash2 size={14} />
              {busy ? 'Verifying…' : 'Delete download'}
            </button>
          ) : (
            <button className="btn primary" onClick={() => open(row, scope, persist)}>
              Open snapshot
              <ChevronRight size={14} />
            </button>
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="gh-downloads">
      <div className="gh-row">
        <h3>Downloaded repositories</h3>
        <span className="grow" />
        <button
          className="icon-btn"
          disabled={!!busy}
          title="Refresh downloads"
          aria-label="Refresh downloads"
          onClick={() => {
            reset()
            refresh((n) => n + 1)
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {rows && space && (
        <p>
          {rows.length} saved · {size(rows.reduce((n, r) => n + r.bytes + r.index, 0))} in ZIPs and
          indexes
        </p>
      )}
      {notice && (
        <div role="status" className="gh-notice">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="gh-alert">
          {error}
        </div>
      )}
      {!rows && !error && <p role="status">Loading downloads…</p>}
      {rows && !rows.length && (
        <div className="gh-empty">
          <FolderArchive size={31} />
          <b>No saved downloads</b>
          <p>Keep a ZIP to reopen an exact revision, even offline.</p>
          <button className="btn" onClick={add}>
            Open from GitHub
          </button>
        </div>
      )}
      {rows?.map((row) => {
        const fresh = updates[row.id]
        const same =
          fresh?.sha === row.sha && (row.ref.kind !== 'release' || fresh.ref.value === row.ref.value)
        return (
          <article key={row.id} className="gh-record" aria-label={row.repo}>
            <div className="gh-row">
              <a
                className="gh-external"
                href={githubLink(row)}
                target="_blank"
                rel="noopener noreferrer"
              >
                {row.repo}
                <ArrowUpRight size={14} />
              </a>
              <span className="grow" />
              <span>{row.created.slice(0, 10)}</span>
            </div>
            <div className="gh-revision">
              {row.ref.value} · <code>{row.sha.slice(0, 10)}</code> · {row.count.toLocaleString()} files
            </div>
            <div className="gh-stats">
              <span>
                <FolderArchive size={14} />
                ZIP {size(row.bytes)}
              </span>
              <span>
                <Database size={14} />
                Index {size(row.index)}
              </span>
              {row.busy && <em>In use</em>}
            </div>
            <details>
              <summary>
                {row.location === 'library' ? 'Local library' : 'Selected folder'} · {row.folder}
              </summary>
              <code>{row.file}</code>
              <p>
                {size(row.expanded)} unpacked for analysis
                {row.skipped ? ' · ' + row.skipped + ' links skipped' : ''}
              </p>
            </details>
            {row.busy && (
              <p>
                End the active session from the repository index. If you closed its tab, refresh this
                list after the session expires.
              </p>
            )}
            {row.problem && <p className="gh-alert">{row.problem}</p>}
            {fresh && (
              <div role="status" className="gh-notice gh-row">
                {same ? 'Up to date' : 'Different revision available'} · {fresh.ref.value} ·{' '}
                {fresh.sha.slice(0, 10)}
                {!same && (
                  <button className="text-btn" onClick={() => select(fresh)}>
                    Review download
                    <ChevronRight size={13} />
                  </button>
                )}
              </div>
            )}
            <div className="gh-row gh-record-buttons">
              <button
                disabled={!!busy || !!row.problem || row.busy}
                className="btn"
                onClick={() => {
                  reset()
                  change('application')
                  toggle(row.index > 0)
                  pick({ row, action: 'open' })
                }}
              >
                Reopen
              </button>
              <button
                disabled={!!busy}
                className="text-btn"
                title={
                  row.ref.kind === 'commit'
                    ? 'Compare with the default branch'
                    : row.ref.kind === 'release'
                      ? 'Compare with the latest stable release'
                      : 'Compare with the current branch tip'
                }
                onClick={() => void check(row)}
              >
                <RefreshCw size={13} />
                {busy === row.id ? 'Checking…' : 'Check for updates'}
              </button>
              <span className="grow" />
              <button
                disabled={!!busy || row.busy}
                className="icon-btn"
                title="Delete download"
                aria-label={'Delete ' + row.repo + ' ' + row.sha.slice(0, 10)}
                onClick={() => {
                  reset()
                  pick({ row, action: 'remove' })
                }}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </article>
        )
      })}
    </div>
  )
}
