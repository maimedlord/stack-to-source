// The CLI and file picker use the same allowlist. No repository files are executed.
const basename = (path: string) => path.split('/').at(-1)!
export const MAX_FILE = 512 * 1024
export const MAX_TOTAL = 24 * 1024 * 1024
export const MAX_COUNT = 3500
const ignoreDirs = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'target',
  '__pycache__',
  'coverage',
  'out',
  'tmp',
  'temp',
  'bin',
  'obj',
  'venv',
  'env',
  'bower_components',
  'generated',
  'site-packages',
  'playwright-report',
  'test-results',
])
const excluded =
  /(?:^\.|\.(?:key|p12|pem|pfx|keystore|jks|kdbx)$|^id_rsa|^id_ed25519|secret|credential|^password|^private[-_]key|^token[s]?\.|^package-lock\.json$|^pnpm-lock\.yaml$|^yarn\.lock$|\.min\.(?:js|css|mjs)$|\.map$)/i
const supported =
  /\.(?:pyi?|jsx?|tsx?|[cm][jt]s|css|s[ac]ss|html?|vue|svelte|jsonc?|ya?ml|toml|xml|go|rs|rb|java|cs|fs|c|h|cpp|cc|hpp|kt|php|scala|swift|sh|ps1|lua|ex|exs|clj|sql|graphql|proto|tf|ini|conf|cfg|cnf|service|socket|properties|md|mdx|txt|dart|zig|nginx)$/i
export const skipDir = (name: string) => name.startsWith('.') || ignoreDirs.has(name.toLowerCase())
export function eligible(path: string, external = false) {
  const parts = path.replaceAll('\\', '/').split('/')
  const name = basename(parts.join('/'))
  return (
    !!name &&
    !parts.some((p) => !p || p === '..' || p === '.') &&
    !parts.slice(0, -1).some(skipDir) &&
    !excluded.test(name) &&
    (external ||
      supported.test(name) ||
      /^(?:Dockerfile|Containerfile|Makefile|Procfile|Gemfile|Caddyfile)(?:\..*)?$/i.test(name))
  )
}
export function language(path: string) {
  const ext = path.split('.').pop()!.toLowerCase()
  if (Object.hasOwn(Object.prototype, ext)) return 'Text'
  return (
    (
      {
        ts: 'TypeScript',
        mts: 'TypeScript',
        cts: 'TypeScript',
        tsx: 'TSX',
        jsx: 'JSX',
        js: 'JavaScript',
        cjs: 'JavaScript',
        mjs: 'JavaScript',
        py: 'Python',
        pyi: 'Python',
        sql: 'SQL',
        service: 'systemd',
        socket: 'systemd',
        conf: /nginx/i.test(path) ? 'Nginx' : 'Config',
        yaml: 'YAML',
        yml: 'YAML',
        md: 'Markdown',
        json: 'JSON',
        css: 'CSS',
        html: 'HTML',
        rs: 'Rust',
        go: 'Go',
        rb: 'Ruby',
        java: 'Java',
        cs: 'C#',
        cpp: 'C++',
        sh: 'Shell',
        php: 'PHP',
        vue: 'Vue',
        toml: 'TOML',
      } as Record<string, string>
    )[ext] || (ext.length < 9 ? ext.toUpperCase() : 'Text')
  )
}
