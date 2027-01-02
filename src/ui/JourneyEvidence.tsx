import { Check, ChevronRight, CircleAlert, Minus, Settings2 } from 'lucide-react'
import {
  type JourneyStatus,
  type Journey,
  type JourneyBranch,
  type Origin,
  type HopKind,
  journeyCounts,
} from '../model'

export const origins: Record<Origin, string> = {
  browser: 'Browser',
  test: 'Test',
  job: 'Background job',
  client: 'API client',
}
export const destinations: Record<JourneyStatus, string> = {
  database: 'To table',
  response: 'Response',
  conditional: 'Conditional',
  partial: 'Partial',
}
export const statusLabel = (branch: JourneyBranch) => {
  const label = branch.when?.missingHandler
    ? 'No matching handler'
    : branch.status === 'database'
      ? 'Source complete'
      : branch.status === 'response'
        ? 'Response verified'
        : 'Partial source path'
  return branch.when ? branch.when.method + ' · ' + label : label
}
export const deploymentLabel = (j: Journey, branch: JourneyBranch) => {
  const deployment = branch.when?.deployment ?? j.deployment
  return deployment === 'configured'
    ? 'Deployment configured'
    : deployment === 'conflict'
      ? 'Deployment conflict'
      : 'Deployment unverified'
}

export function JourneyFilters({
  all,
  visible,
  origin,
  application,
  status,
  onOrigin,
  onApplication,
  onStatus,
}: {
  all: Journey[]
  visible: Journey[]
  origin: string
  application: string
  status: string
  onOrigin: (s: string) => void
  onApplication: (s: string) => void
  onStatus: (s: string) => void
}) {
  const counts = journeyCounts(visible)
  const groups = Object.keys(origins) as Origin[]
  const apps = Array.from(new Set(all.map((j) => j.application))).sort()
  const labels = groups.filter((o) => all.some((j) => j.origin === o))
  return (
    <div className="journey-filters">
      {(labels.length > 1 || apps.length > 1) && (
        <div className="journey-scopes">
          {labels.length > 1 && (
            <select
              aria-label="Journey origin"
              value={origin}
              onChange={(e) => onOrigin(e.target.value)}
            >
              <option value="">All origins</option>
              {labels.map((o) => (
                <option key={o} value={o}>
                  {origins[o]}
                </option>
              ))}
            </select>
          )}
          {apps.length > 1 && (
            <select
              aria-label="Application"
              value={application}
              onChange={(e) => onApplication(e.target.value)}
            >
              <option value="*">All apps</option>
              {apps.map((app) => (
                <option key={app} value={app}>
                  {app || 'Root app'}
                </option>
              ))}
            </select>
          )}
        </div>
      )}
      <div className="journey-results" role="group" aria-label="Filter by source evidence">
        {(['database', 'response', 'conditional', 'partial'] as const)
          .filter((key) => key !== 'conditional' || counts.conditional || status === key)
          .map((key) => (
            <button
              key={key}
              aria-pressed={status === key}
              className={'result-' + key}
              title={
                key === 'database'
                  ? 'Every listed destination is traced through a database operation to its declaration.'
                  : key === 'response'
                    ? 'A response is verified without a database operation.'
                    : key === 'conditional'
                      ? 'The HTTP method depends on input. Check each alternative and any unmatched method.'
                      : 'One or more steps need evidence.'
              }
              onClick={() => onStatus(status === key ? '' : key)}
            >
              <strong>{counts[key] ?? 0}</strong>
              {destinations[key]}
            </button>
          ))}
      </div>
    </div>
  )
}

type Checkpoint = { name: string; step: number; optional?: boolean }
import { useEngine } from '../engine/context'
export function EvidenceSummary({
  journey: j,
  branch: b,
  jump,
  attach,
}: {
  journey: Journey
  branch: JourneyBranch
  jump: (index: number) => void
  attach: () => void
}) {
  const engine = useEngine()
  const index = (kind: HopKind) => b.hops.findIndex((h) => h.kind === kind)
  const req = index('request')
  const browser = j.origin === 'browser'
  const response = index('response') >= 0
  const rows: Checkpoint[] = [
    ...(browser
      ? [
          { name: 'Browser trigger', step: index('event') },
          {
            name: 'Frontend call',
            step: b.hops.findIndex((h, i) => i <= req && (h.kind === 'call' || h.kind === 'request')),
          },
        ]
      : []),
    { name: 'HTTP request', step: req },
    { name: 'Proxy or rewrite', step: index('proxy'), optional: true },
    { name: 'Service startup', step: index('service'), optional: true },
    { name: 'Backend handler', step: index('handler') },
    ...(b.when?.missingHandler
      ? []
      : response
        ? [{ name: 'Response', step: index('response') }]
        : [
            { name: 'Database operation', step: index('sql') },
            { name: 'Table or view', step: index('table') },
          ]),
  ]
  return (
    <details className={'source-evidence ' + b.status}>
      <summary>
        {b.status === 'partial' ? <CircleAlert size={15} /> : <Check size={15} />}
        <span>
          <strong>{statusLabel(b)}</strong>
          <small>{deploymentLabel(j, b)}</small>
        </span>
        <ChevronRight size={14} />
      </summary>
      <div className="evidence-breakdown">
        <p>
          {origins[j.origin]}
          {j.application && ' · ' + j.application} · {j.site.file}:{j.site.line}
        </p>
        {rows.map(({ name, step, optional }) => {
          const unknown = step < 0
          const dynamic = name === 'HTTP request' && j.dynamicRequest
          return (
            <button key={name} disabled={unknown} onClick={() => jump(step)}>
              <span>{name}</span>
              {unknown ? (
                <small className={optional ? 'optional' : 'missing'}>
                  <Minus size={11} />
                  {optional ? 'Unknown' : 'Missing'}
                </small>
              ) : dynamic ? (
                <small className="missing">Dynamic</small>
              ) : (
                <small>
                  <Check size={12} />
                  Source
                </small>
              )}
            </button>
          )
        })}
        {(b.when?.notes ?? j.deploymentNotes).map((note) => (
          <p key={note}>{note}</p>
        ))}
        {b.status === 'response' && <p>This response has no required database step.</p>}
        <p>Static source evidence. Runtime execution and transaction results are unverified.</p>
        {(b.when?.deployment ?? j.deployment) !== 'configured' && !b.gaps.length && (
          <button className="text-btn" onClick={attach}>
            <Settings2 size={13} />
            {engine ? 'Browse indexed configuration' : 'Attach configuration'}
          </button>
        )}
      </div>
    </details>
  )
}
