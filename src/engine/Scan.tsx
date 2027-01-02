import {
  Check,
  Circle,
  CircleDot,
  Folder,
  FolderOpen,
  GitBranch,
  Minimize2,
  Pause,
  Play,
} from 'lucide-react'
import { useEngine } from './context'
import './scan.css'
import { scopes } from './options'
import type { Phase, Status } from './types'

const phaseNames: Record<Phase, string> = {
  idle: 'Getting ready',
  inventory: 'Finding files',
  assessment: 'Repository assessment',
  indexing: 'Indexing files',
  linking: 'Linking files',
  analysis: 'Analyzing services',
  journeys: 'Finding journeys',
  mapping: 'Preparing map',
  ready: 'Index ready',
  error: 'Index stopped',
}
const num = (n: number) => n.toLocaleString()
function duration(elapsed: number) {
  const seconds = Math.floor(elapsed / 1000)
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':')
}
export function phase(status: Status) {
  if (status.paused) return 'Paused'
  if (status.active && status.monitor.pressure === 'critical') return 'Paused automatically'
  return phaseNames[status.phase]
}

export function stepProgress(status: Status) {
  const c = status.count
  const step =
    status.phase === 'indexing'
      ? { done: c.processed + c.oversized, total: c.eligible, unit: 'files' }
      : status.step
  if (!step?.total || !status.active) return
  return { ...step, percent: Math.min(100, Math.floor((step.done * 100) / step.total)) }
}

function Bar({ status }: { status: Status }) {
  const step = stepProgress(status)
  return (
    <div
      className="eng-track"
      role="progressbar"
      aria-label={phaseNames[status.phase]}
      aria-valuenow={step?.percent}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {step ? <span style={{ width: step.percent + '%' }} /> : <span className="eng-sweep" />}
    </div>
  )
}

function Discovery({ status }: { status: Status }) {
  const { survey, title, count, elapsed } = status
  return (
    <>
      <div className="eng-finding">
        <div className="eng-tree" aria-hidden="true">
          <div>
            <FolderOpen size={18} />
            <b>{title}</b>
          </div>
          {survey.branches.map((name, i) => (
            <div className="eng-sprout" style={{ animationDelay: i * 85 + 'ms' }} key={name}>
              <Folder size={15} />
              <span>{name}</span>
            </div>
          ))}
          {!survey.branches.length && (
            <div className="eng-sprout">
              <span>Scanning folder…</span>
            </div>
          )}
        </div>
        <div className="eng-speed">
          <strong>{num(count.discovered)}</strong>
          <span>Files found</span>
          <div>
            <b>{num(count.folders)}</b> folders
          </div>
          <div>
            <b>{elapsed >= 500 ? num(Math.round((count.discovered * 1000) / elapsed)) : '—'}</b>{' '}
            files/second
          </div>
        </div>
      </div>
      <div className="eng-visiting">
        <FolderOpen size={15} />
        <span title={survey.path || title}>{survey.path || title}</span>
        <time>{duration(elapsed)}</time>
      </div>
      <Bar status={status} />
      <p>Checking folder metadata. The total file count will be known when discovery finishes.</p>
    </>
  )
}

export function PressureNote({ status }: { status: Status }) {
  const { monitor } = status
  const last = monitor.events.at(-1)
  return (
    last && (
      <p role="status" className={monitor.pressure === 'normal' ? 'eng-recovered' : 'eng-caution'}>
        {last.message}
        {status.paused && ' Manual pause is still on.'}
      </p>
    )
  )
}

function Timeline({ status }: { status: Status }) {
  const phases: Phase[] = [
    'inventory',
    'assessment',
    'indexing',
    'linking',
    status.discovering ? 'journeys' : 'analysis',
    'mapping',
  ]
  const current = phases.indexOf(status.phase)
  const step = stepProgress(status)
  const labels: Partial<Record<Phase, string>> = {
    assessment: 'Assessing resources',
    inventory: 'Discovering files',
  }
  return (
    <>
      <ol className="eng-steps">
        {phases.map((p, i) => {
          const Icon = i < current ? Check : i === current ? CircleDot : Circle
          return (
            <li
              key={p}
              className={i < current ? 'done' : i === current ? 'now' : ''}
              aria-current={i === current ? 'step' : undefined}
            >
              <Icon size={16} />
              <span>{labels[p] || phaseNames[p]}</span>
              <small>
                {i < current
                  ? 'Complete'
                  : i === current
                    ? step
                      ? step.percent + '%'
                      : 'In progress'
                    : ''}
              </small>
            </li>
          )
        })}
      </ol>
      <Bar status={status} />
      <div className="eng-visiting">
        <span>
          {step ? num(step.done) + ' of ' + num(step.total) + ' ' + step.unit : phaseNames[status.phase]}
        </span>
        <time>{duration(status.elapsed)}</time>
      </div>
      <div className="eng-live">
        <span>
          Server RAM <b>{num(status.memory)} MiB</b>
        </span>
        <span>
          Index budget <b>{num(status.options.memory)} MiB</b>
        </span>
        <span>
          Busy workers{' '}
          <b>
            {status.running} / {status.phase === 'indexing' ? status.monitor.workers : 1}
          </b>
        </span>
      </div>
    </>
  )
}

export function ScanControls({ cancel, minimize }: { cancel: () => void; minimize?: () => void }) {
  const { status, action } = useEngine()!
  return (
    <div className="eng-scan-footer">
      <button className="btn" onClick={cancel}>
        Cancel
      </button>
      <span className="grow" />
      <button className="btn" onClick={() => action('pause', { paused: !status.paused })}>
        {status.paused ? <Play size={15} /> : <Pause size={15} />}
        {status.paused ? 'Resume' : 'Pause'}
      </button>
      {minimize && (
        <button className="btn primary" onClick={minimize}>
          <Minimize2 size={15} />
          Minimize
        </button>
      )}
    </div>
  )
}

export function Scan({ cancel, minimize }: { cancel: () => void; minimize?: () => void }) {
  const { status } = useEngine()!
  return (
    <div className="eng-scanning" data-still={status.paused || status.monitor.pressure === 'critical'}>
      <div className="eng-scan-heading">
        <GitBranch size={23} />
        <div>
          <h2 aria-live="polite">{phase(status)}</h2>
          <p>
            {status.title} · {scopes[status.options.scope]} ·{' '}
            {status.options.persist ? 'Saved index' : 'Private session'}
          </p>
        </div>
      </div>
      <div className="eng-body">
        {status.phase === 'inventory' ? <Discovery status={status} /> : <Timeline status={status} />}
        <PressureNote status={status} />
        {minimize && (
          <small>
            Minimize to explore the map as results arrive. Select the progress indicator to return.
          </small>
        )}
      </div>
      <ScanControls cancel={cancel} minimize={minimize} />
    </div>
  )
}
