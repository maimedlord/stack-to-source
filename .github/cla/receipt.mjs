// Optional local convenience. It has no credentials and never posts, stages,
// commits or pushes anything. The merge check independently verifies evidence.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { agreement, receipt, recordPath } from './cla.mjs'

export async function prepare(url, terms, get = fetch) {
  const match =
    /^https:\/\/github\.com\/maimedlord\/stack-to-source\/pull\/(\d+)#issuecomment-(\d+)$/.exec(
      url ?? '',
    )
  if (!match)
    throw new Error('Copy the link to your signature comment on a Stack to Source pull request.')
  const number = Number(match[1])
  const response = await get(
    'https://api.github.com/repos/maimedlord/stack-to-source/issues/comments/' + match[2],
    { redirect: 'error', signal: AbortSignal.timeout(15000) },
  )
  if (!response.ok)
    throw new Error('Unable to read the public comment. Use the file shown on the CLA check instead.')
  const row = await response.json()
  if (
    row.html_url !== url ||
    row.user?.type !== 'User' ||
    !Number.isSafeInteger(row.user.id) ||
    row.updated_at !== row.created_at ||
    row.body.trim() !== terms.statement
  ) {
    throw new Error(
      'Expected a new, unedited signature comment for this version. Check your copy of CLA.md.',
    )
  }
  const comment = {
    author: { __typename: 'User', id: row.user.id, login: row.user.login },
    body: row.body,
    url,
    createdAt: row.created_at,
  }
  return { path: recordPath(terms, row.user.id), text: receipt(terms, number, row.user.id, comment) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const terms = agreement(await readFile('CLA.md', 'utf8'))
  const { path, text } = await prepare(process.argv[2], terms)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text, { flag: 'wx' })
  console.log('Review, commit and push this file on your PR branch.\n' + path)
}
