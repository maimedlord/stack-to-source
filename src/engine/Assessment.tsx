import { useState } from 'react'
import {
  ArrowRight,
  Check,
  ChevronDown,
  Cpu,
  Feather,
  Gauge,
  HardDrive,
  MemoryStick,
  Scale,
  ShieldCheck,
} from 'lucide-react'
import { type EngineClient, describeError } from './client'
import { engineOptions, parseLimit, scopes } from './options'
import { type Budget, type Preset, concerns, headroom } from './planning'
import { size } from './Reader'
import { BudgetFields, Preferences } from './Resources'
import type { Status } from './types'

const profiles = [
  ['lightweight', 'Lightweight', 'Leave more room for other apps', Feather],
  ['balanced', 'Balanced', 'Balance speed and memory', Scale],
  ['performance', 'Performance', 'Prioritize indexing speed', Gauge],
] as const
const num = (n: number) => n.toLocaleString()
const mib = (n: number | null) => (n === null ? 'Unknown' : size(n * 1048576))

export function Assessment({
  status,
  client,
  approve,
  cancel,
}: {
  status: Status
  client: EngineClient
  approve: (budget: Budget, acceptWarnings: boolean) => Promise<void>
  cancel: () => void
}) {
  const { survey, options, count, monitor } = status
  const plan = status.assessment!
  const host = monitor.capacity
  const [mode, chooseMode] = useState(client.approval)
  const [remember, toggle] = useState(client.remembered)
  const [preset, choose] = useState<Preset | 'custom'>(client.custom ? 'custom' : plan.recommended)
  const [custom, setCustom] = useState<Budget>({ memory: options.memory, workers: options.workers })
  const [advanced, expand] = useState(client.custom)
  const [pending, work] = useState(false)
  const [error, report] = useState('')
  const budget = preset === 'custom' ? custom : plan.presets[preset]
  const warnings = concerns(host, plan, budget)
  const blocked = monitor.pressure === 'critical'
  const info = [
    ['Files', num(survey.files)],
    ['Application', num(survey.source)],
    ['Dependencies', num(survey.dependencies)],
    [survey.unknown ? 'Known size' : 'Total size', size(survey.bytes)],
    ['Largest source', size(survey.largestSource)],
  ]
  const available = [
    [MemoryStick, 'Memory', mib(host.available), mib(budget.memory) + ' budget'],
    [
      Cpu,
      'CPU threads',
      num(host.threads),
      budget.workers + ' worker' + (budget.workers === 1 ? '' : 's'),
    ],
    [HardDrive, 'Disk space', mib(host.disk), '≈ ' + mib(plan.extraDisk) + ' more'],
  ] as const
  async function start() {
    work(true)
    report('')
    try {
      engineOptions({ ...options, ...budget })
      await client.preferences(mode, remember, budget)
      await approve(budget, !!warnings.length)
    } catch (e) {
      report(describeError(e))
      work(false)
    }
  }
  return (
    <form
      className="eng-review"
      onSubmit={(e) => {
        e.preventDefault()
        void start()
      }}
    >
      <div className="eng-scan-heading">
        <ShieldCheck size={23} />
        <div>
          <h2>Repository assessment</h2>
          <p>
            {status.title} · {scopes[options.scope]} ·{' '}
            {options.persist ? 'Saved index' : 'Private session'}
          </p>
        </div>
      </div>
      <div className="eng-body">
        <div className="eng-overview">
          {info.map(([label, value]) => (
            <div key={label}>
              <small>{label}</small>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p className="eng-summary">
          {num(count.eligible)} in scope ({size(survey.scopedBytes)}) · {num(count.folders)} folders
          {count.protected ? ' · ' + num(count.protected) + ' protected' : ''}
          {count.errors ? ' · ' + num(count.errors) + ' access issues' : ''}
          {survey.unknown > 0 && (
            <small>Sizes for {num(survey.unknown)} excluded or protected files were left unread.</small>
          )}
        </p>
        <fieldset className="eng-profiles" disabled={pending}>
          <legend>Resource preset</legend>
          {profiles.map(([key, label, detail, Icon]) => {
            const b = plan.presets[key]
            return (
              <label key={key} className={preset === key ? 'chosen' : ''}>
                <input
                  type="radio"
                  name="profile"
                  checked={preset === key}
                  onChange={() => {
                    choose(key)
                    report('')
                  }}
                />
                <span>
                  <Icon size={16} />
                  <b>{label}</b>
                  {preset === key && <Check size={14} />}
                </span>
                <small>
                  {mib(b.memory)} · {b.workers} worker{b.workers === 1 ? '' : 's'}
                </small>
                <small>{plan.recommended === key ? <em>Recommended</em> : detail}</small>
              </label>
            )
          })}
        </fieldset>
        <table className="eng-capacity">
          <thead>
            <tr>
              <th>{host.environment} engine</th>
              <th>Available</th>
              <th>Selected plan</th>
            </tr>
          </thead>
          <tbody>
            {available.map(([Icon, title, free, proposed]) => (
              <tr key={title}>
                <th scope="row">
                  <Icon size={14} />
                  {title}
                </th>
                <td>{free}</td>
                <td>{proposed}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <small>
          {host.environment === 'WSL' && 'These limits are for WSL. Windows capacity may differ. '}
          Disk includes temporary space. Allow extra RAM for the browser and runtime.
        </small>
        {plan.ai && (
          <div className="ai-capacity">
            <strong>
              Local AI ·{' '}
              {plan.ai.unknown
                ? 'Memory unknown'
                : plan.ai.additional
                  ? mib(plan.ai.additional) + ' additional reserve'
                  : 'Model already loaded'}
            </strong>
            <span>
              {plan.ai.resident !== null
                ? 'Reported RAM ' + mib(plan.ai.resident) + ' · GPU ' + mib(plan.ai.gpu) + ' · '
                : ''}
              {mib(headroom(host, plan.ai))} available for indexing and other apps
            </span>
            <small>
              {plan.ai.manual
                ? 'Manual reserve. '
                : plan.ai.additional
                  ? 'Estimated from model size. '
                  : ''}
              Actual use varies with context and GPU offload. Capacity is measured on the viewer server.
            </small>
          </div>
        )}
        {blocked ? (
          <p role="alert" className="eng-caution">
            {monitor.reason}. Waiting for capacity to recover.
          </p>
        ) : warnings.length ? (
          <p role="alert" className="eng-caution">
            {warnings.join(' ')}
          </p>
        ) : (
          <div className="eng-fit">
            <Check size={15} />
            The selected plan fits the currently available resources.
          </div>
        )}
        <button
          className="eng-advanced"
          type="button"
          aria-expanded={advanced}
          onClick={() => expand(!advanced)}
        >
          <ChevronDown size={15} />
          Advanced settings
          {preset === 'custom' && (client.remembered ? ' · Remembered budget' : ' · Custom budget')}
        </button>
        {advanced && (
          <div className="eng-custom">
            <BudgetFields
              value={budget}
              set={(change) => {
                setCustom(change)
                choose('custom')
                report('')
              }}
            />
            <small>
              Estimated index size {mib(plan.indexSize)}.
              {plan.previousSize !== null && ' Previous saved index ' + mib(plan.previousSize) + '.'}
              {survey.largestSource > parseLimit(budget.memory) &&
                (options.stream
                  ? ' Larger files will be streamed without full parsing.'
                  : ' Larger files will be skipped.')}
            </small>
          </div>
        )}
        <Preferences
          mode={mode}
          select={chooseMode}
          remember={remember}
          toggle={toggle}
          handle={!!client.config.handle}
        />
      </div>
      {error && (
        <div className="eng-error" role="alert">
          {error}
        </div>
      )}
      <div className="eng-scan-footer">
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <button
          type="button"
          className="text-btn"
          disabled={pending}
          onClick={() => {
            choose(plan.recommended)
            chooseMode('ask')
            toggle(false)
            expand(false)
            report('')
          }}
        >
          Restore defaults
        </button>
        <span className="grow" />
        <button className="btn primary" disabled={pending || blocked} data-first>
          {warnings.length
            ? 'Start anyway'
            : preset === plan.recommended
              ? 'Start with recommended settings'
              : 'Start indexing'}
          <ArrowRight size={15} />
        </button>
      </div>
    </form>
  )
}
