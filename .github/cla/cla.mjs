// Runs from the protected base revision with read-only access. All pull
// request data is input, never executable code or a path on the runner.
import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const repo = 'maimedlord/stack-to-source'
const site = 'https://github.com/' + repo
const owner = 52831314
const directory = '.github/cla/records/'
export const personal = 'Each contributor owns their work.'
export const organization = 'An employer, client or other rights holder is involved.'
const oid = /^[0-9a-f]{40}$/
const handle = /^[a-zA-Z0-9-]{1,39}$/

function ensure(condition) {
  if (!condition) throw new Error('Incomplete GitHub evidence')
}

export function agreement(text) {
  const version = /^# Stack to Source Contributor License Agreement (\d+\.\d+)\n/.exec(text)?.[1]
  ensure(version)
  const digest = createHash('sha256').update(text).digest('hex')
  const statement = `I have read and agree to the Stack to Source CLA ${version} (SHA-256 ${digest}). I sign electronically.`
  return { version, digest, statement }
}

export function participants(pr, commits) {
  const people = new Map()
  const problems = []
  function add(user, label) {
    if (!Number.isSafeInteger(user?.id) || user.id < 1 || !handle.test(user.login ?? '')) {
      problems.push(
        `${label} has no linked personal GitHub account. Check the commit email and co-author trailers.`,
      )
    } else if (user.id !== owner) {
      people.set(user.id, user.login)
    }
  }
  add(pr.user?.type === 'User' ? pr.user : null, 'The pull request author')
  ensure(
    commits.length > 0 && commits.length === pr.commits && commits.some((c) => c.oid === pr.head.sha),
  )
  ensure(new Set(commits.map((c) => c.oid)).size === commits.length)
  for (const { oid: sha, authors, message } of commits) {
    ensure(oid.test(sha))
    const label = 'Commit ' + sha.slice(0, 10)
    const trailers = message.match(/^\s*co-authored-by\s*:/gim)?.length ?? 0
    if (authors.nodes.length !== authors.totalCount || authors.totalCount < 1 + trailers) {
      problems.push(`${label} has unresolved authors. Check all Co-authored-by lines.`)
    }
    for (const { user } of authors.nodes) add(user, label)
  }
  return { people, problems }
}

// A public, unedited comment from this exact account and PR is the signature.
// The file alone never proves acceptance on the PR that adds it.
function original(comment, id, number) {
  const prefix = `${site}/pull/${number}#issuecomment-`
  return (
    comment.author?.__typename === 'User' &&
    comment.author.id === id &&
    !comment.lastEditedAt &&
    !comment.isMinimized &&
    comment.url.startsWith(prefix) &&
    /^\d+$/.test(comment.url.slice(prefix.length)) &&
    Number.isFinite(Date.parse(comment.createdAt))
  )
}

export function receipt(terms, number, id, comment) {
  ensure(original(comment, id, number) && comment.body.trim() === terms.statement)
  ensure(handle.test(comment.author.login))
  return (
    JSON.stringify(
      {
        project: repo,
        version: terms.version,
        sha256: terms.digest,
        githubId: id,
        login: comment.author.login,
        signedAt: comment.createdAt,
        pullRequest: number,
        comment: comment.url,
        statement: terms.statement,
      },
      null,
      2,
    ) + '\n'
  )
}

export function recordPath(terms, id) {
  return `${directory}${terms.digest}/${id}.json`
}

// Compare complete Git trees, including deletions, renames and file modes.
// A diff listing can omit files in large PRs. Reject truncated trees.
export function records(tree) {
  ensure(tree.truncated === false)
  const files = new Map()
  for (const { path, mode, type, sha } of tree.tree) {
    if (!('/' + path + '/').toLowerCase().startsWith('/' + directory)) continue
    if (type === 'tree') {
      ensure(path === directory.slice(0, -1) || path.startsWith(directory))
      continue
    }
    ensure(
      type === 'blob' &&
        mode === '100644' &&
        oid.test(sha) &&
        path.startsWith(directory) &&
        /^[a-f0-9]{64}\/\d+\.json$/.test(path.slice(directory.length)),
    )
    files.set(path, sha)
  }
  return files
}

// This is git hash-object for a UTF-8 blob. GitHub's tree API reports blob IDs.
// Accept the editor adding or omitting the final line break.
export function matchesBlob(sha, text) {
  return [text, text.trimEnd()].some(
    (content) =>
      createHash('sha1')
        .update('blob ' + Buffer.byteLength(content) + '\0')
        .update(content)
        .digest('hex') === sha,
  )
}

