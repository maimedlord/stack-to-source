import { BrowserFolder, folderIdentity, forgetIdentity, type Pull } from './browser'
import { defaultReadSize } from './options'
import type { Budget } from './planning'
import { getApproval, getBudget, hasBudgets, setApproval, setBudget, type Approval } from './preferences'
import type { EngineRequest, Entry, Position, SourcePage, Status } from './types'

import { repoKey, aiAllowance } from '../ai/preferences'
const pickedProjects = new WeakMap<object, string>()
export class SessionEnded extends Error {}

async function post<T>(action: string, args: unknown, key?: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/engine', {
    method: 'POST',
    cache: 'no-store',
    mode: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Stack-To-Source-Local': '1',
      ...(key ? { 'X-Stack-Session': key } : {}),
    },
    body: JSON.stringify({ action, args }),
    signal,
    keepalive: action === 'close',
  })
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw Error('Start the built local viewer to use the large repository engine.')
  const value = await response.json()
  if (response.status === 410) throw new SessionEnded(value.error)
  if (!response.ok || (value.error && value.phase === undefined))
    throw Error(value.error || 'The local engine is unavailable.')
  return value as T
}
export const describeError = (err: unknown) =>
  err instanceof Error ? err.message : 'The local engine could not complete this request.'
export class EngineClient {
  config: EngineRequest
  private key?: string
  private identity?: string
  private budgetId?: string
  remembered = false
  custom = false
  approval = getApproval()
  private bridge?: BrowserFolder
  private controller = new AbortController()
  private waiting = new Map<string, Promise<SourcePage>>()
  private pages = new Map<string, SourcePage>()
  private bytes = 0
  private running = 0
  private queue: (() => void)[] = []
  private epoch = 0
  private requestNumber = 0
  private lastStatus = 0
  status!: Status
  constructor(config: EngineRequest) {
    this.config = config
  }
  get aiProject() {
    const { handle, repositoryId } = this.config
    if (handle) {
      if (this.identity) return repoKey('saved:' + this.identity)
      if (!pickedProjects.has(handle)) pickedProjects.set(handle, crypto.randomUUID())
      return repoKey('picked:' + pickedProjects.get(handle))
    }
    return repoKey('indexed:' + (repositoryId ?? this.config.title))
  }
  get closed() {
    return this.controller.signal.aborted
  }
  async connect() {
    const { handle, options, title } = this.config
    if (handle) {
      this.bridge = new BrowserFolder(handle)
      if (options.persist) this.identity = await folderIdentity(handle)
      if (hasBudgets() && typeof handle.isSameEntry === 'function') {
        try {
          this.budgetId = await folderIdentity(handle, { preferences: true, lookup: true })
        } catch {
          /* Saved preferences are optional. */
        }
      }
    } else this.budgetId = this.config.repositoryId
    const saved = getBudget(this.budgetId)
    this.remembered = !!saved
    this.custom = !!(this.config.custom || this.config.restart || saved)
    const { key, status } = await post<{ key: string; status: Status }>('open', {
      mode: this.config.snapshot ? 'github' : handle ? 'picker' : 'local',
      ticket: this.config.snapshot?.ticket,
      ai: aiAllowance(this.aiProject),
      title,
      options: this.config.custom || this.config.restart ? options : { ...options, ...saved },
      custom: this.custom,
      approval: this.config.restart ? 'manual' : this.approval,
      identity: handle && options.persist ? this.identity : undefined,
    })
    this.key = key
    if (!status.monitor || !status.survey) {
      await this.close().catch(() => {})
      throw Error('Restart the local Stack to Source server to use repository assessment.')
    }
    this.status = status
    window.addEventListener('pagehide', this.unload)
    if (handle) void this.pump()
    return this
  }
  async preferences(approval: Approval, remember: boolean, budget: Budget) {
    const { handle } = this.config
    if (remember && !this.budgetId && handle)
      this.budgetId = await folderIdentity(handle, { preferences: true })
    if (remember && !this.budgetId) throw Error('This folder cannot be remembered.')
    if (this.budgetId) setBudget(this.budgetId, remember ? budget : undefined)
    if (!remember && this.remembered && handle && this.budgetId) {
      await forgetIdentity(this.budgetId, true)
      this.budgetId = undefined
    }
    this.remembered = remember
    setApproval(approval)
    this.approval = approval
  }
  private unload = () => {
    void this.close().catch(() => {})
  }
  async close(forget = false, restart = false) {
    if (this.closed) return
    window.removeEventListener('pagehide', this.unload)
    this.controller.abort()
    this.clear()
    if (this.key) await post(forget ? 'forget' : 'close', { restart }, this.key)
    if (forget && this.identity) await forgetIdentity(this.identity)
    this.bridge = undefined
  }
  private async pump() {
    while (!this.closed) {
      try {
        const msg = await this.request<Pull>('pull')
        if (msg.idle) continue
        let value: unknown,
          error = false
        try {
          value = await this.bridge!.respond(msg)
        } catch {
          error = true
        }
        await this.request('supply', { io: msg.io, value, error })
      } catch (e) {
        if (e instanceof SessionEnded) return
        if (!this.closed) await new Promise((r) => setTimeout(r, 900))
      }
    }
  }
  request<T>(action: string, args: object = {}): Promise<T> {
    return post<T>(action, args, this.key, this.controller.signal)
  }
  async control(action: string, args: object = {}) {
    const n = ++this.requestNumber
    const status = await this.request<Status>(action, args)
    if (n < this.lastStatus) return this.status
    this.lastStatus = n
    if (status.epoch !== this.status.epoch) this.clear()
    return (this.status = status)
  }
  private clear() {
    this.pages.clear()
    this.waiting.clear()
    this.bytes = 0
    this.epoch++
  }
  private async page(file: Entry, position: Position, reveal: boolean) {
    if (this.running >= 5) await new Promise<void>((r) => this.queue.push(r))
    this.running++
    try {
      if (this.closed) throw Error('Session closed.')
      if (reveal && this.bridge) this.bridge.revealed = file.path
      const page = await this.request<SourcePage>('source', { id: file.id, ...position, reveal })
      if ((file.version && page.version !== file.version) || page.path !== file.path)
        throw Error('File changed. Refresh the index.')
      return page
    } finally {
      if (reveal && this.bridge) this.bridge.revealed = undefined
      this.running--
      this.queue.shift()?.()
    }
  }
  async read(file: Entry, position: Position = {}, reveal = false) {
    if (file.kind !== 'file') throw Error('Only regular files can be opened.')
    if (file.tag === 'protected') {
      if (!reveal) throw Error('Protected file. Open it explicitly from Files.')
      return this.page(file, position, true)
    }
    if (file.bytes < 0) return this.page(file, position, false)
    const key = [
      file.id,
      file.version,
      file.bytes > defaultReadSize ? JSON.stringify(position) : 'full',
    ].join('/')
    const cached = this.pages.get(key)
    if (cached) {
      this.pages.delete(key)
      this.pages.set(key, cached)
      return cached
    }
    const pending = this.waiting.get(key)
    if (pending) return pending
    const epoch = this.epoch
    const task = this.page(file, position, false)
      .then((page) => {
        if (epoch !== this.epoch) return page
        this.pages.set(key, page)
        this.bytes += page.text.length * 2
        const budget = Math.min(32, this.status.options.memory / 32) * 1024 * 1024
        while (this.pages.size > 48 || this.bytes > budget) {
          const [first, data] = this.pages.entries().next().value!
          this.pages.delete(first)
          this.bytes -= data.text.length * 2
        }
        return page
      })
      .finally(() => {
        if (this.waiting.get(key) === task) this.waiting.delete(key)
      })
    this.waiting.set(key, task)
    return task
  }
}
