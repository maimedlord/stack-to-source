import type { BuildRequest } from './build'
import type { Input } from '../model'
import { comparePaths, eligible, ImportBudget, MAX_DEPTH } from './filter'

export async function readBrowserFiles(files: File[], external = false): Promise<BuildRequest> {
  const budget = new ImportBudget()
  const folder = files[0]?.webkitRelativePath?.split('/')[0] || 'My repository'
  const inputs: Input[] = []
  // Blob.text strips the BOM. Preserve it just like a UTF-8 CLI read.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  const candidates = files.flatMap((f) => {
    const path = external
      ? 'attached/' + f.name
      : f.webkitRelativePath?.split('/').slice(1).join('/') || f.name
    if (!eligible(path, external)) return []
    const parts = path.split('/')
    if (parts.length > MAX_DEPTH + 1) {
      budget.skip(path, 'directory depth limit')
      return []
    }
    return [{ f, path, parts }]
  })
  if (!external) candidates.sort((a, b) => comparePaths(a.parts, b.parts))
  for (let i = 0; i < candidates.length; i += 32) {
    // Read bounded batches in parallel, then admit them in traversal order.
    // A binary, unreadable or oversized candidate never uses another file's slot.
    const chunk = await Promise.all(
      candidates.slice(i, i + 32).map(async ({ f, path }) => {
        if (!budget.canRead(f.size)) return { path, size: f.size }
        try {
          const text = decoder.decode(await f.arrayBuffer())
          if (!text.includes('\0')) return { path, text, size: f.size }
        } catch {
          // The browser can lose access to an individual file during the read.
        }
        return { path, size: f.size }
      }),
    )
    for (const file of chunk) {
      if (!file || !budget.fits(file.path, file.size)) continue
      if (file.text === undefined) {
        budget.skip(file.path)
        continue
      }
      inputs.push({ path: file.path, text: file.text, external })
      budget.accept(file.size)
    }
  }
  if (!inputs.length)
    throw Error('No supported source or configuration files found. Choose another folder or file.')
  return { title: folder, inputs, warnings: budget.warnings() }
}
