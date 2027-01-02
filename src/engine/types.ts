import type { Snapshot } from '../github/shared'
import type { Assessment, Monitor, Survey } from './planning'
import type { Category, EngineOptions, NodeType } from './options'
import type { Journey, JourneyStatus, Origin, Relation, Role, SymbolType } from '../model'

export type FolderHandle = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>
}
export type EngineRequest = {
  engine: true
  title: string
  options: EngineOptions
  handle?: FolderHandle
  repositoryId?: string
  snapshot?: Snapshot
  custom?: boolean
  restart?: boolean
}
export type Phase =
  | 'idle'
  | 'inventory'
  | 'assessment'
  | 'indexing'
  | 'linking'
  | 'analysis'
  | 'journeys'
  | 'mapping'
  | 'ready'
  | 'error'
export type Status = {
  title: string
  phase: Phase
  reviewPending: boolean
  assessment?: Assessment
  survey: Survey
  monitor: Monitor
  running: number
  step?: { done: number; total: number; unit: string }
  paused: boolean
  active: boolean
  epoch: number
  options: EngineOptions
  discovering: boolean
  overrides: string[]
  memory: number
  indexBytes?: number
  elapsed: number
  error?: string
  count: Record<
    | 'discovered'
    | 'folders'
    | 'eligible'
    | 'protected'
    | 'excluded'
    | 'metadata'
    | 'processed'
    | 'changed'
    | 'removed'
    | 'reused'
    | 'bytes'
    | 'indexed'
    | 'limited'
    | 'readable'
    | 'streamed'
    | 'binary'
    | 'oversized'
    | 'errors'
    | 'services'
    | 'symbols'
    | 'references'
    | 'relationships'
    | 'journeys'
    | 'browser'
    | 'verified'
    | 'windows'
    | 'reusedWindows'
    | 'limitedWindows'
    | 'failedWindows',
    number
  > & { partitioned: boolean }
}
export type Entry = {
  id: number
  path: string
  parent: number
  name: string
  kind: NodeType
  tag: Category
  included: number
  bytes: number
  version: string
  state: string
  lang: string
  lines: number | null
  total: number
  member?: { service: string; name: string; role: Role; port?: string }
  match?: string
  type?: string
  line?: number
}
export type Crumb = Pick<Entry, 'id' | 'path' | 'name'>
export type Page<T> = { rows: T[]; more: boolean; offset: number }
export type Inventory = Page<Entry> & { crumbs: Crumb[] }
export type JourneyRow = {
  id: number
  name: string
  status: JourneyStatus
  origin: Origin
  site: string
  line: number
}
export type Service = { id: string; name: string; total: number; role: Role; port?: string }
export type Architecture = Page<Service> & { technologies: { name: string; n: number }[] }
export type ViewOptions = {
  anchors?: number[]
  folder?: number
  all?: boolean
  offset?: number
  service?: string
  journey?: number
  file?: number
  line?: number
}
export type MapData = Inventory & {
  journey?: Journey
  previews?: Entry[]
  pageSize: number
  clipped: boolean
  symbols: { file: number; line: number; stop: number; kind: SymbolType; name: string }[]
  edges: {
    src: number
    dst: number
    kind: Relation
    weight: number
    name?: string
    line?: number
    srcLine?: number
    dstLine?: number
    proof?: number
  }[]
}
export type Position = { line?: number; at?: number; before?: number }
export type SourcePage = {
  id: number
  path: string
  lang: string
  bytes: number
  lines: number | null
  start: number
  next: number | null
  first: number
  text: string
  version: string
}
export type EngineTab = 'progress' | 'files' | 'services' | 'journeys' | 'resources'
