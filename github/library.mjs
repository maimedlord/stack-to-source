import { homedir, release } from 'node:os'
import { basename, join, resolve, dirname } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { copyFile, lstat, open, unlink } from 'node:fs/promises'
import { deleteIndex, indexPath, privateCache } from '../engine/store.mjs'
import { changed, free, transfer, limits } from './archive.mjs'
import { validRepo, fullSHA } from '../src/github/shared.ts'

export const identifier = () => randomBytes(16).toString('hex')
const validID = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)
export const indexKey = (id) =>
  createHash('sha256')
    .update('download:' + id)
    .digest('hex')
const indexFile = (id) => indexPath(undefined, indexKey(id))
const missing = () => Error('This download is no longer in the library.')
const busy = () => Error('This download is in use. End its session first.')
function filename({ id, repo, sha }) {
  if (!validID(id) || !validRepo(repo) || !fullSHA(sha)) throw missing()
  return repo.replace('/', '-') + '-' + sha.slice(0, 10) + '-' + id.slice(0, 16) + '.zip'
}
function stamp(st) {
  if (!st.isFile() || st.nlink !== 1) throw changed()
  return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':')
}
function present(dir) {
  let path = dir
  while (!existsSync(path)) {
    if (dirname(path) === path) throw Error('Storage is unavailable.')
    path = dirname(path)
  }
  return path
}
function cacheDir() {
  // Use the engine's private, owner-only cache and keep the catalog outside the downloads folder.
  const cache = privateCache()
  const dir = join(cache, 'github')
  mkdirSync(dir, { mode: 0o700, recursive: true })
  const m = lstatSync(dir)
  if (!m.isDirectory() || (process.getuid && (m.uid !== process.getuid() || m.mode & 0o077)))
    throw Error('The download catalog needs a private, owner-only directory.')
  return realpathSync(dir)
}
export function publicRecord({ digest, stamp, base, ...value }) {
  return value
}

export class Library {
  constructor(base) {
    this.destination = resolve(base || join(homedir(), 'Downloads', 'Stack to Source'))
    this.label = base ? this.destination : '~/Downloads/Stack to Source'
    this.dir = cacheDir()
  }
  space() {
    const dir = present(this.destination)
    return {
      library: this.label,
      available: free(dir),
      temporary: free(this.dir),
      shared: statSync(dir).dev === statSync(this.dir).dev,
      wsl:
        process.platform === 'linux' && (/microsoft/i.test(release()) || !!process.env.WSL_DISTRO_NAME),
    }
  }
  record(id) {
    if (!validID(id)) throw missing()
    return join(this.dir, id + '.json')
  }
  read(id) {
    try {
      const file = this.record(id)
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > 16384) throw missing()
      const row = JSON.parse(readFileSync(file, 'utf8'))
      if (
        row.id !== id ||
        row.file !== filename(row) ||
        !['library', 'folder'].includes(row.location) ||
        !/^[a-f0-9]{64}$/.test(row.digest)
      )
        throw missing()
      return row
    } catch {
      throw missing()
    }
  }
  path(row) {
    if (row.location !== 'library' || row.base !== this.destination)
      throw Error('Reopen the viewer with the original download location.')
    if (!existsSync(this.destination) || realpathSync(this.destination) !== this.destination)
      throw Error('The download location moved or is unavailable.')
    return join(this.destination, filename(row))
  }
  lockPath(id) {
    return this.record(id) + '.lock'
  }
  inUse(id) {
    const path = this.lockPath(id)
    try {
      const pid = Number(readFileSync(path, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid < 1) return true
      try {
        process.kill(pid, 0)
      } catch (err) {
        if (err.code === 'ESRCH') {
          unlinkSync(path)
          return false
        }
      }
      return true
    } catch (error) {
      return error.code !== 'ENOENT'
    }
  }
  lock(id) {
    if (this.inUse(id)) throw busy()
    const path = this.lockPath(id)
    try {
      writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 })
    } catch {
      throw busy()
    }
    let done = false
    return () => {
      if (done) return
      done = true
      try {
        unlinkSync(path)
      } catch {
        /* A missing lock is already released. */
      }
    }
  }
  list() {
    const rows = []
    for (const name of readdirSync(this.dir)) {
      if (!/^[0-9a-f]{32}\.json$/.test(name)) continue
      let row
      try {
        row = this.read(name.slice(0, 32))
      } catch {
        continue
      }
      const value = publicRecord(row)
      value.busy = this.inUse(row.id)
      value.index = 0
      const index = indexFile(row.id)
      for (const suffix of ['', '-journal', '-shm', '-wal']) {
        try {
          const info = lstatSync(index + suffix)
          if (info.isFile()) value.index += info.size
        } catch {
          /* no saved index */
        }
      }
      if (row.location === 'library') {
        try {
          if (stamp(lstatSync(this.path(row))) !== row.stamp) throw changed()
        } catch (e) {
          value.problem = e.code ? 'The ZIP is missing or unreadable.' : e.message
        }
      }
      rows.push(value)
    }
    return rows.sort((a, b) => b.created.localeCompare(a.created))
  }
  describe(pinned, id, location, folder, meta) {
    return {
      ...pinned,
      id,
      repositoryId: createHash('sha256')
        .update('settings:github:' + pinned.repo.toLowerCase())
        .digest('hex'),
      location,
      folder: location === 'folder' ? folder : this.label,
      created: new Date().toISOString(),
      file: filename({ ...pinned, id }),
      ...meta,
    }
  }
  async keep(row, zip, signal) {
    signal.throwIfAborted()
    if (row.location === 'temporary') return
    if (row.location === 'library') {
      const base = this.destination
      if (realpathSync(present(base)) !== present(base))
        throw Error('Choose a download directory without symbolic links.')
      mkdirSync(base, { recursive: true, mode: 0o700 })
      row.base = base
      const path = this.path(row)
      const room = free(base)
      if (room !== null && room < limits.reserve + row.bytes)
        throw Error('Not enough free space to save the ZIP.')
      await copyFile(zip, path, constants.COPYFILE_EXCL)
      row.stamp = stamp(await lstat(path))
    }
    try {
      signal.throwIfAborted()
      writeFileSync(this.record(row.id), JSON.stringify(row), { flag: 'wx', mode: 0o600 })
    } catch (error) {
      if (row.location === 'library') await this.removeZip(row)
      throw error
    }
  }
  async verify(row, destination, signal, progress) {
    const path = this.path(row)
    if (stamp(await lstat(path)) !== row.stamp) throw changed()
    const handle = await open(
      path,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    try {
      if (stamp(await handle.stat()) !== row.stamp) throw changed()
      await transfer(handle.createReadStream({ autoClose: false }), destination, signal, progress, row)
      if (stamp(await lstat(path)) !== row.stamp) throw changed()
    } finally {
      await handle.close()
    }
  }
  async removeZip(row) {
    const path = this.path(row)
    if (stamp(await lstat(path)) !== row.stamp || basename(path) !== filename(row)) throw changed()
    await unlink(path)
  }
  // Delete only the registered file and its own index. No parent directory is removed.
  async remove(row, forget, signal) {
    if (!forget && row.location === 'library') {
      await this.verify(row, undefined, signal, {})
      signal.throwIfAborted()
      await this.removeZip(row)
    }
    deleteIndex(indexFile(row.id))
    await unlink(this.record(row.id))
  }
}
