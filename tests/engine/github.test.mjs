import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, readFile, readdir, writeFile, symlink, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { Readable } from 'node:stream'
import { indexPath } from '../../engine/store.mjs'
import { Downloads } from '../../github/jobs.mjs'
import { identifier, indexKey } from '../../github/library.mjs'
import { PublicGitHub } from '../../github/remote.mjs'
import { archiveIO, unpack, transfer, limits } from '../../github/archive.mjs'
import { parseAddress, validateRef, githubLink } from '../../src/github/shared.ts'
import { initial, later, zip, fakeGitHub } from '../fixtures/github.mjs'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sts-public-'))
  const old = process.env.HOME
  const profile = process.env.USERPROFILE
  process.env.HOME = dir
  process.env.USERPROFILE = dir
  const fake = fakeGitHub()
  const service = new Downloads(join(dir, 'own-library'), new PublicGitHub(fake.request))
  const call = (...args) => service.call(...args)
  t.after(async () => {
    clearInterval(service.timer)
    for (const job of service.jobs.values()) if (!job.attached) await job.stop()
    if (old === undefined) delete process.env.HOME
    else process.env.HOME = old
    if (profile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = profile
    await rm(dir, { recursive: true, force: true })
  })
  const plan = (name = 'shop') => call('inspect', { address: 'fixture/' + name })
  async function download(name = 'shop', location = 'library') {
    return call('download', { location, token: (await plan(name)).token })
  }
  async function done(state, ok = true) {
    await service.lookup(state.ticket).task
    const result = await call('status', state)
    if (ok) assert.equal(result.phase, 'ready', result.error)
    return result
  }
  return { dir, service, call, fake, plan, download, done }
}
const signal = new AbortController().signal

test('public GitHub addresses, revisions and pinned, escaped source links', () => {
  assert.deepEqual(parseAddress('https://github.com/octo/demo.git/'), { repo: 'octo/demo' })
  assert.equal(parseAddress('github.com/octo/demo/tree/my%2Fbranch').ref.value, 'my/branch')
  assert.equal(parseAddress('octo/demo/releases/tag/1.0.0').ref.kind, 'release')
  assert.equal(parseAddress('octo/demo/commit/123abcd').ref.kind, 'commit')
  for (const target of [
    'https://elsewhere.example/octo/demo',
    'https://secret@github.com/a/r',
    'http://localhost:8090/a/r',
    'octo/..',
    'octo/demo/tree/../outside',
    'a/r/tree/%2E%2E',
    'a/r/blob/main/test',
    'file:///home/test',
    'a/r/commit/nope',
    'git@github.com:owner/repo',
    'a/r/tree/a%00x',
  ]) {
    assert.throws(() => parseAddress(target), target)
  }
  for (const value of ['.', 'x..y', 'a/b.lock', 'c\\\\dir', 'no space', '^tmp', '//'])
    assert.throws(() => validateRef({ kind: 'branch', value }))
  const pinned = { repo: 'octo/demo', sha: initial }
  assert.equal(
    githubLink(pinned, 'src/a #ü?.ts', 42),
    'https://github.com/octo/demo/blob/' + initial + '/src/a%20%23%C3%BC%3F.ts#L42',
  )
  assert.equal(githubLink(pinned, '../secret', 1), undefined)
  assert.equal(githubLink({ ...pinned, sha: 'main' }), undefined)
})

test('browse sends only public filters, caches results, and handles refusals, redirects and missing estimates', async (t) => {
  const { call, plan, fake, done, download } = await fixture(t)
  const query = {
    keywords: 'store',
    topic: 'web',
    language: 'C++',
    stars: 100,
    sort: 'updated',
    page: 1,
  }
  assert.equal((await call('search', query)).rows[0].repo, 'fixture/shop')
  await call('search', query)
  assert.equal(fake.calls.length, 1)
  assert.equal(fake.calls[0].searchParams.get('q'), 'store language:"C++" topic:web stars:>=100')
  assert.equal(fake.calls[0].searchParams.get('sort'), 'updated')
  await assert.rejects(call('search', { ...query, page: 101 }), /page/)
  await assert.rejects(call('search', { ...query, keywords: 'limited' }), /limiting/)
  await assert.rejects(plan('private'), /public/)
  assert.equal((await plan('huge')).rough, true)
  const bad = await done(await download('redirect'), false)
  assert.match(bad.error, /expected public archive/)
  assert.ok(
    fake.calls.every((url) =>
      ['https://api.github.com', 'https://codeload.github.com'].includes(url.origin),
    ),
  )
  assert.equal((await call('library')).rows.length, 0)
})

