// Zoom rates are milliseconds per doubling or halving of magnification.
// The other values are durations in milliseconds, independent of depth.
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

function preset(zoom: number, pan: number, connection: number): Travel {
  return { zoomOut: zoom, hold: 0, pan, connection, zoomIn: zoom }
}
export const presets = {
  default: defaultTiming,
  instant: preset(0, 0, 0),
  fast: preset(125, 90, 160),
  normal: preset(375, 270, 480),
  slow: preset(750, 540, 960),
  presentation: preset(1250, 900, 1600),
} satisfies Record<string, Travel>
export type Preset = keyof typeof presets
export type Pace = Preset | 'custom'

// Keep fractional levels. Splitting a zoom at a file hold must cost
// exactly as much zoom time as the same change in a single movement.
export function zoomTime(t: Travel, from: number, to: number) {
  return Math.abs(Math.log2(to / from)) * (to > from ? t.zoomIn : t.zoomOut)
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

// The sample goes out and back by the selected number of levels.
// A real journey can have different distances on either side of a link.
export function previewMove(t: JourneyTiming, levels: number) {
  const scale = 2 ** levels
  const phases = [
    { kind: 'zoomOut', ms: zoomTime(t, scale, 1) },
    { kind: 'source', ms: t.hold },
    { kind: 'panOut', ms: t.pan / 2 },
    { kind: 'connection', ms: t.connection },
    { kind: 'panIn', ms: t.pan / 2 },
    { kind: 'destination', ms: t.hold },
    { kind: 'zoomIn', ms: zoomTime(t, 1, scale) },
    { kind: 'read', ms: t.read },
  ] as const
  return { phases, duration: phases.reduce((sum, phase) => sum + phase.ms, 0) }
}
