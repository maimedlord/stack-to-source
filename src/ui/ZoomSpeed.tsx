import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { Gauge, ChevronDown } from 'lucide-react'
import { zoomSpeeds, type ZoomSpeed } from '../map/guided'

const storageKey = 'stack-to-source/zoom-speed'
const options = Object.entries(zoomSpeeds).map(([id, ms]) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  duration: ms ? ms / 1000 + ' s' : 'No animation',
}))
const preference = createContext<{
  speed: ZoomSpeed
  reduced: boolean
  change: (speed: ZoomSpeed) => void
}>({ speed: 'normal', reduced: false, change: () => {} })

function savedSpeed(): ZoomSpeed {
  try {
    const speed = localStorage.getItem(storageKey)
    if (speed && Object.hasOwn(zoomSpeeds, speed)) return speed as ZoomSpeed
  } catch {
    // Browser storage may be disabled.
  }
  return 'normal'
}

export function ZoomSpeedProvider({ children }: { children: ReactNode }) {
  const [speed, setSpeed] = useState(savedSpeed)
  const [media] = useState(() => matchMedia('(prefers-reduced-motion: reduce)'))
  const [reduced, setReduced] = useState(media.matches)
  useEffect(() => {
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [media])
  function change(next: ZoomSpeed) {
    setSpeed(next)
    try {
      localStorage.setItem(storageKey, next)
    } catch {
      // Keep the choice for this tab, including when switching projects.
    }
  }
  return <preference.Provider value={{ speed, reduced, change }}>{children}</preference.Provider>
}

export function useZoomSpeed() {
  const { speed, reduced } = useContext(preference)
  return reduced ? 'instant' : speed
}

export function ZoomSpeedPicker({ compact = false }: { compact?: boolean }) {
  const { speed, reduced, change } = useContext(preference)
  const selected = options.find((o) => o.id === speed)!
  const hint = reduced
    ? 'Reduced motion is on. Guided zooms are instant.'
    : 'Zoom speed · ' + selected.name + ' · ' + selected.duration
  return (
    <label className={'zoom-speed' + (compact ? ' compact-speed' : '')} title={hint}>
      <Gauge size={compact ? 16 : 15} aria-hidden="true" />
      {!compact && <span>Zoom speed</span>}
      <span className="speed-value">
        {!compact && selected.name}
        {!compact && <ChevronDown size={13} aria-hidden="true" />}
      </span>
      <select
        aria-label="Zoom speed"
        aria-description={hint}
        value={speed}
        onChange={(e) => change(e.currentTarget.value as ZoomSpeed)}
      >
        {options.map(({ id, name, duration }) => (
          <option key={id} value={id}>
            {name} · {duration}
          </option>
        ))}
      </select>
      {reduced && !compact && <small>Reduced motion is on. Zooms are instant.</small>}
    </label>
  )
}