test('download pins the preview even when a branch moves and checks updates without replacing files', async (t) => {
  const { service, fake, call, plan, done } = await fixture(t)
  const p = await plan()
  assert.equal(p.sha, initial)
  assert.ok(p.expanded && p.compressed && p.count === 18)
  fake.setHead(later)
  const result = await done(
    await call('download', {
      token: p.token,
      location: 'library',
      repo: 'untrusted/other',
      path: '../ignored',
      sha: later,
    }),
  )
  assert.equal(result.saved.sha, initial)
  assert.equal(result.received, result.total)
  assert.equal(result.processed, result.entries)
  assert.equal(result.saved.expanded, p.expanded)
  assert.ok(fake.calls.at(-1).pathname.endsWith(initial))
  const id = result.saved.id,
    archive = join(service.library.destination, result.saved.file)
  const lease = service.attach(result.ticket, true)
  const io = archiveIO(lease.file)
  const [page] = await io.read([{ path: 'nginx/nginx.conf', at: 0, max: 512 }])
  assert.match(page.data.toString(), /api:8000/)
  io.close()
  assert.throws(() => service.attach(result.ticket, false), /expired/)
  await assert.rejects(call('reopen', { id }), /in use/)
  await assert.rejects(call('remove', { id, confirm: id }), /in use/)
  await lease.release(true)
  const resumed = service.attach(result.ticket, false)
  await resumed.release(false)
  assert.equal((await call('updates', { id })).sha, later)
  const old = await readFile(archive)
  const news = await done(await call('download', { location: 'library', token: (await plan()).token }))
  assert.equal(news.saved.sha, later)
  assert.notEqual(id, news.saved.id)
  assert.deepEqual(old, await readFile(archive))
  assert.equal((await call('library')).rows.length, 2)
  assert.equal(news.saved.repositoryId, result.saved.repositoryId)
  assert.notEqual(indexKey(id), indexKey(news.saved.id))
})

test('update checks use the designated release or the default branch for a pinned commit', async (t) => {
  const { service, fake } = await fixture(t)
  const repo = 'fixture/shop'
  const latest = (kind, value, project = repo) =>
    service.remote.latest({ repo: project, ref: { kind, value } }, signal)
  assert.equal((await latest('release', 'v1')).ref.value, 'v2')
  assert.ok(fake.calls.some((url) => url.pathname.endsWith('/releases/latest')))
  await assert.rejects(latest('release', 'v1', 'fixture/noreleases'), /no stable release/)
  assert.deepEqual((await latest('commit', later)).ref, { kind: 'branch', value: 'main' })
})

test('offline reopen, confirmed removal and index cleanup affect only the chosen snapshot', async (t) => {
  const { service, fake, call, download, done } = await fixture(t)
  const snapshot = await done(await download())
  const { id } = snapshot.saved
  await call('cancel', snapshot)
  const requests = fake.calls.length
  const index = indexPath(undefined, indexKey(id))
  await writeFile(index, 'index')
  await writeFile(index + '-wal', 'journal')
  const neighbor = join(service.library.destination, 'notes.txt')
  await writeFile(neighbor, 'mine')
  const reopened = await done(await call('reopen', { id }))
  await call('cancel', reopened)
  assert.equal(fake.calls.length, requests)
  assert.equal((await call('library')).rows[0].index, 12)
  await assert.rejects(call('remove', { id }), /Confirm/)
  await assert.rejects(call('remove', { id: '../notes.txt', confirm: '../notes.txt' }), /library/)
  await call('remove', { id, confirm: id })
  assert.deepEqual((await call('library')).rows, [])
  for (const file of [index, index + '-wal']) await assert.rejects(lstat(file), { code: 'ENOENT' })
  assert.deepEqual(await readdir(service.library.destination), ['notes.txt'])
  assert.equal(await readFile(neighbor, 'utf8'), 'mine')
})

test('modified downloads, added hard links and symlink replacements are left alone', async (t) => {
  const { service, call, download, done } = await fixture(t)
  const { link } = await import('node:fs/promises')
  for (const mode of ['edit', 'hard', 'link']) {
    const job = await done(await download())
    await call('cancel', job)
    const { file, id } = job.saved
    const path = join(service.library.destination, file)
    const target = join(service.library.destination, 'neighbor-' + mode)
    if (mode === 'edit') await writeFile(path, 'user data')
    if (mode === 'hard') await link(path, target)
    if (mode === 'link') {
      await writeFile(target, 'user data')
      await rm(path)
      await symlink(target, path, 'file')
    }
    assert.ok((await call('library')).rows[0].problem)
    await assert.rejects(call('remove', { id, confirm: id }), /changed|replaced/)
    const bad = await done(await call('reopen', { id }), false)
    assert.equal(bad.phase, 'error')
    await call('remove', { id, confirm: id, forget: true })
    assert.ok(await lstat(path))
    if (mode !== 'hard') assert.equal(await readFile(path, 'utf8'), 'user data')
  }
})
test('temporary snapshots, aborted jobs, malformed ZIPs and expired previews leave no stored data', async (t) => {
  const { service, call, download, plan, done } = await fixture(t)
  const p = await plan()
  service.plans.get(p.token).last = 0
  await assert.rejects(call('download', { token: p.token, location: 'temporary' }), /Refresh/)
  const job = await done(await download('shop', 'temporary'))
  assert.throws(() => service.attach(job.ticket, true), /Save/)
  await service.attach(job.ticket, false).release(false)
  assert.deepEqual(await readdir(service.library.dir), [])
  const slow = await download('slow')
  await wait(30)
  await call('cancel', slow)
  await assert.rejects(call('status', slow), /expired/)
  const broken = await done(await download('broken'), false)
  assert.match(broken.error, /invalid/)
  const lost = await done(await download('shop', 'temporary'))
  service.lookup(lost.ticket).last = 0
  service.sweep()
  await wait(50)
  assert.deepEqual(await readdir(service.library.dir), [])
  assert.deepEqual((await call('library')).rows, [])
})

