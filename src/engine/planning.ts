import type { EngineOptions } from './options'

export type Capacity = {
  environment: string
  available: number | null
  total: number | null
  threads: number
  disk: number | null
}
export type Budget = Pick<EngineOptions, 'memory' | 'workers'>
export type Preset = 'lightweight' | 'balanced' | 'performance'
export type Survey = {
  files: number
  source: number
  dependencies: number
  generated: number
  bytes: number
  unknown: number
  scopedBytes: number
  largest: number
  largestSource: number
  parseBytes: number
  path: string
  branches: string[]
}
export type AIReserve = {
  additional: number
  resident: number | null
  gpu: number | null
  unknown: boolean
  manual: boolean
}
export function checkedReserve(raw?: AIReserve): AIReserve | undefined {
  if (!raw) return
  const valid = (v: number | null) => v === null || (Number.isInteger(v) && v >= 0 && v <= 1048576)
  if (!valid(raw.additional) || raw.additional === null || !valid(raw.resident) || !valid(raw.gpu))
    throw Error('Invalid model memory estimate.')
  return {
    additional: raw.additional,
    resident: raw.resident,
    gpu: raw.gpu,
    unknown: raw.unknown === true,
    manual: raw.manual === true,
  }
}
export function headroom(host: Capacity, ai?: AIReserve) {
  return host.available === null ? null : Math.max(0, host.available - (ai?.additional ?? 0))
}
export type Assessment = {
  ai?: AIReserve
  presets: Record<Preset, Budget>
  extraDisk: number
  indexSize: number
  previousSize: number | null
  recommended: Preset
}
export type Pressure = 'normal' | 'reduced' | 'critical'
export type Monitor = {
  capacity: Capacity
  pressure: Pressure
  reason: string
  workers: number
  batch: number
  events: { at: number; message: string }[]
}

const MiB = 1024 * 1024
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

// Budgets are working targets. The index lives on disk, so memory depends
// primarily on the size of a useful analysis window, not total checkout size.
export function assess(
  survey: Survey,
  eligible: number,
  host: Capacity,
  inventoryMiB: number,
  previousSize: number | null,
  reused = 0,
  reserve?: AIReserve,
): Assessment {
  const ai = checkedReserve(reserve)
  const available = headroom(host, ai) ?? 768
  const tiers = [256, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 8192]
  const largest = Math.min(4096, Math.ceil(survey.largestSource / 1024))
  // A very wide tree of tiny files benefits from parallelism, but file
  // count alone should never select the largest graph window.
  const workload = Math.max(Math.min(1, eligible / 25000), survey.parseBytes / (256 * MiB))
  const target = Math.max(largest, workload >= 10 ? 4096 : workload >= 1 ? 2048 : 1024)
  const lanes = eligible < 64 ? 1 : eligible < 1000 ? 2 : eligible < 10000 ? 4 : 8
  function fit(wanted: number, share: number, cores: number): Budget {
    const ceiling = Math.min(8192, Math.floor((available * share) / 128) * 128)
    const memory = Math.max(256, Math.min(ceiling, tiers.find((x) => x >= wanted) ?? 8192))
    const workers = clamp(Math.floor(cores), 1, Math.min(8, lanes, Math.floor(memory / 256)))
    return { memory, workers }
  }
  const presets = {
    lightweight: fit(Math.min(1024, target / 2), 0.2, Math.min(2, host.threads / 4)),
    balanced: fit(target, 0.4, Math.min(4, host.threads / 2)),
    performance: fit(target * 2, 0.65, host.threads - 1),
  }
  // Account for file records, extracted facts, relationships, stream anchors
  // and scratch space. An existing SQLite file has already consumed its pages.
  const forecast = (eligible * 256 + survey.parseBytes * 0.45 + survey.scopedBytes * 0.002) / MiB
  const freshShare = eligible ? Math.max(0, 1 - reused / eligible) : 0
  const indexSize = Math.ceil(Math.max(inventoryMiB + forecast * freshShare, previousSize ?? 0))
  const extraDisk = Math.ceil(Math.max(0, indexSize - inventoryMiB) + Math.max(16, indexSize * 0.3))
  return {
    ...(ai ? { ai } : {}),
    presets,
    extraDisk,
    indexSize,
    previousSize,
    recommended: available < 1024 ? 'lightweight' : 'balanced',
  }
}

export function concerns(host: Capacity, plan: Assessment, budget: Budget): string[] {
  const warnings = []
  const available = headroom(host, plan.ai)
  if (plan.ai?.unknown)
    warnings.push(
      'Local model memory is unknown. Discover models or set a reserve before using automatic approval.',
    )
  if (available === null) warnings.push('Available memory could not be measured.')
  else if (budget.memory + 192 > available || budget.memory > available * 0.8)
    warnings.push(
      plan.ai?.additional
        ? 'Indexing and the local AI reserve leave little memory. Choose a smaller plan or keep the model unloaded.'
        : 'This budget leaves little memory for other applications.',
    )
  if (budget.workers > host.threads) warnings.push('There are fewer CPU threads than selected workers.')
  if (host.disk === null) warnings.push('Free space for the index could not be measured.')
  else if (plan.extraDisk + 64 > host.disk)
    warnings.push('Free space may run out. Free disk space or choose a narrower scope.')
  return warnings
}
