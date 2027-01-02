import { ChevronDown, ChevronRight } from 'lucide-react'
import { EvidenceLink } from '../github/Links'
import { Fragment, useEffect, useState } from 'react'
import type { Link, Model } from '../model'
import { useEngine } from './context'
import { describeError } from './client'
import type { Entry, Page } from './types'

type Row = Entry & { source: string; destination: string }
export function ConnectionEvidence({ model, link }: { model: Model; link: Link }) {
  const engine = useEngine()
  const [offset, change] = useState<number>()
  const [result, setResult] = useState<Page<Row>>()
  const [error, fail] = useState('')
  const client = engine?.client
  const from = model.index?.get(link.from)?.id,
    to = model.index?.get(link.to)?.id
  useEffect(() => {
    if (offset === undefined || !from || !to || !client) return
    let active = true
    fail('')
    setResult(undefined)
    client.request<Page<Row>>('connections', { from, to, kind: link.kind, offset }).then(
      (page) => {
        if (active) setResult(page)
      },
      (e) => {
        if (active) fail(describeError(e))
      },
    )
    return () => {
      active = false
    }
  }, [offset, from, to, link.kind, client])
  if (!engine || !from || !to || link.kind === 'manual') return null
  return (
    <div className="eng-connections">
      <button
        className="text-btn"
        aria-expanded={offset !== undefined}
        onClick={() => change(offset === undefined ? 0 : undefined)}
      >
        {offset === undefined ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
        {offset === undefined ? 'View source references' : 'Hide references'}
      </button>
      {offset !== undefined &&
        (error ? (
          <p>{error}</p>
        ) : !result ? (
          <small>Loading…</small>
        ) : (
          <>
            {result.rows.map((r, i) => (
              <Fragment key={i}>
                <button
                  className="evidence-line"
                  title={r.source + ' → ' + r.destination}
                  onClick={() => engine.read(r, r.line)}
                >
                  <span>{r.match}</span>
                  <small>
                    {r.path}:{r.line}
                  </small>
                  <small>→ {r.destination}</small>
                </button>
                <EvidenceLink path={r.path} line={r.line} />
              </Fragment>
            ))}
            {offset > 0 && (
              <button className="text-btn" onClick={() => change(Math.max(0, offset - 48))}>
                Previous
              </button>
            )}
            {result.more && (
              <button className="text-btn" onClick={() => change(offset + 48)}>
                Next
              </button>
            )}
          </>
        ))}
    </div>
  )
}
