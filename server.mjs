import { engineOptions } from './src/engine/options.ts'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { readFile, lstat, readdir, realpath, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve, relative, sep, join, basename, extname, isAbsolute } from 'node:path'
import { parseArgs } from 'node:util'
import { compareNames, eligible, skipDir, ImportBudget, MAX_DEPTH } from './src/analysis/filter.ts'

const options = {
  repo: { type: 'string' },
  downloads: { type: 'string' },
  large: { type: 'boolean' },
  scope: { type: 'string' },
  memory: { type: 'string' },
  workers: { type: 'string' },
  persist: { type: 'boolean' },
  watch: { type: 'boolean' },
  'no-stream': { type: 'boolean' },
  'no-journeys': { type: 'boolean' },
  config: { type: 'string', multiple: true, default: [] },
  port: { type: 'string', default: '4173' },
  help: { type: 'boolean', short: 'h' },
  stop: { type: 'boolean' },
}
const { values: opts } = parseArgs({ options })
if (opts.help) {
  console.log(
    'Usage: npm start -- [--repo path] [--config path ...] [--port 4173] [--downloads directory] [--stop]\nOptional engine: --large --repo path [--scope application|extended|dependencies|complete] [--memory MiB] [--workers N] [--watch] [--persist] [--no-stream] [--no-journeys]\nThe viewer listens on loopback only. It does not execute repository code.',
  )
  process.exit(0)
}
const port = Number(opts.port)
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Choose a port from 1024 to 65535.')
const appPath = fileURLToPath(import.meta.url)
const runtime = fileURLToPath(new URL('./.cache/', import.meta.url))
const record = (number) => join(runtime, 'stack-to-source-' + number + '.json')
function processStamp(pid) {
  // Use the kernel start time to distinguish a stale PID from a later process.
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8')
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]
}
// Only use this installation's own live Linux process records. Never probe a
// network port or take a path or process ID from a browser.
function runningViewer(number) {
  try {
    const file = record(number)
    const meta = lstatSync(file)
    if (!meta.isFile() || meta.uid !== process.getuid() || meta.size > 512) return
    const { pid, start } = JSON.parse(readFileSync(file, 'utf8'))
    if (!Number.isSafeInteger(pid) || pid <= 1 || processStamp(pid) !== start) return
    const proc = '/proc/' + pid
    const root = readlinkSync(proc + '/cwd')
    const args = readFileSync(proc + '/cmdline', 'utf8')
      .split('\0')
      .slice(0, -1)
    if (
      lstatSync(proc).uid !== process.getuid() ||
      readlinkSync(proc + '/exe') !== process.execPath ||
      !args[1] ||
      resolve(root, args[1]) !== appPath
    )
      return
    const { values } = parseArgs({ args: args.slice(2), options })
    if (Number(values.port) !== number || values.stop || values.help) return
    return { pid, title: values.repo ? basename(resolve(root, values.repo)) : undefined }
  } catch {
    // Stale processes and unreadable records are never candidates.
  }
}
async function runningProjects() {
  if (process.platform !== 'linux') return []
  const projects = []
  for (const file of await readdir(runtime).catch(() => [])) {
    const number = Number(/^stack-to-source-([1-9]\d{3,4})\.json$/.exec(file)?.[1])
    if (!Number.isInteger(number) || number === port || number < 1024 || number > 65535) continue
    const viewer = runningViewer(number)
    if (viewer?.title) projects.push({ title: viewer.title, port: number })
  }
  return projects.sort((a, b) => a.port - b.port)
}
if (opts.stop) {
  if (process.platform !== 'linux')
    throw new Error('Use Ctrl+C in the terminal where you started the viewer.')
  const viewer = runningViewer(port)
  let running = false
  if (viewer) {
    try {
      process.kill(viewer.pid, 'SIGTERM')
      running = true
    } catch (err) {
      if (err.code !== 'ESRCH') throw err
    }
  }
  console.log(
    running
      ? 'Stopped Stack to Source on port ' + port + '.'
      : 'No matching Stack to Source process on port ' + port + '.',
  )
  process.exit(0)
}
const folder = opts.repo ? await realpath(opts.repo) : undefined
if (folder && !(await stat(folder)).isDirectory()) throw new Error('--repo must point to a directory.')
if (opts.large && (!folder || opts.config.length))
  throw Error('Use --large with --repo and without external --config files.')
if (
  !opts.large &&
  ['scope', 'workers', 'memory', 'watch', 'persist', 'no-stream', 'no-journeys'].some(
    (k) => opts[k] !== undefined,
  )
)
  throw Error('Engine settings require --large --repo path.')
const engineDefaults = opts.large
  ? engineOptions({
      scope: opts.scope ?? 'application',
      workers: Number(opts.workers ?? 2),
      memory: Number(opts.memory ?? 1024),
      watch: !!opts.watch,
      persist: !!opts.persist,
      stream: !opts['no-stream'],
      journeys: !opts['no-journeys'],
    })
  : undefined
const extras = await Promise.all(opts.config.map((p) => realpath(p)))
const base = fileURLToPath(new URL('./dist/', import.meta.url))
try {
  await stat(join(base, 'index.html'))
} catch {
  throw Error('Run npm run build first.')
}