function instructions(pr, login, path, text) {
  const fork = pr.head.repo?.full_name
  const ref = pr.head.ref
  let link = ''
  if (/^[\w.-]+\/[\w.-]+$/.test(fork) && /^[\w.-]+(?:\/[\w.-]+)*$/.test(ref) && ref.length <= 200) {
    const query = new URLSearchParams({
      filename: path,
      value: text,
      message: 'Record CLA acceptance for ' + login,
    })
    link = `[Add the receipt on the PR branch](https://github.com/${fork}/new/${ref}?${query.toString().replaceAll('+', '%20')}) or `
  }
  return `**@${login} signed.** ${link}copy this file into the PR branch, commit it and push. Check that the editor contains the full text. You can also run the following in your branch.\n\n\`node .github/cla/receipt.mjs ${JSON.parse(text).comment}\`\n\n\`${path}\`\n\n\`\`\`json\n${text}\`\`\``
}

function marked(body, option) {
  return body
    .split(/\r?\n/)
    .some((line) => line.trim().replace(/^[-*] \[X\]/, '- [x]') === '- [x] ' + option)
}

export function evaluate({ pr, commits, comments, terms, base, head }) {
  const { people, problems } = participants(pr, commits)
  const unsigned = []
  const added = new Map(head)
  for (const [path, sha] of base) {
    if (head.get(path) !== sha) problems.push('Restore all previously accepted CLA records unchanged.')
    added.delete(path)
  }

  for (const [id, login] of people) {
    const path = recordPath(terms, id)
    if (base.has(path)) continue
    const signatures = comments.filter(
      (c) => original(c, id, pr.number) && c.body.trim() === terms.statement,
    )
    const sha = added.get(path)
    added.delete(path)
    if (!signatures.length) {
      unsigned.push('@' + login)
    } else if (!signatures.some((c) => matchesBlob(sha, receipt(terms, pr.number, id, c)))) {
      problems.push(instructions(pr, login, path, receipt(terms, pr.number, id, signatures[0])))
    }
  }
  if (added.size)
    problems.push(
      'Remove unrelated receipt files. Only current contributors can add a receipt for this agreement.',
    )
  if (unsigned.length) {
    problems.unshift(
      `**${unsigned.join(', ')}** — read the agreement, then each post this exact line as a new comment on this pull request. Refresh this check for your receipt.\n\n\`\`\`text\n${terms.statement}\n\`\`\``,
    )
  }

  const body = pr.body ?? ''
  const personalWork = marked(body, personal)
  const companyWork = marked(body, organization)
  const reported = comments.some(
    (c) => (people.has(c.author?.id) || c.author?.id === owner) && c.body.trim() === '/cla-organization',
  )
  if ((people.size || companyWork || reported) && personalWork === companyWork) {
    problems.push(
      `Select one rights declaration in the PR description.\n\n- [ ] ${personal}\n- [ ] ${organization}`,
    )
  }
  const needsReview = companyWork || reported
  if (needsReview) {
    const confirm = `/cla-confirm-organization ${pr.head.sha} ${terms.digest}`
    if (!companyWork) problems.push('Mark the organization option in the PR description.')
    if (!comments.some((c) => original(c, owner, pr.number) && c.body.trim() === confirm)) {
      problems.push(
        `An authorized rights holder must send the [signed form](${site}/blob/${pr.base.sha}/.github/cla/organization.md) privately. Only Alex Haas can confirm coverage, after reviewing all signatures and this exact revision, with a new comment.\n\n\`\`\`text\n${confirm}\n\`\`\``,
      )
    }
  }
  const intro = `[Contributor agreement ${terms.version}](${site}/blob/${pr.base.sha}/CLA.md) · [Signing instructions](${site}/blob/${pr.base.sha}/CONTRIBUTING.md) · [PR #${pr.number}](${site}/pull/${pr.number})`
  const pass = !problems.length
  const result = pass
    ? people.size
      ? 'All identified contributors have a matching acceptance record.'
      : 'Only the project creator is identified. No personal CLA is required.'
    : [...new Set(problems)].join('\n\n')
  const review =
    pass && needsReview ? '\n\nThe creator has confirmed organization coverage for this revision.' : ''
  return { pass, summary: (intro + '\n\n' + result + review).slice(0, 60000) }
}

