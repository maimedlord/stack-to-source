import { fullSHA, parseAddress, validRepo, validateRef } from '../src/github/shared.ts'

const api = 'https://api.github.com'
const encode = encodeURIComponent
const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0)
const text = (v, max = 240) => (typeof v === 'string' ? v.slice(0, max) : '')
const pageNumber = (page, max = 100) => {
  if (!Number.isInteger(page) || page < 1 || page > max) throw Error('Invalid page.')
  return page
}
function summary(row) {
  if (
    !validRepo(row?.full_name) ||
    row.private !== false ||
    (row.visibility && row.visibility !== 'public')
  )
    throw Error('Only public GitHub repositories are supported.')
  return {
    repo: row.full_name,
    description: text(row.description),
    language: text(row.language, 60),
    stars: n(row.stargazers_count),
    topics: (Array.isArray(row.topics) ? row.topics : []).slice(0, 6).map((x) => text(x, 50)),
    branch: text(row.default_branch, 255),
    updated: text(row.pushed_at, 30),
    archived: row.archived === true,
  }
}
function remoteError(res) {
  const h = res.headers
  if (res.status === 429 || res.status === 403) {
    const reset = Number(h.get('x-ratelimit-reset')) * 1000
    const wait = Number(h.get('retry-after')) || Math.ceil((reset - Date.now()) / 1000)
    return Error(
      'GitHub is limiting public requests. ' +
        (wait > 0 ? 'Try again in about ' + Math.ceil(wait / 60) + ' min.' : 'Please try again later.'),
    )
  }
  if (res.status === 404 || res.status === 409)
    return Error(
      'Repository or revision unavailable. Check the name and choose a public repository with commits.',
    )
  if (res.status === 422)
    return Error('GitHub could not match that request. Check the search terms or revision.')
  if ([301, 302, 307, 308].includes(res.status))
    return Error('This repository moved. Use its current GitHub address.')
  return Error('GitHub is unavailable (HTTP ' + res.status + '). Try again later.')
}
async function readJson(res, max) {
  const parts = []
  let length = 0
  for await (const chunk of res.body) {
    length += chunk.length
    if (length > max) throw Error('GitHub returned too much metadata.')
    parts.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString())
  } catch {
    throw Error('GitHub returned invalid metadata.')
  }
}
export class PublicGitHub {
  constructor(request = globalThis.fetch) {
    this.request = request
    this.cache = new Map()
  }
  async get(url, signal, archive = false) {
    try {
      const res = await this.request(url, {
        headers: {
          'User-Agent': 'Stack-to-Source',
          Accept: archive ? 'application/zip' : 'application/vnd.github+json',
        },
        redirect: 'manual',
        credentials: 'omit',
        signal: AbortSignal.any([signal, AbortSignal.timeout(archive ? 30 * 60000 : 22000)]),
      })
      return res
    } catch {
      signal.throwIfAborted()
      throw Error('Could not reach GitHub. Check your internet connection or reopen a saved download.')
    }
  }
  async json(path, signal, seconds = 0, max = 5 * 1024 * 1024) {
    const item = this.cache.get(path)
    if (item?.until > Date.now()) return item.value
    const res = await this.get(api + path, signal)
    if (!res.ok) {
      await res.body?.cancel()
      if (res.status === 404 && path.endsWith('/releases/latest'))
        throw Error(
          'GitHub lists no stable release for this project. Select another tag or branch to compare.',
        )
      throw remoteError(res)
    }
    const value = await readJson(res, max)
    if (seconds) {
      if (this.cache.size >= 32) this.cache.delete(this.cache.keys().next().value)
      this.cache.set(path, { until: Date.now() + seconds * 1000, value })
    }
    return value
  }
  async search(input, signal) {
    const { language, topic, keywords, sort, stars, page } = input
    if (
      [language, topic, keywords].some((v) => typeof v !== 'string' || /[\x00-\x1f]/.test(v)) ||
      !/^[\w#+. -]{0,60}$/.test(language) ||
      !/^[a-z0-9-]{0,50}$/i.test(topic) ||
      keywords.length > 180 ||
      !['match', 'stars', 'updated'].includes(sort) ||
      !Number.isInteger(stars) ||
      stars < 0 ||
      stars > 10000000
    )
      throw Error('Check the search terms, language, topic and minimum stars.')
    const terms = [keywords.trim()]
    if (language.trim()) terms.push('language:"' + language.trim() + '"')
    if (topic) terms.push('topic:' + topic.toLowerCase())
    if (stars) terms.push('stars:>=' + stars)
    else if (!terms.join('').trim()) terms.push('stars:>0')
    const q = new URLSearchParams({
      q: terms.filter(Boolean).join(' '),
      per_page: '10',
      page: String(pageNumber(page)),
    })
    if (sort !== 'match') {
      q.set('sort', sort)
      q.set('order', 'desc')
    }
    const data = await this.json('/search/repositories?' + q, signal, 60)
    if (!Array.isArray(data.items)) throw Error('GitHub returned an invalid search result.')
    const rows = data.items.filter((r) => r?.private === false && validRepo(r.full_name)).map(summary)
    const total = n(data.total_count)
    return {
      rows,
      total,
      more: rows.length > 0 && page * 10 < Math.min(total, 1000),
      incomplete: !!data.incomplete_results,
    }
  }
  async choices({ repo, kind, page }, signal) {
    if (!validRepo(repo) || !['branch', 'release'].includes(kind))
      throw Error('Invalid repository or revision type.')
    const releases = kind === 'release'
    const url =
      '/repos/' +
      repo +
      '/' +
      (releases ? 'releases' : 'branches') +
      '?per_page=30&page=' +
      pageNumber(page, 1000)
    const data = await this.json(url, signal, 60)
    if (!Array.isArray(data)) throw Error('GitHub did not return any revisions.')
    return {
      rows: data
        .filter((v) => !v.draft)
        .map((v) => {
          const name = text(releases ? v.tag_name : v.name, 255)
          const label = releases && v.name && v.name !== name ? name + ' · ' + text(v.name, 90) : name
          return { name, label }
        }),
      more: data.length === 30 && page < 1000,
    }
  }
  async resolve(address, selection, signal) {
    const target = parseAddress(address)
    const raw = await this.json('/repos/' + target.repo, signal, 90)
    const project = summary(raw)
    const ref = validateRef(selection ?? target.ref ?? { kind: 'branch', value: project.branch })
    const kind = ref.kind
    const value = ref.value
    const endpoint = '/repos/' + project.repo
    const revision = (kind === 'branch' ? 'refs/heads/' : kind === 'release' ? 'refs/tags/' : '') + value
    const commit = await this.json(
      endpoint + '/commits/' + encode(revision) + '?per_page=1',
      signal,
      kind === 'commit' ? 300 : 0,
    )
    const sha = commit.sha
    if (
      !fullSHA(sha) ||
      !fullSHA(commit.commit?.tree?.sha) ||
      (kind === 'commit' && !sha.startsWith(value.toLowerCase()))
    )
      throw Error('Could not verify the GitHub commit.')
    return {
      pinned: { repo: project.repo, ref: { kind, value }, sha },
      project,
      tree: commit.commit.tree.sha,
      reported: n(raw.size) * 1024,
    }
  }
  async latest(row, signal) {
    let ref = row.ref.kind === 'commit' ? undefined : row.ref
    if (row.ref.kind === 'release') {
      // Maintainers can mark a release as latest independently of publication order.
      const latest = await this.json('/repos/' + row.repo + '/releases/latest', signal)
      if (!latest?.tag_name || latest.draft || latest.prerelease)
        throw Error('GitHub did not provide a stable release.')
      ref = { kind: 'release', value: latest.tag_name }
    }
    const data = await this.resolve(row.repo, ref, signal)
    return data.pinned
  }
  async estimate({ pinned, tree, reported }, signal) {
    // A Git tree measures blobs before compression. The ZIP can omit files or include LFS objects.
    const fallback = {
      compressed: reported || null,
      expanded: reported ? Math.ceil(reported * 2.4) : null,
      count: null,
      rough: true,
    }
    try {
      const data = await this.json(
        '/repos/' + pinned.repo + '/git/trees/' + tree + '?recursive=1',
        signal,
        0,
        24 * 1024 * 1024,
      )
      if (data.truncated || data.sha !== tree || !Array.isArray(data.tree)) return fallback
      let count = 0,
        compressed = 0,
        expanded = 0
      for (const file of data.tree) {
        if (file.type !== 'blob' || file.mode === '120000') continue
        if (!Number.isSafeInteger(file.size) || file.size < 0) return fallback
        count++
        expanded += file.size
        const packed = /\.(?:png|jpe?g|zip|gz|mp[34]|web[pm]|woff2?|pdf|mov|avif|gif)$/i.test(file.path)
        compressed += file.size * (packed ? 1 : 0.37) + 190
      }
      return { compressed: Math.ceil(compressed + 256), expanded, count, rough: false }
    } catch {
      signal.throwIfAborted()
      return fallback
    }
  }
  async archive({ repo, sha }, signal) {
    if (!validRepo(repo) || !fullSHA(sha)) throw Error('Invalid snapshot.')
    const redirect = await this.get(api + '/repos/' + repo + '/zipball/' + sha, signal)
    await redirect.body?.cancel()
    if (redirect.status !== 302) throw remoteError(redirect)
    // Construct the only permitted destination ourselves. Never follow untrusted redirects.
    const expected = 'https://codeload.github.com/' + repo + '/legacy.zip/' + sha
    if (redirect.headers.get('location')?.toLowerCase() !== expected.toLowerCase())
      throw Error('GitHub did not offer the expected public archive for this commit.')
    const res = await this.get(expected, signal, true)
    if (!res.ok || !res.body) {
      await res.body?.cancel()
      throw remoteError(res)
    }
    return res
  }
}
