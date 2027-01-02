import { batchSize, category, inScope, protectedPath, safePath, validPart, type Scope } from './options'
import { eligible } from '../analysis/filter'
import type { FolderHandle } from './types'

function key() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
function database(preferences: boolean) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(
      preferences ? 'stack-to-source-preferences' : 'stack-to-source-folders',
      1,
    )
    req.onupgradeneeded = () => req.result.createObjectStore('identities')
    req.onerror = () => reject(Error('Storage is unavailable. Use a private session.'))
    req.onsuccess = () => resolve(req.result)
  })
}
async function save(db: IDBDatabase, id: string, folder?: FolderHandle) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('identities', 'readwrite')
    const store = tx.objectStore('identities')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(Error('Unable to save folder identity. Use a private session.'))
    if (folder) store.put(folder, id)
    else store.delete(id)
  })
}
// Names alone are ambiguous. Only reuse an opt-in index for the same entry.
// A reopened project always starts with an explicit picker grant.
// Keep resource preferences independent from the saved index. Clearing one
// must not lose the key needed to reopen or clear the other.
export async function folderIdentity(
  folder: FolderHandle,
  options: { preferences?: boolean; lookup?: boolean } = {},
) {
  const db = await database(!!options.preferences)
  try {
    const entries = await new Promise<[string, FolderHandle][]>((resolve, reject) => {
      const out: [string, FolderHandle][] = []
      const request = db.transaction('identities').objectStore('identities').openCursor()
      request.onerror = () => reject(Error('Could not load saved folder identities.'))
      request.onsuccess = () => {
        const c = request.result
        if (!c) {
          resolve(out)
          return
        }
        out.push([String(c.key), c.value])
        c.continue()
      }
    })
    for (const [id, handle] of entries) if (await folder.isSameEntry(handle)) return id
    if (options.lookup) return undefined
    const id = key()
    await save(db, id, folder)
    return id
  } finally {
    db.close()
  }
}
export async function forgetIdentity(id: string, preferences = false) {
  const db = await database(preferences)
  try {
    await save(db, id)
  } finally {
    db.close()
  }
}
type Row = [string, 'dir' | 'file' | 'special', number, string]
type Request = { path: string; version: string; at: number; max: number; reveal?: boolean }
export type Pull = {
  io: number
  op: 'read' | 'folders'
  args: {
    folders: { path: string; cursor?: string }[]
    policy?: { scope: Scope; overrides: string[] }
    requests: Request[]
  }
  idle?: boolean
}
const stamp = (file: File) => file.size + ':' + file.lastModified
function encode(bytes: Uint8Array) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}
export class BrowserFolder {
  root: FolderHandle
  private cursors = new Map<
    string,
    { path: string; iterator: AsyncIterator<FileSystemDirectoryHandle | FileSystemFileHandle> }
  >()
  private dirs = new Map<string, FileSystemDirectoryHandle>()
  private scope: Scope = 'application'
  private overrides: string[] = []
  revealed?: string
  constructor(root: FolderHandle) {
    this.root = root
  }
  private remember(path: string, dir: FileSystemDirectoryHandle) {
    if (this.dirs.size >= 256) this.dirs.delete(this.dirs.keys().next().value!)
    this.dirs.set(path, dir)
  }
  private async directory(path: string) {
    if (!path) return this.root
    safePath(path)
    const cached = this.dirs.get(path)
    if (cached) return cached as FolderHandle
    let current: FileSystemDirectoryHandle = this.root
    let prefix = ''
    for (const segment of path.split('/')) {
      prefix = prefix ? prefix + '/' + segment : segment
      current = this.dirs.get(prefix) ?? (await current.getDirectoryHandle(segment))
      this.remember(prefix, current)
    }
    return current as FolderHandle
  }
  private async list(path: string, cursor: string | undefined, limit: number) {
    const id = cursor ?? key()
    if (!cursor) {
      const dir = await this.directory(path)
      this.cursors.set(id, { path, iterator: dir.values()[Symbol.asyncIterator]() })
    }
    const current = this.cursors.get(id)
    if (!current || current.path !== path) throw Error('Stale folder cursor.')
    const items: Row[] = []
    const leaves: [number, FileSystemFileHandle][] = []
    while (items.length < limit) {
      const n = await current.iterator.next()
      if (n.done) {
        this.cursors.delete(id)
        break
      }
      const f = n.value
      if (!validPart(f.name)) continue
      const name = path ? path + '/' + f.name : f.name
      if (f.kind === 'file') {
        const tag = category(name, false, eligible(f.name))
        if (
          tag !== 'protected' &&
          (inScope(tag, this.scope) ||
            this.overrides.some((p) => name === p || name.startsWith(p + '/')))
        )
          leaves.push([items.length, f])
        items.push([f.name, 'file', -1, ''])
      } else {
        this.remember(name, f)
        items.push([f.name, 'dir', 0, ''])
      }
    }
    // Never stat excluded files just to inventory them. Only in-scope leaves
    // need a version before analysis, and metadata requests are bounded.
    const batch = Math.max(1, Math.min(16, Math.floor(limit / 12)))
    for (let i = 0; i < leaves.length; i += batch)
      await Promise.all(
        leaves.slice(i, i + batch).map(async ([j, f]) => {
          try {
            const meta = await f.getFile()
            items[j] = [f.name, 'file', meta.size, stamp(meta)]
          } catch {
            items[j] = [f.name, 'special', 0, '']
          }
        }),
      )
    return { items, cursor: this.cursors.has(id) ? id : undefined }
  }
  private async read({ path, at, max, version, reveal }: Request) {
    try {
      const parts = safePath(path).split('/')
      if (protectedPath(path) && (!reveal || this.revealed !== path)) throw Error()
      if (
        !Number.isSafeInteger(at) ||
        at < 0 ||
        !Number.isSafeInteger(max) ||
        max < 0 ||
        max > 4 * 1024 * 1024
      )
        throw Error()
      const name = parts.pop()!
      const dir = await this.directory(parts.join('/'))
      const handle = await dir.getFileHandle(name)
      const file = await handle.getFile()
      if (version && version !== stamp(file)) return { error: 'changed' }
      if (!max) return { version: stamp(file), size: file.size, data: '' }
      const bytes = new Uint8Array(await file.slice(at, at + max).arrayBuffer())
      return { version, size: file.size, data: encode(bytes) }
    } catch {
      return { error: 'unavailable' }
    }
  }
  async respond({ op, args }: Pull) {
    if (op === 'folders') {
      if (args.policy) {
        this.scope = args.policy.scope
        this.overrides = args.policy.overrides
        this.dirs.clear()
        this.cursors.clear()
      }
      if (!args.folders.length || args.folders.length > 16) throw Error('Invalid folder batch.')
      const n = Math.floor(batchSize / args.folders.length)
      return Promise.all(
        args.folders.map(({ path, cursor }) =>
          this.list(path, cursor, n).catch(() => ({ error: true })),
        ),
      )
    }
    if (
      op !== 'read' ||
      args.requests.length > 24 ||
      args.requests.reduce((n, q) => n + q.max, 0) > 4 * 1024 * 1024
    )
      throw Error('Invalid read request.')
    return Promise.all(args.requests.map((q) => this.read(q)))
  }
}