// Trusted paths come only from CLI arguments, never from a network request.
async function scan() {
  const inputs = []
  const budget = new ImportBudget()
  async function add(abs, path, external = false) {
    if (!eligible(path, external)) return
    try {
      const meta = await lstat(abs)
      if (!meta.isFile()) return budget.skip(path)
      if (!budget.fits(path, meta.size)) return
      const resolved = await realpath(abs)
      if (!external) {
        const rel = relative(folder, resolved)
        if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) {
          return budget.skip(path)
        }
      }
      const buf = await readFile(resolved)
      if (!budget.fits(path, buf.length)) return
      if (buf.includes(0)) return budget.skip(path)
      inputs.push({ path, text: buf.toString('utf8'), external })
      budget.accept(buf.length)
    } catch {
      budget.skip(path)
    }
  }
  async function walk(abs, depth = 0) {
    if (depth > MAX_DEPTH) {
      budget.skip(relative(folder, abs), 'directory depth limit')
      return
    }
    let entries
    try {
      entries = await readdir(abs, { withFileTypes: true })
    } catch {
      budget.skip(relative(folder, abs))
      return
    }
    entries.sort((a, b) => compareNames(a.name, b.name))
    for (const e of entries) {
      if (e.isSymbolicLink()) continue
      const file = join(abs, e.name)
      if (e.isDirectory() && !skipDir(e.name)) {
        await walk(file, depth + 1)
      } else if (e.isFile()) await add(file, relative(folder, file).split(sep).join('/'))
    }
  }
  for (const [i, extra] of extras.entries())
    await add(extra, 'attached/' + i + '/' + basename(extra), true)
  if (folder) await walk(folder)
  const warnings = budget.warnings()
  if (!inputs.length) throw Error('No supported sources or configurations found in the selected paths.')
  return JSON.stringify({
    title: folder ? basename(folder) : 'Services',
    inputs,
    warnings,
    repositoryId: createHash('sha256')
      .update('settings:' + (folder ?? JSON.stringify(extras)))
      .digest('hex'),
  })
}
const types = {
  '.js': 'text/javascript; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
}
const hosts = ['127.0.0.1:' + port, 'localhost:' + port]
let activeScan, github
const server = createServer(async (req, res) => {
  function send(status, body = '', mime = 'text/plain; charset=utf-8', localWorker = false) {
    res.writeHead(status, {
      'Content-Type': mime,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': localWorker
        ? "default-src 'none'; connect-src http://127.0.0.1:*;"
        : "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; form-action 'none'",
    })
    res.end(body)
  }
  try {
    const host = req.headers.host
    if (!hosts.includes(host) || (req.headers.origin && req.headers.origin !== 'http://' + host))
      return send(403, 'Use this server directly on localhost.')
    const pathname = new URL(req.url, 'http://' + host).pathname
    if (pathname === '/api/engine' || pathname === '/api/github' || pathname === '/api/ai') {
      if (req.method !== 'POST') return send(405)
      if (
        req.headers['x-stack-to-source-local'] !== '1' ||
        !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])
      )
        return send(403)
      if (pathname === '/api/ai') {
        const { aiRequest } = await import('./ai/gateway.mjs')
        return await aiRequest(req, res, send)
      }
      if (pathname === '/api/github') {
        github ??= await import('./github/http.mjs')
        return await github.githubRequest(req, res, send, opts.downloads)
      }
      const { engineRequest } = await import('./engine/host.mjs')
      return await engineRequest(
        req,
        send,
        opts.large ? folder : undefined,
        engineDefaults,
        github ? () => github.downloads(opts.downloads) : undefined,
      )
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405)
    if (pathname === '/api/project' || pathname === '/api/viewers') {
      if (
        req.headers['x-stack-to-source-local'] !== '1' ||
        !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site'])
      )
        return send(403)
      if (pathname === '/api/viewers')
        return send(200, JSON.stringify(await runningProjects()), 'application/json; charset=utf-8')
      if (!folder && !extras.length) return send(204)
      if (opts.large)
        return send(
          200,
          JSON.stringify({
            engine: true,
            title: basename(folder),
            repositoryId: createHash('sha256')
              .update('settings:' + folder)
              .digest('hex'),
            custom: opts.memory !== undefined || opts.workers !== undefined,
            options: engineDefaults,
          }),
          'application/json; charset=utf-8',
        )
      activeScan ??= scan().finally(() => {
        activeScan = undefined
      })
      return send(200, await activeScan, 'application/json; charset=utf-8')
    }
    const path = pathname === '/' ? '/index.html' : pathname === '/guide' ? '/guide.html' : pathname
    if (
      !/^\/(?:index\.html|guide\.html|ai-loopback\.js|stack-to-source\.svg|license\.txt|third-party-notices\.txt|assets\/[\w.-]+\.(?:js|css|woff2|svg))$/.test(
        path,
      )
    )
      return send(404)
    const payload = await readFile(resolve(base, '.' + path))
    return send(200, payload, types[extname(path)], path === '/ai-loopback.js')
  } catch (err) {
    if (err.code === 'ENOENT') return send(404)
    console.error('Load failed:', err.message)
    return send(500, 'Unable to load local project.')
  }
})
server.on('error', (e) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? 'Port ' + port + ' is busy. Try another port with --port 4174.'
      : e.message,
  )
  process.exitCode = 1
})
server.listen(port, '127.0.0.1', () => {
  if (process.platform === 'linux') {
    mkdirSync(runtime, { recursive: true, mode: 0o700 })
    writeFileSync(record(port), JSON.stringify({ pid: process.pid, start: processStamp(process.pid) }), {
      mode: 0o600,
    })
  }
  console.log('Stack to Source running at http://127.0.0.1:' + port + '/')
  if (folder) console.log('Repository:', folder)
  if (extras.length) console.log('Additional service files:', extras.length)
})
