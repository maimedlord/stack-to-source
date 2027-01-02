import { statfsSync, readFileSync } from 'node:fs'
import { availableParallelism, freemem, platform, release, tmpdir, totalmem } from 'node:os'
import { dirname } from 'node:path'

const MiB = 1024 * 1024
function capacityAt(path) {
  try {
    const { bavail, bsize } = statfsSync(path)
    if (bavail >= 0 && bsize > 0) return Math.floor((bavail * bsize) / MiB)
  } catch {
    // Treat missing metrics as unknown, never as a zero-capacity host.
  }
  return null
}

export function machineProbe(file) {
  const os = platform()
  const environment =
    os === 'linux' && (/microsoft/i.test(release()) || process.env.WSL_DISTRO_NAME)
      ? 'WSL'
      : ({ linux: 'Linux', darwin: 'macOS', win32: 'Windows' }[os] ?? os)
  const temp = process.env.SQLITE_TMPDIR || tmpdir()
  const index = file ? dirname(file) : temp
  let threads = availableParallelism()
  if (os === 'linux') {
    try {
      const [quota, period] = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').split(' ').map(Number)
      if (quota > 0 && period > 0) threads = Math.max(1, Math.min(threads, Math.floor(quota / period)))
    } catch {
      /* No CPU quota exposed. */
    }
  }
  return () => {
    const limit = process.constrainedMemory?.()
    const total = Math.min(totalmem(), limit || Infinity)
    const free = process.availableMemory?.() ?? freemem()
    const available = Number.isFinite(free) && free >= 0 ? Math.floor(Math.min(total, free) / MiB) : null
    const disk = capacityAt(index)
    const scratch = index === temp ? disk : capacityAt(temp)
    return {
      environment,
      threads,
      available,
      total: total > 0 ? Math.floor(total / MiB) : null,
      disk: disk === null || scratch === null ? null : Math.min(disk, scratch),
    }
  }
}

// Track the two limits independently. A missing reading cannot clear a
// warning, and recovering needs two consecutive readings below that severity.
class PressureSignal {
  level = 0
  previous = 0
  observe(value, critical, low) {
    if (value === null) {
      this.previous = this.level
      return this.level
    }
    const sample = value < critical ? 2 : value < low ? 1 : 0
    this.level = Math.max(sample, Math.min(this.level, this.previous))
    this.previous = sample
    return this.level
  }
}

export class ResourceMonitor {
  constructor(sample, interval = 1200) {
    this.sample = sample
    this.interval = interval
    this.pressure = 'normal'
    this.reason = ''
    this.events = []
    this.ram = new PressureSignal()
    this.disk = new PressureSignal()
    this.poll(true)
  }
  poll(force = false) {
    const now = performance.now()
    if (!force && now < this.next) return false
    this.next = now + this.interval
    const host = (this.capacity = this.sample())
    const critical = Math.max(96, Math.min(384, (host.total ?? 4096) * 0.025))
    const low = Math.max(256, Math.min(1280, (host.total ?? 4096) * 0.08))
    const memory = this.ram.observe(host.available, critical, low)
    const disk = this.disk.observe(host.disk, 64, 256)
    const severity = Math.max(memory, disk)
    const level = ['normal', 'reduced', 'critical'][severity]
    const resource = disk >= memory ? 'disk space' : 'available RAM'
    const reason = severity ? (severity === 2 ? 'Critically low ' : 'Low ') + resource : ''
    if (this.pressure === level && this.reason === reason) return false
    this.pressure = level
    this.reason = reason
    const message =
      level === 'critical'
        ? reason + '. Work paused until resources recover.'
        : level === 'reduced'
          ? reason + '. Limiting concurrency and using smaller batches.'
          : 'Resources recovered. Restored the selected limits.'
    this.events = [...this.events.slice(-5), { at: Date.now(), message }]
    return true
  }
  get blocked() {
    return this.pressure === 'critical'
  }
  get reduced() {
    return this.pressure !== 'normal'
  }
  get batch() {
    return this.reduced ? 6 : 24
  }
  limit(workers) {
    return this.blocked ? 0 : this.reduced ? Math.max(1, Math.floor(workers / 2)) : workers
  }
  snapshot(workers) {
    return {
      capacity: this.capacity,
      workers: this.limit(workers),
      batch: this.batch,
      pressure: this.pressure,
      reason: this.reason,
      events: this.events,
    }
  }
}
