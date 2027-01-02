// Run the actual loopback viewer with a private home and deterministic public GitHub responses.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeGitHub } from './github.mjs'
const home = mkdtempSync(join(tmpdir(), 'stack-to-source-github-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.on('exit', () => rmSync(home, { recursive: true, force: true }))
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
globalThis.fetch = fakeGitHub().request
await import('../../server.mjs')
