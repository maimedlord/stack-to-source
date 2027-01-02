import { crc32, deflateRawSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

export const initial = 'a'.repeat(40),
  later = 'b'.repeat(40),
  tree = 'c'.repeat(40)

// Tiny in-memory GitHub-style archive with a commit comment. Tests can vary
// names, file modes, CRCs or declared sizes independently of the file data.
export function zip(files, sha = initial) {
  const entries = [],
    records = []
  let offset = 0
  for (const entry of files) {
    const data = Buffer.from(entry.text ?? '')
    const bytes = deflateRawSync(data)
    const name = Buffer.from(entry.name)
    const info = Buffer.alloc(30)
    info.writeUInt32LE(0x04034b50, 0)
    info.writeUInt16LE(20, 4)
    info.writeUInt16LE(0x800, 6)
    info.writeUInt16LE(8, 8)
    info.writeUInt32LE(entry.crc ?? crc32(data), 14)
    info.writeUInt32LE(bytes.length, 18)
    info.writeUInt32LE(entry.size ?? data.length, 22)
    info.writeUInt16LE(name.length, 26)
    entries.push(info, name, bytes)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(0x314, 4)
    info.copy(record, 6, 4)
    record.writeUInt32LE(
      ((entry.mode ?? (entry.name.endsWith('/') ? 0o40755 : 0o100644)) * 65536) >>> 0,
      38,
    )
    record.writeUInt32LE(offset, 42)
    records.push(record, name)
    offset += info.length + name.length + bytes.length
  }
  const central = Buffer.concat(records),
    end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(sha.length, 20)
  return Buffer.concat([...entries, central, end, Buffer.from(sha)])
}

const files = [
  'api/database.py',
  'api/main.py',
  'api/orbit.service',
  'api/routes/checkout.py',
  'api/routes/products.py',
  'api/routes/profile.py',
  'api/services/inventory.py',
  'api/services/orders.py',
  'api/services/sessions.py',
  'nginx/nginx.conf',
  'postgres/postgresql.conf',
  'postgres/schema.sql',
  'redis/redis.conf',
  'web/components/CartItem.tsx',
  'web/components/ProductCard.tsx',
  'web/pages/Account.tsx',
  'web/pages/Cart.tsx',
  'web/pages/Catalog.tsx',
].map((name) => ({
  name: 'snapshot/' + name,
  text: readFileSync(new URL('../../examples/marketplace/' + name, import.meta.url)),
}))
export function fakeGitHub() {
  const calls = []
  let head = initial
  const project = (name) => ({
    full_name: 'fixture/' + name,
    private: false,
    default_branch: 'main',
    language: 'TypeScript',
    description: 'A checkout through a proxy, API and database',
    topics: ['full-stack', 'web'],
    stargazers_count: 792,
    size: 12,
    pushed_at: '2025-10-10T12:00:00Z',
  })
  const request = async (target, options) => {
    const url = new URL(target)
    calls.push(url)
    if (options.credentials !== 'omit' || options.redirect !== 'manual' || options.headers.Authorization)
      throw Error('Unexpected credentials or redirect policy')
    const path = decodeURIComponent(url.pathname)
    if (url.origin === 'https://api.github.com' && path === '/search/repositories') {
      const q = url.searchParams.get('q')
      if (q.includes('limited'))
        return new Response(null, { status: 429, headers: { 'retry-after': '30' } })
      return Response.json({
        items: q.includes('empty') ? [] : [project('shop')],
        total_count: q.includes('empty') ? 0 : 1,
      })
    }
    const m = /^\/(?:repos\/)?fixture\/([\w-]+)(?:\/(.*))?$/.exec(path)
    if (!m) return new Response(null, { status: 404 })
    const [, name, rest] = m
    if (url.origin === 'https://codeload.github.com') {
      const sha = rest.split('/').at(-1)
      if (name === 'slow') await sleep(9000, null, { signal: options.signal })
      if (name === 'broken') return new Response('not a ZIP')
      const data = zip(files, sha)
      return new Response(data, { headers: { 'content-length': String(data.length) } })
    }
    if (url.origin !== 'https://api.github.com') throw Error('Unknown host')
    if (!rest) return Response.json({ ...project(name), private: name === 'private' })
    if (rest === 'branches') return Response.json([{ name: 'main' }, { name: 'feat/catalog' }])
    if (rest === 'releases/latest')
      return name === 'noreleases'
        ? new Response(null, { status: 404 })
        : Response.json({ tag_name: 'v2', name: 'Latest' })
    if (rest === 'releases')
      return Response.json([
        { tag_name: 'v3', name: 'Maintenance backport' },
        { tag_name: 'v2', name: 'Latest' },
        { tag_name: 'v1', name: 'First' },
      ])
    if (rest.startsWith('commits/')) {
      const ref = rest.slice(8)
      if (
        ![
          'refs/tags/v1',
          'refs/tags/v2',
          'refs/heads/main',
          'refs/heads/feat/catalog',
          initial,
          later,
          later.slice(0, 7),
        ].includes(ref)
      )
        return new Response(null, { status: 422 })
      const sha = ['refs/tags/v1', initial].includes(ref)
        ? initial
        : ref === 'refs/heads/main'
          ? head
          : later
      return Response.json({ sha, commit: { tree: { sha: tree } } })
    }
    if (rest.startsWith('git/trees/'))
      return Response.json({
        sha: tree,
        truncated: name === 'huge',
        tree: files.map((f) => ({ path: f.name, type: 'blob', size: f.text.length })),
      })
    if (rest.startsWith('zipball/'))
      return new Response(null, {
        status: 302,
        headers: {
          location:
            name === 'redirect'
              ? 'https://example.invalid/zip'
              : 'https://codeload.github.com/fixture/' + name + '/legacy.zip/' + rest.slice(8),
        },
      })
    return new Response(null, { status: 404 })
  }
  return {
    request,
    calls,
    setHead(sha) {
      head = sha
    },
  }
}
