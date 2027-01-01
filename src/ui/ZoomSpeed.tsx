import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Gauge, ChevronDown } from 'lucide-react'
import {
  presets,
  seconds,
  validDuration,
  type Pace,
  type JourneyTiming,
  type Preset,
  type Travel,
} from '../map/timing'
import {
  currentTiming,
  defaults,
  loadTimings,
  storeTimings,
  type TimingPreferences,
} from './timingPreferences'

const names: Record<Pace, string> = {
  default: 'Default',
  instant: 'Instant',
  fast: 'Fast',
  normal: 'Normal',
  slow: 'Slow',
  presentation: 'Presentation',
  custom: 'Custom',
}

function describeRate(t: Travel) {
  if (!t.zoomIn && !t.zoomOut) return t.hold || t.connection || t.pan ? 'Instant zoom' : 'No animation'
  if (t.zoomIn === t.zoomOut) return seconds(t.zoomIn) + '/level'
  return 'Out ' + seconds(t.zoomOut) + '/level · In ' + seconds(t.zoomIn) + '/level'
}

function usePreferences() {
  const [available, setAvailable] = useState(true)
  const [prefs, setPrefs] = useState<TimingPreferences>(() => {
    try {
      return loadTimings(localStorage)
    } catch {
      return defaults
    }
  })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [media] = useState(() => matchMedia('(prefers-reduced-motion: reduce)'))
  const [reduced, setReduced] = useState(media.matches)
  useEffect(() => {
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [media])
  const timing = useMemo(() => currentTiming(prefs), [prefs])
  function save(next: TimingPreferences) {
    setPrefs(next)
    setAvailable(storeTimings(next))
  }
  function choose(value: string, fromSettings = false) {
    if (value === 'settings') setSettingsOpen(true)
    else if (value === 'custom' && prefs.custom)
      save({ ...prefs, pace: 'custom', read: prefs.custom.read })
    else if (Object.hasOwn(presets, value)) {
      save({ ...prefs, pace: value as Preset, read: fromSettings ? defaults.read : prefs.read })
    }
  }
  function adjust(key: keyof JourneyTiming, value: number) {
    if (!validDuration(key, value)) return
    const custom = { ...timing, [key]: value }
    save({ ...prefs, pace: 'custom', read: custom.read, custom })
  }
  function setReading(value: string) {
    const read = Number(value) * 1000
    if (!validDuration('read', read)) return
    if (prefs.pace === 'custom') adjust('read', read)
    else save({ ...prefs, read })
  }
  function setMotion(value: string) {
    if (value === 'straight' || value === 'curved') save({ ...prefs, motion: value })
  }
  const options = (Object.keys(presets) as Pace[]).concat(prefs.custom ? ['custom'] : []).map((id) => {
    const rate = describeRate(id === 'custom' ? prefs.custom! : presets[id])
    return { id, name: names[id], rate }
  })
  return {
    prefs,
    timing,
    options,
    choose,
    adjust,
    setReading,
    setMotion,
    restore: () => save({ ...defaults, motion: prefs.motion }),
    reduced,
    available,
    settingsOpen,
    openSettings: () => setSettingsOpen(true),
    closeSettings: () => setSettingsOpen(false),
  }
}

const GuideContext = createContext<ReturnType<typeof usePreferences> | null>(null)

export function GuideSettingsProvider({ children }: { children: ReactNode }) {
  const settings = usePreferences()
  return <GuideContext.Provider value={settings}>{children}</GuideContext.Provider>
}
export function useTimingPreferences() {
  return useContext(GuideContext)!
}
export function useGuideSettings() {
  const { prefs, timing, reduced, settingsOpen, openSettings, closeSettings } = useTimingPreferences()
  return {
    timing: reduced ? presets.instant : timing,
    motion: prefs.motion,
    readMs: timing.read,
    settingsOpen,
    openSettings,
    closeSettings,
  }
}

function Setting({
  name,
  hint,
  value,
  label,
  change,
  compact,
  children,
}: {
  name: string
  hint: string
  value: string
  label: string
  change: (value: string) => void
  compact?: boolean
  children: ReactNode
}) {
  return (
    <label className={'zoom-speed' + (compact ? ' compact-speed' : '')} title={hint}>
      {compact ? (
        <Gauge size={16} aria-hidden="true" />
      ) : (
        <>
          <span>{name}</span>
          <span className="speed-value">
            {label}
            <ChevronDown size={12} aria-hidden="true" />
          </span>
        </>
      )}
      <select
        aria-label={name}
        aria-description={hint}
        value={value}
        onChange={(e) => change(e.currentTarget.value)}
      >
        {children}
      </select>
    </label>
  )
}

export function ZoomSpeedPicker({ compact = false }: { compact?: boolean }) {
  const {
    prefs: { pace: speed },
    reduced,
    choose,
    options: speeds,
  } = useTimingPreferences()
  const selected = speeds.find((o) => o.id === speed)!
  const hint = reduced
    ? 'Reduced motion is on. Guided zooms are instant.'
    : 'Zoom speed · ' + selected.name + ' · ' + selected.rate
  return (
    <Setting
      name="Zoom speed"
      hint={hint}
      label={selected.name}
      value={speed}
      change={choose}
      compact={compact}
    >
      {speeds.map(({ id, name, rate }) => (
        <option key={id} value={id}>
          {name} · {rate}
        </option>
      ))}
      <option value="settings">Customize timings…</option>
    </Setting>
  )
}

export function GuideSettings() {
  const {
    prefs: { motion, read },
    setMotion,
    setReading,
    reduced,
  } = useTimingPreferences()
  const reading = String(read / 1000)
  const readTimes = Array.from(new Set([1, 2, 4, 6, read / 1000])).sort((a, b) => a - b)
  return (
    <div className="guide-settings" role="group" aria-label="Playback settings">
      <Setting
        name="Camera"
        hint="Straight keeps each step centered during zoom. Curved pans while zooming. Applies to the next move."
        label={motion === 'straight' ? 'Straight' : 'Curved'}
        value={motion}
        change={setMotion}
      >
        <option value="straight">Straight</option>
        <option value="curved">Curved</option>
      </Setting>
      <ZoomSpeedPicker />
      <Setting
        name="Read time"
        hint="Time at each step after the camera arrives during playback"
        label={reading + ' s'}
        value={reading}
        change={setReading}
      >
        {readTimes.map((n) => (
          <option key={n} value={n}>
            {n} s
          </option>
        ))}
      </Setting>
      {reduced && <small>Reduced motion is on. Zooms are instant.</small>}
    </div>
  )
}
