import { useState } from 'react'
import { RotateCcw, Settings, X, ChevronDown, Palette, Timer } from 'lucide-react'
import { AppearanceSettings } from './AppearanceSettings'
import { seconds, timingControls, timingKeys, type JourneyTiming } from '../map/timing'
import { GuidedMotionControl, useTimingPreferences } from './ZoomSpeed'
import { TimingPreview } from './TimingPreview'

function TimingControl({ part }: { part: keyof JourneyTiming }) {
  const { timing, adjust } = useTimingPreferences()
  const { name, min, max, step } = timingControls[part]
  const perLevel = part === 'zoomOut' || part === 'zoomIn'
  const value = timing[part] / 1000
  const [draft, setDraft] = useState<string>()
  const attrs = { min: min / 1000, max: max / 1000, step: step / 1000 }
  const id = 'timing-' + part
  return (
    <div className="timing-field">
      <div>
        <label htmlFor={id}>{name}</label>
        <div className="timing-number">
          <input
            type="number"
            inputMode="decimal"
            {...attrs}
            aria-label={name + (perLevel ? ' seconds per level' : ' seconds')}
            value={draft ?? String(value)}
            onChange={(e) => {
              setDraft(e.currentTarget.value)
              if (e.currentTarget.validity.valid && Number.isFinite(e.currentTarget.valueAsNumber))
                adjust(part, Math.round(e.currentTarget.valueAsNumber * 1000))
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            onBlur={(e) => {
              const raw = e.currentTarget.valueAsNumber
              if (Number.isFinite(raw)) {
                const next = Math.min(max, Math.max(min, Math.round((raw * 1000) / step) * step))
                if (next !== timing[part]) adjust(part, next)
              }
              setDraft(undefined)
            }}
          />
          <span aria-hidden="true">{perLevel ? 's/level' : 's'}</span>
        </div>
      </div>
      <input
        id={id}
        type="range"
        {...attrs}
        value={value}
        aria-valuetext={seconds(timing[part]) + (perLevel ? ' per level' : '')}
        style={{ backgroundSize: (100 * (timing[part] - min)) / (max - min) + '% 3px' }}
        onChange={(e) => adjust(part, Math.round(e.currentTarget.valueAsNumber * 1000))}
      />
    </div>
  )
}

type Props = { close: () => void }
import { useEngine } from '../engine/context'
import { AISettings } from '../ai/Settings'
import { Sparkles } from 'lucide-react'
export function SettingsDialog({
  close,
  project,
  initialAI = false,
}: Props & { project: string; initialAI?: boolean }) {
  const [ai, setAI] = useState(initialAI)
  const engine = useEngine()
  const [appearance, setAppearance] = useState(false)
  return (
    <>
      <div className="dialog-title">
        <div>
          <div className="settings-overline">
            <Settings size={13} aria-hidden="true" /> Settings
          </div>
          <h2>{ai ? 'AI providers' : appearance ? 'Appearance' : 'Journey timing'}</h2>
        </div>
        <button
          type="button"
          className="btn settings-section"
          onClick={() => {
            if (ai) {
              setAI(false)
              setAppearance(false)
            } else setAppearance(!appearance)
          }}
        >
          {appearance || ai ? (
            <Timer size={15} aria-hidden="true" />
          ) : (
            <Palette size={15} aria-hidden="true" />
          )}
          {appearance || ai ? 'Journey timing' : 'Appearance'}
        </button>
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {!ai && !import.meta.env.DEV && (
        <div className="ai-settings-nav">
          <button className="text-btn" onClick={() => setAI(true)}>
            <Sparkles size={14} />
            AI providers
          </button>
        </div>
      )}
      {engine && !ai && (
        <button
          className="text-btn eng-launch-settings"
          onClick={() => {
            close()
            engine.open('resources')
          }}
        >
          Large repository settings
        </button>
      )}
      {ai ? (
        <AISettings project={project} close={close} />
      ) : appearance ? (
        <AppearanceSettings close={close} />
      ) : (
        <JourneySettings close={close} />
      )}
    </>
  )
}

function JourneySettings({ close }: Props) {
  const { prefs, options, choose, timing, restore, reduced, available } = useTimingPreferences()
  const [restored, setRestored] = useState(false)
  const [levels, setLevels] = useState(1)
  const choices = prefs.custom ? options : [...options, { id: 'custom', name: 'Custom', rate: '' }]
  return (
    <>
      <div className="timing-content" onChange={() => setRestored(false)}>
        <GuidedMotionControl settings />
        <div className="timing-heading">
          <label className="timing-depth">
            Preview
            <span>
              <select
                aria-label="Preview depth"
                value={levels}
                onChange={(e) => setLevels(Number(e.currentTarget.value))}
              >
                {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'level' : 'levels'} each way
                  </option>
                ))}
              </select>
              <ChevronDown size={13} aria-hidden="true" />
            </span>
          </label>
          <div className="timing-totals">
            <b>{seconds(timing.zoomOut * levels)}</b> out <span>·</span>{' '}
            <b>{seconds(timing.zoomIn * levels)}</b> in
          </div>
        </div>
        <TimingPreview key={levels} timing={timing} reduced={reduced} levels={levels} />
        <div className="timing-presets" role="group" aria-label="Timing preset">
          {choices.map(({ id, name, rate }) => (
            <button
              key={id}
              type="button"
              disabled={id === 'custom' && !prefs.custom}
              aria-pressed={prefs.pace === id}
              title={rate ? name + ' · ' + rate : 'Adjust a timing to save a custom preset'}
              onClick={() => {
                choose(id, true)
                setRestored(false)
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div className="timing-grid">
          {timingKeys.map((key) => (
            <TimingControl key={key} part={key} />
          ))}
        </div>
        <p className="timing-note">
          One level doubles or halves magnification. Choose a longer time for a slower zoom.
        </p>
      </div>
      <div className="timing-footer">
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            restore()
            setLevels(1)
            setRestored(true)
          }}
        >
          <RotateCcw size={14} aria-hidden="true" /> Restore defaults
        </button>
        <small role="status" className={available ? '' : 'local-only'}>
          {!available
            ? 'Storage unavailable. Changes last for this tab.'
            : restored
              ? 'Default timings restored'
              : 'Saved automatically in this browser'}
        </small>
        <button type="button" className="btn" onClick={close}>
          Done
        </button>
      </div>
    </>
  )
}
