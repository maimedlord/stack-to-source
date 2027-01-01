// All times are milliseconds. A full move holds once at each file and
// uses half of the pan time on either side of the connection.
export type Travel = {
  zoomOut: number
  hold: number
  pan: number
  connection: number
  zoomIn: number
}
export type JourneyTiming = Travel & { read: number }
export const defaultTiming: JourneyTiming = {
  zoomOut: 800,
  hold: 400,
  pan: 500,
  connection: 600,
  zoomIn: 800,
  read: 2000,
}

function original(duration: number): Travel {
  return {
    zoomOut: duration / 4,
    hold: 0,
    pan: duration * 0.18,
    connection: duration * 0.32,
    zoomIn: duration / 4,
  }
}
export const presets = {
  default: defaultTiming,
  instant: original(0),
  fast: original(500),
  normal: original(1500),
  slow: original(3000),
  presentation: original(5000),
} satisfies Record<string, Travel>
export type Preset = keyof typeof presets
export type Pace = Preset | 'custom'

export function moveTime(t: Travel) {
  return t.zoomOut + 2 * t.hold + t.pan + t.connection + t.zoomIn
}
export function seconds(ms: number) {
  return ms / 1000 + ' s'
}

export const timingControls = {
  zoomOut: { name: 'Zoom out', min: 0, max: 2500, step: 25 },
  zoomIn: { name: 'Zoom in', min: 0, max: 2500, step: 25 },
  hold: { name: 'Hold per file', min: 0, max: 2000, step: 50 },
  connection: { name: 'Connection', min: 0, max: 3000, step: 10 },
  pan: { name: 'Pan across', min: 0, max: 2000, step: 10 },
  read: { name: 'Read code', min: 500, max: 10000, step: 250 },
} as const
export const timingKeys = Object.keys(timingControls) as (keyof JourneyTiming)[]

export function validDuration(key: keyof JourneyTiming, ms: unknown): ms is number {
  const { min, max, step } = timingControls[key]
  return typeof ms === 'number' && ms >= min && ms <= max && (ms - min) % step === 0
}

// A zero duration omits that phase. Both the map and settings preview
// use the same clock, including steps with no animated phases at all.
export function phaseAt<T extends { ms: number }>(phases: readonly T[], elapsed: number) {
  let start = 0
  for (const phase of phases) {
    if (phase.ms > 0 && elapsed < start + phase.ms)
      return { phase, progress: Math.max(0, elapsed - start) / phase.ms, start }
    start += phase.ms
  }
}

export function fullMove(t: Travel) {
  return [
    { kind: 'zoomOut', ms: t.zoomOut },
    { kind: 'source', ms: t.hold },
    { kind: 'panOut', ms: t.pan / 2 },
    { kind: 'connection', ms: t.connection },
    { kind: 'panIn', ms: t.pan / 2 },
    { kind: 'destination', ms: t.hold },
    { kind: 'zoomIn', ms: t.zoomIn },
  ] as const
}