async function github(path, body) {
  const url =
    path === 'graphql' ? 'https://api.github.com/graphql' : 'https://api.github.com/repos/' + repo + path
  const response = await fetch(url, {
    headers: {
      Authorization: 'Bearer ' + process.env.GH_TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`GitHub request failed (HTTP ${response.status})`)
  const data = await response.json()
  if (data.errors?.length) throw new Error('GitHub returned incomplete GraphQL data')
  return data
}

// GraphQL exposes GitHub's linked co-authors and does not require guessing
// account IDs from email addresses. Check each page against the same head.
export async function list(pr, field, request = github) {
  const fields = {
    comments:
      'body createdAt lastEditedAt isMinimized url author { __typename ... on User { id:databaseId login } }',
    commits:
      'commit { oid message authors(first: 50) { totalCount nodes { user { id:databaseId login } } } }',
  }
  const query = `query Evidence($number: Int!, $after: String) {
    repository(owner: "maimedlord", name: "stack-to-source") {
      pullRequest(number: $number) {
        headRefOid
        ${field}(first: 50, after: $after) {
          totalCount nodes { ${fields[field]} }
          pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`
  const rows = []
  let after = null
  for (;;) {
    const { data } = await request('graphql', { query, variables: { number: pr.number, after } })
    const current = data.repository.pullRequest
    ensure(current.headRefOid === pr.head.sha)
    const page = current[field]
    rows.push(...page.nodes)
    if (!page.pageInfo.hasNextPage) {
      ensure(rows.length === page.totalCount)
      return field === 'commits' ? rows.map((row) => row.commit) : rows
    }
    ensure(page.pageInfo.endCursor && page.pageInfo.endCursor !== after)
    after = page.pageInfo.endCursor
  }
}

export async function inspect(number, trustedSha, request = github) {
  ensure(Number.isSafeInteger(number) && number > 0 && oid.test(trustedSha))
  const pr = await request('/pulls/' + number)
  if (pr.state !== 'open' || pr.base.ref !== 'main') return
  ensure(pr.base.repo.full_name === repo && pr.number === number && oid.test(pr.head.sha))
  const head = pr.head.sha
  let decision
  try {
    ensure(trustedSha === pr.base.sha)
    const [file, base, fork, commits, comments] = await Promise.all([
      request('/contents/CLA.md?ref=' + trustedSha),
      request('/git/trees/' + trustedSha + '?recursive=1'),
      request('/git/trees/' + head + '?recursive=1'),
      list(pr, 'commits', request),
      list(pr, 'comments', request),
    ])
    ensure(file.encoding === 'base64')
    const terms = agreement(Buffer.from(file.content, 'base64').toString('utf8'))
    decision = evaluate({ pr, commits, comments, terms, base: records(base), head: records(fork) })
  } catch (error) {
    // Avoid copying any untrusted API response or private metadata to logs.
    console.error('Unable to verify all evidence.', error.stack?.split('\n').slice(1, 4).join('\n'))
    decision = {
      pass: false,
      summary:
        'The checker could not verify all evidence. Ensure this branch is current, inspect the contributor records and post /cla-check in a new comment to retry.',
    }
  }
  const latest = await request('/pulls/' + number)
  if (
    latest.state !== 'open' ||
    latest.base.ref !== 'main' ||
    latest.head.sha !== head ||
    latest.base.sha !== pr.base.sha ||
    latest.body !== pr.body
  )
    return
  return {
    name: 'Stack to Source CLA',
    head_sha: head,
    status: 'completed',
    conclusion: decision.pass ? 'success' : 'failure',
    output: {
      title: decision.pass ? 'Contribution requirements met' : 'Contribution requirements outstanding',
      summary: decision.summary,
    },
  }
}

// A fork's workflow_run payload can omit pull_requests. Resolve the head
// through GitHub's own association, without accepting a PR number, artifacts
// or a result from the untrusted job. Ignore superseded and closed requests.
export async function resolveRequest(event, request = github) {
  ensure(event.repository?.full_name === repo && event.repository.id === 1519791584)
  const run = event.workflow_run
  if (!run) return Number(event.issue?.pull_request ? event.issue.number : event.inputs?.pull_request)
  ensure(run.event === 'pull_request' && oid.test(run.head_sha))
  const pulls = await request('/commits/' + run.head_sha + '/pulls?per_page=100')
  const matching = pulls.filter(
    (pr) =>
      pr.state === 'open' &&
      pr.base.repo.full_name === repo &&
      pr.base.ref === 'main' &&
      pr.head.sha === run.head_sha,
  )
  ensure(matching.length <= 1 && pulls.length < 100)
  return matching[0]?.number
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  const number = await resolveRequest(event)
  const report = number && (await inspect(number, process.env.GITHUB_SHA))
  if (report) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, report.output.summary + '\n')
    await appendFile(process.env.GITHUB_OUTPUT, 'report=' + JSON.stringify(report) + '\n')
  }
}
