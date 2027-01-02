import { useMemo, useState } from 'react'
import { ArrowLeft, ArrowRight, FileLock2, X } from 'lucide-react'
import { fileID, type Model } from '../model'
import { SourceViewer, type SourceTarget } from '../ui/Source'
import { usePage } from './context'
import type { Entry, Position } from './types'
import { projectMap } from './map'
import { defaultReadSize } from './options'

export function IndexedReader({
  entry,
  model,
  target,
  close,
  locate,
}: {
  entry: Entry
  model?: Model
  target?: SourceTarget
  close: () => void
  locate: (id: string, n: number) => void
}) {
  const start = target?.line ?? (target && model?.items.get(target.id)?.span?.start)
  const [position, setPosition] = useState<Position>(start && entry.lines ? { line: start } : {})
  const [permitted, setPermitted] = useState(entry.tag !== 'protected')
  const [jump, setJump] = useState('')
  const result = usePage(permitted ? entry : undefined, position, true)
  const page = result?.page
  const base = useMemo(
    () =>
      model ||
      projectMap(
        'Reader',
        {
          rows: [entry],
          edges: [],
          symbols: [],
          clipped: false,
          more: false,
          offset: 0,
          pageSize: 1,
          crumbs: [],
        },
        {},
      ),
    [entry, model],
  )
  const id = fileID(entry.path)
  const readerTarget = useMemo(() => ({ id, line: position.line }), [id, position])
  if (!page)
    return (
      <div className="eng-guard">
        <div className="dialog-title">
          <div>
            <h2>{entry.name}</h2>
            <p>
              {entry.path} · {size(entry.bytes)} · {entry.state}
            </p>
          </div>
          <button className="icon-btn" aria-label="Close source" onClick={close}>
            <X size={18} />
          </button>
        </div>
        {!permitted ? (
          <div>
            <p>
              <FileLock2 size={16} /> This file may contain secrets. Opening it sends the requested page
              to the local viewer. It stays out of analysis and the saved index.
            </p>
            <button className="btn" onClick={() => setPermitted(true)}>
              Reveal this file
            </button>
          </div>
        ) : (
          <p role="status">{result?.error || 'Reading source…'}</p>
        )}
      </div>
    )
  const paged = page.bytes > defaultReadSize
  return (
    <SourceViewer
      key={page.start}
      model={base}
      target={readerTarget}
      onClose={close}
      locate={locate}
      page={page}
      controls={
        paged ? (
          <div className="eng-pagination">
            <button
              className="btn"
              disabled={!page.start}
              onClick={() => setPosition({ before: page.start })}
            >
              <ArrowLeft size={14} />
              Previous page
            </button>
            <span>
              {size(page.start)} of {size(page.bytes)}
            </span>
            {entry.lines && (
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  if (Number(jump) > 0 && Number(jump) <= entry.lines!)
                    setPosition({ line: Number(jump) })
                }}
              >
                <input
                  type="number"
                  aria-label="Line number"
                  min={1}
                  max={entry.lines}
                  placeholder="Line"
                  value={jump}
                  onChange={(e) => setJump(e.target.value)}
                />
                <button className="btn">Go</button>
              </form>
            )}
            <button
              className="btn"
              disabled={page.next === null}
              onClick={() => setPosition({ at: page.next! })}
            >
              Next page
              <ArrowRight size={14} />
            </button>
          </div>
        ) : undefined
      }
    />
  )
}
export function size(bytes: number) {
  if (bytes < 0) return 'Size on open'
  if (bytes < 1024) return bytes.toLocaleString() + ' B'
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KiB'
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MiB'
  return (bytes / 1073741824).toFixed(2) + ' GiB'
}
