export type Scope = 'application' | 'extended' | 'dependencies' | 'complete'
export type EngineOptions = {
  scope: Scope
  memory: number
  workers: number
  persist: boolean
  watch: boolean
  stream: boolean
  journeys: boolean
}
export const defaults: EngineOptions = {
  scope: 'application',
  memory: 1024,
  workers: 2,
  persist: false,
  watch: false,
  stream: true,
  journeys: true,
}
export const scopes: Record<Scope, string> = {
  application: 'Application',
  extended: 'Extended',
  dependencies: 'Dependencies',
  complete: 'Complete',
}
export const scopeDetail: Record<Scope, string> = {
  application: 'First-party source and configuration',
  extended: 'Application plus tests and documentation',
  dependencies: 'Extended plus third-party libraries',
  complete: 'All accessible files, including generated files and build output',
}
export function engineOptions(raw: Partial<EngineOptions> = {}): EngineOptions {
  const o = { ...defaults, ...raw }
  if (!Object.hasOwn(scopes, o.scope) || typeof o.scope !== 'string')
    throw Error('Choose a valid analysis scope.')
  if (!Number.isInteger(o.memory) || o.memory < 256 || o.memory > 8192)
    throw Error('Choose a memory budget from 256 to 8192 MiB.')
  if (
    !Number.isInteger(o.workers) ||
    o.workers < 1 ||
    o.workers > 8 ||
    o.workers > Math.floor(o.memory / 128)
  )
    throw Error('Allow at least 128 MiB per worker and choose between 1 and 8 workers.')
  for (const k of ['persist', 'watch', 'stream', 'journeys'] as const)
    if (typeof o[k] !== 'boolean') throw Error('Invalid engine option.')
  return Object.fromEntries(
    Object.keys(defaults).map((k) => [k, o[k as keyof EngineOptions]]),
  ) as EngineOptions
}
export type Category = 'source' | 'extra' | 'dependency' | 'generated' | 'protected' | 'other'
export type NodeType = 'file' | 'dir' | 'link' | 'special'
export const validPart = (name: string) =>
  !!name && name !== '.' && name !== '..' && !/[/\\\0]/.test(name)
export function safePath(path: string) {
  if (typeof path !== 'string' || path.length > 16384 || !path.split('/').every(validPart))
    throw Error('Invalid relative path.')
  return path
}
// Classification also runs in the browser before responding to a local read request.
export function protectedPath(path: string) {
  return /(?:^|\/)(?:\.(?:git|hg|svn|ssh|gnupg|aws|azure|kube|docker|config|npmrc|pypirc|netrc|vault|env[^/]*)|(?:id_(?:rsa|ed25519|ecdsa|dsa)|\.?netrc|\.?htpasswd|token[s]?|passwd|passwords?|private[-_]?key)(?:\..*)?|[^/]*(?:secret|credential)[^/]*|[^/]*\.(?:pem|p12|key|pfx|keystore|jks|kdbx))(?=\/|$)/i.test(
    path,
  )
}
export function category(path: string, dir: boolean, supported: boolean): Category {
  if (protectedPath(path)) return 'protected'
  if (
    /(^|\/)(node_modules|vendor|\.?venv|\.?env|bower_components|site-packages|\.yarn|\.pnpm|third[-_]?party|external)(\/|$)/i.test(
      path,
    )
  )
    return 'dependency'
  if (
    /(^|\/)(dist|out|target|__pycache__|build|bin|obj|generated|coverage|test-results|tmp|temp|playwright-report|\.[^/]+)(\/|$)|\.min\.(js|css|mjs)$|\.map$|(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/i.test(
      path,
    )
  )
    return 'generated'
  if (
    /(^|\/)(docs?|tests?|testing|specs?|__tests__|e2e|fixtures|examples?|benchmarks?)(\/|$)|(^|\/)test_[^/]*\.py$|(?:_test|\.test|\.spec)\.[^.]+$|\.(?:mdx?|txt|rst)$/i.test(
      path,
    )
  )
    return 'extra'
  return dir || supported ? 'source' : 'other'
}
export function inScope(tag: Category, scope: Scope) {
  return (
    tag !== 'protected' &&
    (scope === 'complete' ||
      tag === 'source' ||
      (tag === 'extra' && scope !== 'application') ||
      (tag === 'dependency' && scope === 'dependencies'))
  )
}
export const blockSize = 128 * 1024
export const batchSize = 512
export function parseLimit(memory: number) {
  return Math.min(4 * 1024 * 1024, memory * 1024)
}
export const defaultReadSize = 256 * 1024
