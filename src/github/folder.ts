import type { Saved } from './shared'

type Folder = FileSystemDirectoryHandle & {
  requestPermission?: (options: { mode: 'read' | 'readwrite' }) => Promise<PermissionState>
}
type Picker = Window & {
  showDirectoryPicker?: (options: { mode: 'readwrite'; id: string }) => Promise<Folder>
}
type Target = { folder: Folder; handle: FileSystemFileHandle; modified: number }

export async function chooseLocation() {
  const picker = (window as Picker).showDirectoryPicker
  if (!picker)
    throw Error(
      'This browser cannot choose a writable folder. Use the local library or a temporary download.',
    )
  return picker.call(window, { mode: 'readwrite', id: 'github-downloads' })
}

async function handles<T>(id: string, action: 'read' | 'forget' | 'save', target?: Target) {
  const db = await new Promise<IDBDatabase>((ok, fail) => {
    const req = indexedDB.open('stack-to-source-downloads', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('files')
    req.onsuccess = () => ok(req.result)
    req.onerror = () => fail(Error('Cannot access the saved folder in this browser.'))
  })
  try {
    return await new Promise<T>((ok, fail) => {
      const tx = db.transaction('files', action === 'read' ? 'readonly' : 'readwrite')
      const store = tx.objectStore('files')
      const req =
        action === 'read' ? store.get(id) : action === 'save' ? store.put(target, id) : store.delete(id)
      tx.oncomplete = () => ok(req.result)
      tx.onabort = () => fail(Error('Cannot remember this folder. Try the local library.'))
    })
  } finally {
    db.close()
  }
}
export const forgetTarget = (id: string) => handles<void>(id, 'forget')
async function removeIfSame(folder: Folder, handle: FileSystemFileHandle, file: File) {
  const entry = await folder.getFileHandle(handle.name)
  if (!(await entry.isSameEntry(handle))) throw changed()
  const latest = await entry.getFile()
  if (latest.size !== file.size || latest.lastModified !== file.lastModified) throw changed()
  await folder.removeEntry(handle.name)
}
const changed = () => Error('The selected ZIP was modified or replaced. It has been left untouched.')

export async function saveZip(
  folder: Folder,
  record: Saved,
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onBytes: (n: number) => void,
) {
  const name = record.file
  if (!/^[\w.-]+\.zip$/.test(name)) throw Error('Invalid snapshot name.')
  try {
    await folder.getFileHandle(name)
    throw Error('A file with the same name already exists. Start a new download.')
  } catch (e) {
    if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e
  }
  signal.throwIfAborted()
  const handle = await folder.getFileHandle(name, { create: true })
  const empty = await handle.getFile()
  if (empty.size) throw changed()
  let file = empty
  try {
    const writer = await handle.createWritable()
    let bytes = 0
    await body
      .pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk)
            bytes += chunk.byteLength
            onBytes(bytes)
          },
        }),
      )
      .pipeTo(writer, { signal })
    file = await handle.getFile()
    if (file.size !== record.bytes || bytes !== record.bytes)
      throw Error('The ZIP could not be saved completely.')
    // A private browser may refuse persistent handles. Re-select the folder next time.
    await handles<void>(record.id, 'save', { folder, handle, modified: file.lastModified }).catch(
      () => {},
    )
  } catch (e) {
    await removeIfSame(folder, handle, empty).catch(() => {})
    throw e
  }
}

export async function getZip(record: Saved, remove: boolean) {
  const target = await handles<Target | undefined>(record.id, 'read').catch(() => undefined)
  const folder = target?.folder ?? (await chooseLocation())
  if (
    folder.requestPermission &&
    (await folder.requestPermission({ mode: remove ? 'readwrite' : 'read' })) !== 'granted'
  )
    throw Error('Allow access to the download folder and try again.')
  const handle = await folder.getFileHandle(record.file)
  const file = await handle.getFile()
  if (
    (target && (!(await handle.isSameEntry(target.handle)) || target.modified !== file.lastModified)) ||
    file.size !== record.bytes
  )
    throw changed()
  return {
    file,
    // Only call after the local server has checked the entire file against its original digest.
    remove: () => removeIfSame(folder, handle, file),
    remember: () =>
      target
        ? Promise.resolve()
        : handles<void>(record.id, 'save', { folder, handle, modified: file.lastModified }).catch(
            () => {},
          ),
  }
}
