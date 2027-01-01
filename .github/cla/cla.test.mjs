import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import {
  agreement,
  evaluate,
  inspect,
  list,
  organization,
  personal,
  receipt,
  resolveRequest,
  recordPath,
  records,
} from './cla.mjs'
import { prepare } from './receipt.mjs'

const project = 'maimedlord/stack-to-source'
const alice = { id: 101, login: 'example-author', type: 'User' }
const bob = { id: 202, login: 'example-coauthor', type: 'User' }
const creator = { id: 52831314, login: 'maimedlord', type: 'User' }
const baseSha = 'a'.repeat(40)
const sha = 'b'.repeat(40)
const text = readFileSync('CLA.md', 'utf8')
const terms = agreement(text)
const path = recordPath(terms, alice.id)
const pr = {
  state: 'open',
  number: 42,
  user: alice,
  commits: 1,
  body: '- [x] ' + personal,
  base: { ref: 'main', sha: baseSha, repo: { full_name: project } },
  head: { sha, ref: 'changes', repo: { full_name: 'example-author/fork' } },
}
const commit = (...users) => ({
  oid: sha,
  message: 'Add a test',
  authors: { totalCount: users.length, nodes: users.map((user) => ({ user })) },
})
const comment = (user = alice, body = terms.statement) => ({
  url: 'https://github.com/' + project + '/pull/42#issuecomment-' + user.id,
  createdAt: '2026-10-01T12:00:00Z',
  lastEditedAt: null,
  isMinimized: false,
  body,
  author: { __typename: 'User', login: user.login, id: user.id },
})
const blob = (input) =>
  execFileSync('git', ['hash-object', '--stdin'], { input, encoding: 'utf8' }).trim()
const document = receipt(terms, 42, alice.id, comment())
const original = new Map([[path, blob(document)]])
const review = (changes) =>
  evaluate({
    pr,
    terms,
    commits: [commit(alice)],
    comments: [comment()],
    base: new Map(),
    head: original,
    ...changes,
  })

test('template offers the same two declarations the check recognizes', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8')
  for (const line of [personal, organization]) assert.ok(template.includes('- [ ] ' + line))
  for (const body of [template, '', '- [x] ' + personal + '\n- [x] ' + organization]) {
    assert.equal(review({ pr: { ...pr, body } }).pass, false)
  }
  assert.equal(review({ pr: { ...pr, body: template.replace('[ ]', '[X]') } }).pass, true)
})

test('first-time signer gets the exact statement, then a ready-to-commit receipt', () => {
  const unsigned = review({ comments: [], head: new Map() })
  assert.equal(unsigned.pass, false)
  assert.ok(unsigned.summary.includes(terms.statement))
  const signed = review({ head: new Map() })
  assert.equal(signed.pass, false)
  assert.ok(signed.summary.includes(path) && signed.summary.includes(document))
  assert.equal(review().pass, true)
  assert.equal(review({ head: new Map([[path, blob(document.trimEnd())]]) }).pass, true)
})

test('the local helper generates the exact receipt and contacts only the public API', async () => {
  const c = comment()
  const row = {
    user: alice,
    html_url: c.url,
    created_at: c.createdAt,
    updated_at: c.createdAt,
    body: c.body,
  }
  const get = async (url, options) => {
    assert.equal(url, 'https://api.github.com/repos/' + project + '/issues/comments/101')
    assert.equal(options.redirect, 'error')
    return { ok: true, json: async () => row }
  }
  assert.deepEqual(await prepare(c.url, terms, get), { path, text: document })
  await assert.rejects(prepare('https://example.org/anything', terms, get))
  row.updated_at = '2026-10-01T12:05:00Z'
  await assert.rejects(prepare(c.url, terms, get))
})

test('receipts cannot substitute for authentic, unedited, exact assent on this PR', () => {
  const c = comment()
  for (const fake of [
    comment(bob),
    comment(alice, '> ' + terms.statement),
    comment(alice, terms.statement + ' with exceptions'),
    { ...c, url: c.url.replace('/42#', '/43#') },
    { ...c, isMinimized: true },
    { ...c, lastEditedAt: c.createdAt },
    { ...c, author: { ...c.author, __typename: 'Bot' } },
    { ...c, author: null },
    { ...c, createdAt: 'invalid' },
  ])
    assert.equal(review({ comments: [fake] }).pass, false)
  assert.equal(review({ comments: [] }).pass, false)
  assert.equal(review({ head: new Map([[path, blob(document.replace('12:00', '11:00'))]]) }).pass, false)
})

