import {
  defaultTiming,
  presets,
  timingKeys,
  validDuration,
  type JourneyTiming,
  type Pace,
} from '../map/timing'
import type { CameraMotion } from '../map/guided'

export type TimingPreferences = {
  pace: Pace
  motion: CameraMotion
  read: number
  custom?: JourneyTiming
  allowGuidedMotion?: boolean
}
export const defaults: TimingPreferences = {
  pace: 'default',
  motion: 'straight',
  read: defaultTiming.read,
}
const key = 'stack-to-source/journey-timing-v1'

export function loadTimings(storage: Pick<Storage, 'getItem'>): TimingPreferences {
  try {
    const raw = storage.getItem(key)
    // Remember explicit choices from earlier versions on the first run.
    const saved =
      raw === null
        ? {
            pace: storage.getItem('stack-to-source/zoom-speed'),
            motion: storage.getItem('stack-to-source/camera-motion'),
            read: Number(storage.getItem('stack-to-source/read-time')) * 1000,
          }
        : JSON.parse(raw)
    const custom = saved?.custom
    const valid = custom && timingKeys.every((k) => validDuration(k, custom[k]))
    const pace =
      typeof saved?.pace === 'string' &&
      (Object.hasOwn(presets, saved.pace) || (saved.pace === 'custom' && valid))
        ? saved.pace
        : defaults.pace
    return {
      pace,
      motion: saved?.motion === 'curved' ? 'curved' : 'straight',
      read: validDuration('read', saved?.read) ? saved.read : defaults.read,
      // A saved speed by itself is not consent to override reduced motion.
      ...(saved?.allowGuidedMotion === true ? { allowGuidedMotion: true } : {}),
      ...(valid
        ? { custom: Object.fromEntries(timingKeys.map((k) => [k, custom[k]])) as JourneyTiming }
        : {}),
    }
  } catch {
    return defaults
  }
}
export function storeTimings(prefs: TimingPreferences) {
  try {
    localStorage.setItem(key, JSON.stringify(prefs))
    return true
  } catch {
    return false
  }
}
export function currentTiming(prefs: TimingPreferences): JourneyTiming {
  const travel = prefs.pace === 'custom' ? prefs.custom! : presets[prefs.pace]
  return { ...travel, read: prefs.read }
}
