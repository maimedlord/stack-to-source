import { type Input, type Model } from './model'
import type { BuildRequest } from './analysis/build'
import { eligible, MAX_COUNT, MAX_FILE, MAX_TOTAL } from './analysis/filter'
import { sampleFiles, starterPaths } from './sample'

export const demo: BuildRequest = {
  title: 'Orbit Store',
  inputs: sampleFiles,
  sample: true,
  paths: starterPaths,
}
export async function readBrowserFiles(files: File[], external = false): Promise<BuildRequest> {
  let total = 0,
    skipped = 0
  const folder = files[0]?.webkitRelativePath?.split('/')[0] || 'My repository'
  const inputs: Input[] = []
  const candidates = files.flatMap((f) => {
    const path = external
      ? 'attached/' + f.name
      : f.webkitRelativePath.split('/').slice(1).join('/') || f.name
    if (!eligible(path, external)) return []
    if (f.size > MAX_FILE || total + f.size > MAX_TOTAL) {
      skipped++
      return []
    }
    total += f.size
    return [{ f, path }]
  })
  if (candidates.length > MAX_COUNT) skipped += candidates.length - MAX_COUNT
  for (let i = 0; i < Math.min(MAX_COUNT, candidates.length); i += 32) {
    const chunk = await Promise.all(
      candidates.slice(i, Math.min(i + 32, MAX_COUNT)).map(async ({ f, path }) => {
        try {
          const text = await f.text()
          return text.includes('\0') ? null : { path, text, external }
        } catch {
          return null
        }
      }),
    )
    for (const entry of chunk)
      if (entry) inputs.push(entry)
      else skipped++
  }
  if (!inputs.length)
    throw Error('No supported source or configuration files found. Choose another folder or file.')
  return {
    title: folder,
    inputs,
    warnings: skipped ? [skipped + ' files were unreadable or exceeded the import limits.'] : [],
  }
}
export async function selfProject(): Promise<BuildRequest> {
  const raw = import.meta.glob<string>(
    ['./**/*.ts', './**/*.tsx', './**/*.css', '../server.mjs', '../package.json', '../index.html'],
    { query: '?raw', import: 'default' },
  )
  const inputs = await Promise.all(
    Object.entries(raw).map(async ([p, load]) => ({
      path: p.startsWith('../') ? p.slice(3) : 'src/' + p.slice(2),
      text: await load(),
    })),
  )
  return { title: 'Stack to Source', inputs }
}
export async function serverProject(): Promise<BuildRequest | null> {
  if (import.meta.env.DEV) return null
  const res = await fetch('/api/project', { headers: { 'X-Stack-To-Source-Local': '1' }, cache: 'no-store' })
  if (res.status === 204) return null
  if (!res.ok) throw Error('Could not read the configured project. Check the server log.')
  return res.json()
}
export function analyze(input: BuildRequest, signal: AbortSignal) {
  return new Promise<Model>((resolve, reject) => {
    const worker = new Worker(new URL('./analysis/worker.ts', import.meta.url), { type: 'module' })
    const onAbort = () => {
      worker.terminate()
      reject(new DOMException('Import canceled', 'AbortError'))
    }
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort)
      worker.terminate()
    }
    worker.onerror = () => {
      cleanup()
      reject(new Error('Analysis stopped. Try a smaller project.'))
    }
    worker.onmessage = (e) => {
      cleanup()
      if (e.data.error) reject(new Error(e.data.error))
      else resolve(e.data.model as Model)
    }
    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
    worker.postMessage(input)
  })
}