test('merged receipts use numeric account identity and the exact agreement digest', () => {
  const renamed = { ...alice, login: 'new-handle' }
  assert.equal(
    review({ pr: { ...pr, user: renamed }, commits: [commit(renamed)], comments: [], base: original })
      .pass,
    true,
  )
  const recycled = { ...bob, login: alice.login }
  assert.equal(
    review({ pr: { ...pr, user: recycled }, commits: [commit(recycled)], comments: [], base: original })
      .pass,
    false,
  )
  assert.equal(review({ terms: agreement(text + '\n'), base: original }).pass, false)
})

test('past records cannot be removed, replaced, moved, or supplemented with unrelated signatures', () => {
  for (const head of [
    new Map(),
    new Map([[path, sha]]),
    new Map([...original, [recordPath(terms, bob.id), sha]]),
  ]) {
    assert.equal(review({ base: original, head }).pass, false)
  }
  const entry = { path, sha, type: 'blob', mode: '100644' }
  assert.equal(records({ truncated: false, tree: [entry] }).get(path), sha)
  for (const bad of [
    { mode: '120000' },
    { type: 'commit' },
    { path: path.toUpperCase() },
    { path: path + '.old' },
  ]) {
    assert.throws(() => records({ truncated: false, tree: [{ ...entry, ...bad }] }))
  }
  assert.throws(() => records({ truncated: true, tree: [] }))
})

test('only the creator is exempt, never other authors on a creator PR or an outside submitter', () => {
  const byCreator = {
    pr: { ...pr, user: creator, body: '' },
    commits: [commit(creator)],
    head: new Map(),
    comments: [],
  }
  assert.equal(review(byCreator).pass, true)
  assert.equal(review({ ...byCreator, pr }).pass, false)
  assert.equal(review({ ...byCreator, commits: [commit(creator, bob)] }).pass, false)
  assert.equal(review({ ...byCreator, commits: [commit(null)] }).pass, false)
  assert.equal(
    review({ ...byCreator, pr: { ...pr, user: { ...bob, login: creator.login } } }).pass,
    false,
  )
})

test('all co-authors must be recognized and have receipts', () => {
  const message = 'Change\n\nCo-authored-by: Example <name@example.invalid>'
  const commits = [{ ...commit(alice, bob), message }]
  assert.equal(review({ commits }).pass, false)
  assert.equal(review({ commits: [{ ...commit(alice), message }] }).pass, false)
  assert.equal(review({ commits: [commit(alice, null)] }).pass, false)
  const head = new Map([
    ...original,
    [recordPath(terms, bob.id), blob(receipt(terms, 42, bob.id, comment(bob)))],
  ])
  assert.equal(review({ commits, head, comments: [comment(), comment(bob)] }).pass, true)
})

test('organization authorization belongs to the creator, this exact revision and agreement', () => {
  const company = { ...pr, body: '- [x] ' + organization }
  const command = '/cla-confirm-organization ' + sha + ' ' + terms.digest
  const approval = comment(creator, command)
  for (const wrong of [
    comment(alice, command),
    comment(creator, command.replace(sha, baseSha)),
    comment(creator, command + '1'),
    { ...approval, lastEditedAt: approval.createdAt },
  ]) {
    assert.equal(review({ pr: company, comments: [comment(), wrong] }).pass, false)
  }
  assert.equal(review({ pr: company, comments: [comment(), approval] }).pass, true)
  assert.equal(review({ pr: company, comments: [approval] }).pass, false)
  assert.equal(review({ comments: [comment(), comment(alice, '/cla-organization')] }).pass, false)
  assert.equal(review({ comments: [comment(), comment(bob, '/cla-organization')] }).pass, true)
})

test('GitHub pagination rejects missing pages and changing heads', async () => {
  const page =
    (headRefOid = sha, totalCount = 2) =>
    async (_, { variables }) => ({
      data: {
        repository: {
          pullRequest: {
            headRefOid,
            comments: {
              totalCount,
              nodes: [variables.after ? comment(bob) : comment()],
              pageInfo: { hasNextPage: !variables.after, endCursor: 'cursor' },
            },
          },
        },
      },
    })
  assert.deepEqual(await list(pr, 'comments', page()), [comment(), comment(bob)])
  await assert.rejects(list(pr, 'comments', page(baseSha)))
  await assert.rejects(list(pr, 'comments', page(sha, 3)))
})

