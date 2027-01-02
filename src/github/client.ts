import { getZip, saveZip, forgetTarget } from './folder'
import type { Download, Job, Location, Preview, Snapshot } from './shared'

async function send(body: string | File, signal?: AbortSignal, ticket?: string, keepalive = false) {
  const response = await fetch('/api/github', {
    method: 'POST',
    cache: 'no-store',
    mode: 'same-origin',
    signal,
    body,
    keepalive,
    headers: {
      'X-Stack-To-Source-Local': '1',
      'Content-Type': ticket ? 'application/zip' : 'application/json',
      ...(ticket ? { 'X-Stack-Download': ticket } : {}),
    },
  })
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    throw Error(
      result?.error || 'Start or restart the built local Stack to Source viewer to use GitHub.',
    )
  }
  return response
}
export async function github<T>(action: string, args: object = {}, signal?: AbortSignal): Promise<T> {
  const response = await send(JSON.stringify({ action, args }), signal)
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw Error('Open the built local viewer to use GitHub.')
  return response.json()
}
const cancel = (ticket: string) =>
  send(JSON.stringify({ action: 'cancel', args: { ticket } }), undefined, undefined, true).catch(
    () => {},
  )
const pause = () => new Promise<void>((ok) => setTimeout(ok, 260))
export type Transfer = {
  state: Job
  repo: string
  location: Location
  reopening: boolean
  written?: number
}
type Operation =
  { preview: Preview; location: Location; folder?: FileSystemDirectoryHandle } | { record: Download }
export async function openDownload(
  op: Operation,
  signal: AbortSignal,
  change: (progress: Transfer) => void,
): Promise<Snapshot> {
  const record = 'record' in op ? op.record : undefined
  const repo = 'preview' in op ? op.preview.repo : op.record.repo
  const location = 'location' in op ? op.location : op.record.location
  const selected = record?.location === 'folder' ? await getZip(record, false) : undefined
  signal.throwIfAborted()
  // Always receive the short-lived ticket so even a cancellation during startup can release it.
  let state =
    'preview' in op
      ? await github<Job>('download', { token: op.preview.token, location, folder: op.folder?.name })
      : await github<Job>('reopen', { id: op.record.id })
  const ticket = state.ticket
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    void cancel(ticket)
  }
  window.addEventListener('pagehide', stop)
  signal.addEventListener('abort', stop, { once: true })
  try {
    signal.throwIfAborted()
    let upload: Promise<void> | undefined, problem: unknown
    if (selected) {
      upload = send(selected.file, signal, ticket)
        .then(() => {})
        .catch((e) => {
          problem = e
        })
    }
    for (;;) {
      signal.throwIfAborted()
      if (problem) throw problem
      change({ repo, state, location, reopening: !!record })
      if (state.phase === 'error') throw Error(state.error)
      if (state.phase === 'ready' && state.saved) {
        await upload
        if (problem) throw problem
        await selected?.remember()
        signal.throwIfAborted()
        return { ticket, saved: state.saved }
      }
      if (state.phase === 'folder' && state.saved && 'folder' in op && op.folder) {
        const response = await send(JSON.stringify({ action: 'file', args: { ticket } }), signal)
        if (!response.body || !response.headers.get('content-type')?.includes('application/zip'))
          throw Error('The local ZIP is unavailable.')
        let last = 0
        await saveZip(op.folder, state.saved, response.body, signal, (written) => {
          if (performance.now() - last > 100) {
            change({ repo, state, location, written, reopening: false })
            last = performance.now()
          }
        })
        state = await github<Job>('saved', { ticket }, signal)
      } else {
        await pause()
        state = await github<Job>('status', { ticket }, signal)
      }
    }
  } catch (e) {
    stop()
    throw e
  } finally {
    signal.removeEventListener('abort', stop)
    window.removeEventListener('pagehide', stop)
  }
}

export async function removeDownload(record: Download, forget: boolean) {
  const { id } = record
  const target = record.location === 'folder' && !forget ? await getZip(record, true) : undefined
  const result = await github<Job | { ok: true }>('remove', { id, confirm: id, forget })
  if ('ticket' in result) {
    const { ticket } = result
    try {
      if (!target) throw Error('Check the selected folder.')
      const response = await send(target.file, undefined, ticket)
      const data: Job = await response.json()
      if (data.phase !== 'verified')
        throw Error(data.error || 'Could not verify the ZIP. No file was removed.')
      await target.remove()
      await github('removed', { ticket, confirm: id })
    } catch (e) {
      void cancel(ticket)
      throw e
    }
  }
  if (record.location === 'folder') await forgetTarget(id).catch(() => {})
}
