import type { EngineRequest } from './engine/types'
import { type Model } from './model'
import type { BuildRequest } from './analysis/build'
export { readBrowserFiles } from './analysis/importFiles'
import { sampleFiles, starterPaths } from './sample'

export const demo: BuildRequest = {
  title: 'Orbit Store',
  inputs: sampleFiles,
  sample: true,
  paths: starterPaths,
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
export async function serverProject(): Promise<BuildRequest | EngineRequest | null> {
  if (import.meta.env.DEV) return null
  const res = await fetch('/api/project', {
    headers: { 'X-Stack-To-Source-Local': '1' },
    cache: 'no-store',
  })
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
