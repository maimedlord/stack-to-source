import type { BuildRequest } from './build'
import type { Input } from '../model'
import { comparePaths, eligible, ImportBudget, MAX_DEPTH, skipDir } from './filter'

// A read-only subset shared by directory handles and dropped folders. Never
// retain the handles in the resulting project or send them to the worker.
type Leaf = Pick<FileSystemFileHandle, 'kind' | 'name' | 'getFile'>
export type Folder = {
  kind: 'directory'
  name: string
  values(): AsyncIterable<Folder | Leaf>
}
export type ReadProgress =
  | { stage: 'scan'; found: number; skipped: number }
  | { stage: 'filter' | 'read'; done: number; total: number }
export type ReadOptions = {
  signal?: AbortSignal
  report?: (progress: ReadProgress) => void
}

type Candidate = { path: string; parts: string[]; source: File | Leaf }

function check(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Import canceled', 'AbortError')
}

// FileList iteration and cached directory reads can monopolize the UI thread.
// Give the browser a chance to paint the counts and process Cancel.
function progress({ signal, report }: ReadOptions) {
  let lastPaint = performance.now()
  return async (state: ReadProgress) => {
    check(signal)
    report?.(state)
    const now = performance.now()
    if (now - lastPaint >= 16) {
      await new Promise<void>((r) => setTimeout(r, 0))
      lastPaint = performance.now()
    }
    check(signal)
  }
}

export async function readBrowserDirectory(
  root: Folder,
  options: ReadOptions = {},
): Promise<BuildRequest> {
  const budget = new ImportBudget()
  const candidates: Candidate[] = []
  const update = progress(options)
  let skipped = 0
  let visited = 0
  const scan = () => update({ stage: 'scan', found: candidates.length, skipped })
  async function walk(dir: Folder, prefix: string, depth: number) {
    check(options.signal)
    if (depth > MAX_DEPTH) return budget.skip(prefix, 'directory depth limit')
    try {
      for await (const entry of dir.values()) {
        check(options.signal)
        if (++visited % 128 === 0) await scan()
        if (!entry.name || /[/\\\0]/.test(entry.name)) continue
        const path = prefix ? prefix + '/' + entry.name : entry.name
        if (entry.kind === 'directory') {
          // Filtering here avoids even asking the browser for the descendants.
          if (skipDir(entry.name)) skipped++
          else await walk(entry, path, depth + 1)
        } else if (eligible(path)) {
          candidates.push({ path, parts: path.split('/'), source: entry })
        }
      }
    } catch {
      check(options.signal)
      if (!depth)
        throw Error('Could not read that folder. Check access or try a different folder picker.')
      budget.skip(prefix, 'folder could not be read')
    }
    await scan()
  }
  await scan()
  await walk(root, '', 0)
  return readCandidates(root.name, candidates, false, budget, options, update)
}

export async function readBrowserFiles(
  files: ArrayLike<File>,
  external = false,
  options: ReadOptions = {},
): Promise<BuildRequest> {
  const budget = new ImportBudget()
  check(options.signal)
  const folder = files[0]?.webkitRelativePath?.split('/')[0] || 'My repository'
  const candidates: Candidate[] = []
  const update = progress(options)
  const total = files.length
  for (let i = 0; i < total; i++) {
    if (i % 512 === 0) await update({ stage: 'filter', done: i, total })
    const f = files[i]
    const relative = f.webkitRelativePath || ''
    const slash = relative.indexOf('/')
    const path = external ? 'attached/' + f.name : slash < 0 ? f.name : relative.slice(slash + 1)
    if (!eligible(path, external)) continue
    const parts = path.split('/')
    if (parts.length > MAX_DEPTH + 1) {
      budget.skip(path, 'directory depth limit')
      continue
    }
    candidates.push({ source: f, path, parts })
  }
  return readCandidates(folder, candidates, external, budget, options, update)
}

async function readCandidates(
  folder: string,
  candidates: Candidate[],
  external: boolean,
  budget: ImportBudget,
  { signal }: ReadOptions,
  update: ReturnType<typeof progress>,
): Promise<BuildRequest> {
  check(signal)
  const inputs: Input[] = []
  // Blob.text strips the BOM. Preserve it just like a UTF-8 CLI read.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  if (!external) candidates.sort((a, b) => comparePaths(a.parts, b.parts))
  const total = candidates.length
  for (let i = 0; i < total; i += 32) {
    await update({ stage: 'read', done: i, total })
    // Read bounded batches in parallel, then admit them in traversal order.
    // A binary, unreadable or oversized candidate never uses another file's slot.
    const chunk = await Promise.all(
      candidates.slice(i, i + 32).map(async ({ source, path }) => {
        check(signal)
        if (!budget.canRead(0)) return { path, size: 0 }
        try {
          const f = 'getFile' in source ? await source.getFile() : source
          check(signal)
          if (!budget.canRead(f.size)) return { path, size: f.size }
          const text = decoder.decode(await f.arrayBuffer())
          if (!text.includes('\0')) return { path, text, size: f.size }
        } catch {
          check(signal)
          // The browser can lose access to an individual file during the read.
        }
        return { path, size: 0 }
      }),
    )
    check(signal)
    for (const file of chunk) {
      if (!budget.fits(file.path, file.size)) continue
      if (file.text === undefined) {
        budget.skip(file.path)
        continue
      }
      inputs.push({ path: file.path, text: file.text, external })
      budget.accept(file.size)
    }
  }
  const warnings = budget.warnings()
  if (!inputs.length)
    throw Error(
      warnings.length
        ? 'No files could be imported. ' + warnings[0]
        : 'No supported source or configuration files found. Choose another folder or file.',
    )
  return { title: folder, inputs, warnings }
}