test('server shutdown clears temporary work and locks while retaining downloads and unrelated files', async (t) => {
  const { dir, service, done, download, call } = await fixture(t)
  const saved = await done(await download())
  const temporary = await done(await download('shop', 'temporary'))
  const lease = service.attach(temporary.ticket, false)
  const archive = join(service.library.destination, saved.saved.file)
  const before = await readFile(archive)
  const work = service.lookup(saved.ticket).dir
  const note = join(work, 'unrelated.txt')
  await writeFile(note, 'note')
  service.shutdown()
  await assert.rejects(lstat(lease.file), { code: 'ENOENT' })
  assert.deepEqual(await readdir(work), ['unrelated.txt'])
  assert.equal(await readFile(note, 'utf8'), 'note')
  assert.deepEqual(await readFile(archive), before)
  assert.equal((await call('library')).rows[0].busy, false)
  const reclaim = join(service.library.dir, 'work-2147483646-A1B2c3')
  const outside = join(dir, 'unrelated')
  await mkdir(outside)
  await writeFile(join(outside, 'archive.zip'), 'preserve')
  const replaced = join(service.library.dir, 'work-2147483646-Q1w2E3')
  await symlink(outside, replaced, 'dir')
  await mkdir(reclaim)
  await writeFile(join(reclaim, 'archive.zip'), 'partial')
  const restarted = new Downloads(service.library.destination)
  restarted.shutdown()
  await assert.rejects(lstat(reclaim), { code: 'ENOENT' })
  assert.equal(await readFile(join(outside, 'archive.zip'), 'utf8'), 'preserve')
  await lease.release(false)
})

test('previews account for the extra copy only when keeping it in the local library', async (t) => {
  const { service, call, plan } = await fixture(t)
  const { compressed, expanded } = await plan()
  const budget = limits.reserve + expanded + compressed
  const space = { ...service.library.space(), temporary: budget, available: budget, shared: true }
  service.library.space = () => space
  const p = await plan()
  assert.equal(p.blocked, undefined)
  assert.match(p.libraryBlocked, /space/)
  await assert.rejects(call('download', { location: 'library', token: p.token }), /space/)
  space.shared = false
  assert.equal((await plan()).libraryBlocked, undefined)
  space.temporary = 1
  assert.match((await plan()).blocked, /space/)
})

test('archive reader validates structure, digest and link modes and handles bounded reads across chunks', async (t) => {
  const { dir } = await fixture(t)
  async function extract(files, sha) {
    const path = join(dir, identifier())
    await writeFile(path, zip(files, sha))
    await unpack(path, path + '.db', initial, signal, {})
    return archiveIO(path + '.db')
  }
  const large = Buffer.from('export const hello = 123\\n'.repeat(30000))
  const io = await extract([
    { name: 'root/folder/dense.ts', text: large },
    { name: 'root/zero' },
    { name: 'root/link', mode: 0o120777, text: '../' },
  ])
  const root = []
  for await (const part of io.list('')) root.push(...part)
  assert.deepEqual(
    root.map((i) => i[0]),
    ['folder', 'zero'],
  )
  const [row, empty, invalid] = await io.read([
    { path: 'folder/dense.ts', at: 14872, max: 235000 },
    { path: 'zero', at: 0, max: 9 },
    { path: 'folder/dense.ts', at: 0, max: 2, version: 'wrong' },
  ])
  assert.deepEqual(row.data, large.subarray(14872, 14872 + 235000))
  assert.equal(empty.data.length, 0)
  assert.equal(invalid.error, 'changed')
  io.close()
  const ok = { name: 'root/entry', text: 'abc' }
  for (const bad of [
    [{ name: 'root/../x' }],
    [{ name: '/abs' }],
    [{ name: 'root/x\\y' }],
    [ok, ok],
    [ok, { name: 'second/entry' }],
    [ok, { name: 'root/entry/child' }],
    [{ ...ok, mode: 0o010600 }],
    [{ ...ok, crc: 1 }],
    [{ ...ok, size: 5 }],
  ]) {
    await assert.rejects(extract(bad))
  }
  await assert.rejects(extract([ok], later), /commit/)
  await assert.rejects(
    transfer(
      Readable.from([Buffer.from('a')]),
      undefined,
      signal,
      {},
      { bytes: 1, digest: 'different' },
    ),
    /left untouched/,
  )
})
