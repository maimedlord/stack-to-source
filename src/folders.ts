import type { Folder } from './analysis/importFiles'

export type FolderChoice = 'picker' | 'standard' | DataTransfer

type FolderPicker = (options: { mode: 'read' }) => Promise<Folder>
type PickerWindow = Window & { showDirectoryPicker?: FolderPicker }

export function canPickDirectory() {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function'
}

export async function pickDirectory(): Promise<Folder> {
  try {
    return await (window as PickerWindow).showDirectoryPicker!({ mode: 'read' })
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    throw Error(
      'Folder access was blocked. In Open repository, drop the folder or use the standard picker.',
    )
  }
}

// A dropped directory can also be read incrementally in browsers without a
// native directory picker. A reader may return multiple pages of entries.
function droppedDirectory(dir: FileSystemDirectoryEntry): Folder {
  return {
    kind: 'directory',
    name: dir.name,
    async *values() {
      const reader = dir.createReader()
      while (true) {
        const page = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        )
        if (!page.length) break
        for (const entry of page) {
          if (entry.isDirectory) yield droppedDirectory(entry as FileSystemDirectoryEntry)
          else if (entry.isFile)
            yield {
              kind: 'file' as const,
              name: entry.name,
              getFile: () =>
                new Promise<File>((resolve, reject) =>
                  (entry as FileSystemFileEntry).file(resolve, reject),
                ),
            }
        }
      }
    },
  }
}

export async function droppedFolder(transfer: DataTransfer): Promise<Folder> {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file')
  if (items.length !== 1) throw Error('Drop a single project folder to open it.')
  // Capture the entry during the drop event, before the browser clears the data.
  const item = items[0]
  const dir = item.webkitGetAsEntry?.()
  if (dir?.isDirectory) return droppedDirectory(dir as FileSystemDirectoryEntry)
  throw Error('Drop a folder here or select Choose a folder.')
}
