import { useState } from 'react'
import { RotateCcw, Settings, X } from 'lucide-react'
import { moveTime, seconds, timingControls, timingKeys, type JourneyTiming } from '../map/timing'
import { useTimingPreferences } from './ZoomSpeed'
import { TimingPreview } from './TimingPreview'

function TimingControl({ part }: { part: keyof JourneyTiming }) {
  const { timing, adjust } = useTimingPreferences()
  const { name, min, max, step } = timingControls[part]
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
            aria-label={name + ' seconds'}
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
          <span aria-hidden="true">s</span>
        </div>
      </div>
      <input
        id={id}
        type="range"
        {...attrs}
        value={value}
        aria-valuetext={seconds(timing[part])}
        style={{ backgroundSize: (100 * (timing[part] - min)) / (max - min) + '% 3px' }}
        onChange={(e) => adjust(part, Math.round(e.currentTarget.valueAsNumber * 1000))}
      />
    </div>
  )
}

export function JourneySettings({ close }: { close: () => void }) {
  const { prefs, options, choose, timing, restore, reduced, available } = useTimingPreferences()
  const [restored, setRestored] = useState(false)
  const choices = prefs.custom ? options : [...options, { id: 'custom', name: 'Custom', duration: '' }]
  return (
    <>
      <div className="dialog-title">
        <div>
          <div className="settings-overline">
            <Settings size={13} aria-hidden="true" /> Settings
          </div>
          <h2>Journey timing</h2>
        </div>
        <button className="icon-btn" aria-label="Close" onClick={close}>
          <X size={19} />
        </button>
      </div>
      <div className="timing-content" onChange={() => setRestored(false)}>
        <div className="timing-heading">
          <div className="timing-totals">
            <b>{seconds(moveTime(timing))}</b> move <span>·</span> <b>{seconds(timing.read)}</b> reading
          </div>
          <small>Sample journey</small>
        </div>
        <TimingPreview timing={timing} reduced={reduced} />
        <div className="timing-presets" role="group" aria-label="Timing preset">
          {choices.map(({ id, name, duration }) => (
            <button
              key={id}
              type="button"
              disabled={id === 'custom' && !prefs.custom}
              aria-pressed={prefs.pace === id}
              title={duration ? name + ' · ' + duration : 'Adjust a timing to save a custom preset'}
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
          Hold applies to both files. Pan time is split around the connection. Reading starts on arrival.
        </p>
        {reduced && (
          <p className="timing-note reduced">
            Reduced motion is on. Map moves are instant and the preview steps between views.
          </p>
        )}
      </div>
      <div className="timing-footer">
        <button
          type="button"
          className="text-btn"
          onClick={() => {
            restore()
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
