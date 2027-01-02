import {
  openSync,
  opendirSync,
  closeSync,
  realpathSync,
  lstatSync,
  fstatSync,
  readSync,
  constants,
} from 'node:fs'
import { resolve, isAbsolute, relative, sep } from 'node:path'
import { safePath, validPart, batchSize } from '../src/engine/options.ts'

function stamp(s) {
  return [s.dev, s.ino, s.mtimeNs, s.ctimeNs, s.size].join(':')
}

// Only the configured server root is authoritative. Check each component and
// recheck the opened file so a changed link cannot redirect a delayed read.
export function localIO(base) {
  const root = realpathSync(base)
  if (!lstatSync(root).isDirectory()) throw Error('Choose a repository directory.')
  function checked(path) {
    const abs = path ? resolve(root, safePath(path)) : root
    const rel = relative(root, abs)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || realpathSync(abs) !== abs)
      throw Error('Unavailable path')
    return abs
  }
  return {
    async *list(path) {
      const dir = opendirSync(checked(path), { bufferSize: 128 })
      try {
        let batch = []
        for (let entry; (entry = dir.readSync());) {
          const name = entry.name
          if (!validPart(name)) continue
          try {
            const m = lstatSync(resolve(dir.path, name), { bigint: true })
            const kind = m.isSymbolicLink()
              ? 'link'
              : m.isDirectory()
                ? 'dir'
                : m.isFile()
                  ? 'file'
                  : 'special'
            batch.push([name, kind, Number(m.size), stamp(m)])
          } catch {
            batch.push([name, 'special', 0, ''])
          }
          if (batch.length === batchSize) {
            yield batch
            batch = []
          }
        }
        if (batch.length) yield batch
      } finally {
        dir.closeSync()
      }
    },
    async read(requests) {
      return requests.map(({ path, at, max, version }) => {
        let fd
        try {
          const abs = checked(path)
          const s = lstatSync(abs, { bigint: true })
          if (!s.isFile() || (version && version !== stamp(s))) return { error: 'changed' }
          fd = openSync(
            abs,
            constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
          )
          const before = fstatSync(fd, { bigint: true })
          if (!before.isFile() || stamp(s) !== stamp(before) || checked(path) !== abs)
            return { error: 'changed' }
          const size = Number(before.size)
          const length = Math.max(0, Math.min(max, size - at))
          const data = Buffer.alloc(length)
          let seen = 0
          while (seen < length) {
            const n = readSync(fd, data, seen, length - seen, at + seen)
            if (!n) break
            seen += n
          }
          if (seen !== length || stamp(fstatSync(fd, { bigint: true })) !== stamp(before))
            return { error: 'changed' }
          return { size, version: stamp(before), data }
        } catch {
          return { error: 'unavailable' }
        } finally {
          if (fd !== undefined) closeSync(fd)
        }
      })
    },
  }
}

// The browser owns its directory handle. Only a matching session can answer
// requests, using a bounded number of directory entries or bytes per message.
export function remoteIO(call, batch = false) {
  return {
    folders: batch
      ? async function* (dirs, policy) {
          let pending = dirs.map((dir) => ({ dir, cursor: undefined }))
          while (pending.length) {
            const folders = pending.map(({ dir, cursor }) => ({ path: dir.path, cursor }))
            const response = await call('folders', { folders, policy })
            policy = undefined
            if (!Array.isArray(response) || response.length !== pending.length)
              throw Error('Invalid folder batch.')
            const next = []
            for (const [i, page] of response.entries()) {
              const { dir } = pending[i]
              if (page?.error) {
                yield { dir, error: true }
                continue
              }
              if (!Array.isArray(page.items) || page.items.length > batchSize / pending.length)
                throw Error('Invalid folder entries.')
              if (page.items.length) yield { dir, items: page.items }
              if (page.cursor) next.push({ dir, cursor: page.cursor })
            }
            pending = next
          }
        }
      : undefined,
    async *list(path) {
      let cursor
      do {
        const page = await call('list', { path, cursor })
        if (!Array.isArray(page.items) || page.items.length > batchSize)
          throw Error('Folder unavailable')
        if (page.items.length) yield page.items
        cursor = page.cursor
      } while (cursor)
    },
    async read(requests) {
      const rows = await call('read', { requests })
      if (!Array.isArray(rows) || rows.length !== requests.length) throw Error('Invalid read')
      return rows.map((r, i) => {
        if (!r || r.error || typeof r.data !== 'string')
          return { error: r?.error === 'changed' ? 'changed' : 'unavailable' }
        const data = Buffer.from(r.data, 'base64')
        if (
          data.length > requests[i].max ||
          !Number.isSafeInteger(r.size) ||
          r.size < 0 ||
          typeof r.version !== 'string'
        )
          return { error: 'unavailable' }
        if (requests[i].version && requests[i].version !== r.version) return { error: 'changed' }
        return { data, size: r.size, version: r.version }
      })
    },
  }
}