function mock({ comments = [comment()], latest = pr, truncated = false } = {}) {
  let reads = 0
  return async (url, body) => {
    if (url === '/pulls/42') return reads++ ? latest : pr
    if (url === '/contents/CLA.md?ref=' + baseSha)
      return { encoding: 'base64', content: Buffer.from(text).toString('base64') }
    if (url.startsWith('/git/trees/'))
      return {
        truncated,
        tree: url.includes(sha) ? [{ path, type: 'blob', mode: '100644', sha: original.get(path) }] : [],
      }
    assert.equal(url, 'graphql')
    const field = body.query.includes('comments(first:') ? 'comments' : 'commits'
    const nodes = field === 'comments' ? comments : [{ commit: commit(alice) }]
    return {
      data: {
        repository: {
          pullRequest: {
            headRefOid: sha,
            [field]: {
              totalCount: nodes.length,
              nodes,
              pageInfo: { hasNextPage: false },
            },
          },
        },
      },
    }
  }
}

test('report addresses the PR head and fails closed on unsigned or incomplete evidence', async (t) => {
  t.mock.method(console, 'error', () => {})
  const result = await inspect(42, baseSha, mock())
  assert.equal(result.head_sha, sha)
  assert.equal(result.name, 'Stack to Source CLA')
  assert.equal(result.conclusion, 'success')
  assert.equal((await inspect(42, baseSha, mock({ comments: [] }))).conclusion, 'failure')
  assert.equal((await inspect(42, baseSha, mock({ truncated: true }))).conclusion, 'failure')
  assert.equal(await inspect(42, baseSha, mock({ latest: { ...pr, body: '' } })), undefined)
  assert.equal(
    await inspect(42, baseSha, mock({ latest: { ...pr, head: { ...pr.head, sha: baseSha } } })),
    undefined,
  )
})

test('workflow separates read-only inspection and reporting, and never checks out PR code', () => {
  const raw = readFileSync('.github/workflows/cla.yml', 'utf8')
  const wf = parse(raw)
  assert.deepEqual(wf.permissions, {})
  assert.deepEqual(wf.jobs.inspect.permissions, { contents: 'read', 'pull-requests': 'read' })
  assert.deepEqual(wf.jobs.report.permissions, { checks: 'write' })
  assert.equal(wf.jobs.report.needs, 'inspect')
  assert.match(raw, /ref=\$GITHUB_SHA/)
  assert.doesNotMatch(
    raw,
    /actions\/checkout|contents: write|pull-requests: write|issues: write|secrets\./,
  )
  const notification = parse(readFileSync('.github/workflows/contribution.yml', 'utf8'))
  assert.deepEqual(notification.permissions, {})
  assert.ok(notification.on.pull_request.types.includes('synchronize'))
  assert.deepEqual(wf.on.workflow_run.workflows, [notification.name])
  assert.ok(wf.on.workflow_run.types.includes('completed'))
  assert.ok(!wf.on.pull_request_target)
  assert.ok(wf.on.issue_comment.types.includes('created'))
})

test('fork notifications resolve to the live PR through GitHub and ignore embedded PR numbers', async () => {
  const repository = { id: 1519791584, full_name: project }
  const workflow_run = { event: 'pull_request', head_sha: sha, pull_requests: [] }
  const event = { repository, workflow_run }
  const request = async (url) => {
    assert.equal(url, '/commits/' + sha + '/pulls?per_page=100')
    return [pr, { ...pr, number: 2, state: 'closed' }]
  }
  assert.equal(await resolveRequest(event, request), 42)
  assert.equal(
    await resolveRequest(
      { ...event, workflow_run: { ...workflow_run, pull_requests: [{ number: 9 }] } },
      request,
    ),
    42,
  )
  assert.equal(await resolveRequest(event, async () => [{ ...pr, head: { sha: baseSha } }]), undefined)
  assert.equal(await resolveRequest(event, async () => []), undefined)
  await assert.rejects(resolveRequest(event, async () => [pr, pr]))
  await assert.rejects(
    resolveRequest({ ...event, workflow_run: { ...workflow_run, event: 'push' } }, request),
  )
  await assert.rejects(resolveRequest({ ...event, repository: { ...repository, id: 12 } }, request))
  assert.equal(await resolveRequest({ repository, issue: { number: 42, pull_request: {} } }), 42)
  assert.equal(await resolveRequest({ repository, inputs: { pull_request: '42' } }), 42)
})
