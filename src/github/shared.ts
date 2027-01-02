export type RefKind = 'branch' | 'release' | 'commit'
export type Ref = { kind: RefKind; value: string }
export type Location = 'library' | 'folder' | 'temporary'
export type Repo = {
  repo: string
  description: string
  language: string
  stars: number
  topics: string[]
  branch: string
  updated: string
  archived: boolean
}
export type Pinned = { repo: string; ref: Ref; sha: string }
export type Preview = Pinned & {
  token: string
  project: Repo
  compressed: number | null
  expanded: number | null
  count: number | null
  rough: boolean
  space: Space
  blocked?: string
  libraryBlocked?: string
}
export type Space = {
  library: string
  available: number | null
  temporary: number | null
  shared: boolean
  wsl: boolean
}
export type Saved = Pinned & {
  repositoryId: string
  id: string
  location: Location
  created: string
  file: string
  folder?: string
  bytes: number
  expanded: number
  count: number
  skipped: number
}
export type Download = Saved & {
  busy: boolean
  index: number
  problem?: string
}
export type Job = {
  ticket: string
  phase:
    | 'upload'
    | 'verified'
    | 'downloading'
    | 'checking'
    | 'extracting'
    | 'saving'
    | 'folder'
    | 'ready'
    | 'error'
  received: number
  total: number | null
  entries: number
  processed: number
  bytes: number
  saved?: Saved
  error?: string
}
export type Snapshot = { ticket: string; saved: Saved }
export type Search = {
  keywords: string
  language: string
  topic: string
  stars: number
  sort: 'match' | 'stars' | 'updated'
  page: number
}
export type Results = { rows: Repo[]; more: boolean; total: number; incomplete: boolean }
export type Choice = { name: string; label: string }
export const fullSHA = (sha: string) => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha)
export function validRepo(repo: string) {
  return (
    typeof repo === 'string' &&
    /^[a-z\d][a-z\d-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repo) &&
    !/\/\.{1,2}$/.test(repo)
  )
}
export function validateRef(ref: Ref) {
  if (
    !ref ||
    !['branch', 'release', 'commit'].includes(ref.kind) ||
    typeof ref.value !== 'string' ||
    !ref.value ||
    ref.value.length > 255 ||
    /[\s~^:?*[\\\x00-\x1f\x7f]|\.\.|@\{|^[-/.]|[/.]$|\/\/|\/\.|\.lock(?:\/|$)/.test(ref.value)
  )
    throw Error('Enter a valid branch, release tag or commit.')
  if (ref.kind === 'commit' && !/^[0-9a-f]{7,40}$/i.test(ref.value))
    throw Error('Enter a commit ID with 7 to 40 hexadecimal characters.')
  return ref
}
export function parseAddress(input: string): { repo: string; ref?: Ref } {
  const invalid = () => Error('Enter a public github.com repository URL or owner/repository.')
  if (typeof input !== 'string' || input.length > 700) throw invalid()
  const value = input.trim()
  if (/[\s\\\x00-\x1f\x7f]/.test(value)) throw invalid()
  const path = value
    .replace(/^(?:https:\/\/)?(?:www\.)?github\.com\//i, '')
    .replace(/[?#].*$/, '')
    .replace(/\/$/, '')
  const [owner, name, section, ...rest] = path.split('/')
  if (!name) throw invalid()
  const repo = owner + '/' + name.replace(/\.git$/i, '')
  if (!validRepo(repo)) throw invalid()
  if (section === undefined) return { repo }
  if (section === 'releases' && rest[0] === 'tag') rest.shift()
  else if (!['tree', 'commit'].includes(section)) throw invalid()
  let ref: string
  try {
    ref = decodeURIComponent(rest.join('/'))
  } catch {
    throw invalid()
  }
  return {
    repo,
    ref: validateRef({
      kind:
        section === 'commit' || (section === 'tree' && fullSHA(ref.toLowerCase()))
          ? 'commit'
          : section === 'tree'
            ? 'branch'
            : 'release',
      value: ref,
    }),
  }
}
export function githubLink(snapshot: Pinned, path?: string, line?: number) {
  if (!validRepo(snapshot.repo) || !fullSHA(snapshot.sha)) return
  const base = 'https://github.com/' + snapshot.repo
  if (!path) return base + '/tree/' + snapshot.sha
  const parts = path.split('/')
  if (parts.some((p) => !p || p === '.' || p === '..' || /[\\\x00-\x1f]/.test(p))) return
  return (
    base +
    '/blob/' +
    snapshot.sha +
    '/' +
    parts.map(encodeURIComponent).join('/') +
    (line && line > 0 && Number.isSafeInteger(line) ? '#L' + line : '')
  )
}
