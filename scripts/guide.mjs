import { readFile, readdir, writeFile } from 'node:fs/promises'
import { marked } from 'marked'

// Only the guide that ships with this viewer is rendered. Imported Markdown
// from other projects is shown as plain text in the source reader.
const doc = await readFile('README.md', 'utf8')
const sections = []
let body = marked
  .parse(
    doc
      .replace(/<!-- github-only -->[\s\S]*?<!-- \/github-only -->/g, '')
      .replace(/^# Stack to Source$/m, '# Stack to Source user guide'),
  )
  .replaceAll('href="LICENSE"', 'href="/license.txt"')
  .replaceAll('href="http://127.0.0.1:4173/third-party-notices.txt"', 'href="/third-party-notices.txt"')
  .replaceAll('href="http://127.0.0.1:4173/"', 'href="/"')
  .replaceAll('href="http://127.0.0.1:4173/guide"', 'href="/guide"')
  .replace(/<h2>([^<]+)<\/h2>/g, (_, title) => {
    const id = title.toLowerCase().replace(/[^\w]+/g, '-')
    sections.push({ id, title })
    return `<h2 id="${id}">${title}</h2>`
  })
const menu = sections.map(({ id, title }) => `<a href="#${id}">${title}</a>`).join('\n')
for (const file of ['overview', 'source']) {
  const data = (await readFile('docs/' + file + '.png')).toString('base64')
  body = body.replace(
    'src="docs/' + file + '.png"',
    `width="1440" height="900" src="data:image/png;base64,${data}"`,
  )
}
const icon = await readFile('public/stack-to-source.svg', 'utf8')
const assets = await readdir('dist/assets')
const font = (name) =>
  '/assets/' + assets.find((f) => f.startsWith(name + '-latin-wght-normal-') && f.endsWith('.woff2'))
const style = await readFile('docs/guide.css', 'utf8')
await writeFile(
  'dist/guide.html',
  `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="author" content="Alex Haas">
<title>Stack to Source · User guide</title>
<link rel="icon" href="/stack-to-source.svg">
<style>
@font-face{font-family:Inter;font-weight:100 900;font-display:swap;src:url('${font('inter')}') format('woff2')}
@font-face{font-family:JetBrains;font-weight:100 800;font-display:swap;src:url('${font('jetbrains-mono')}') format('woff2')}
${style}
</style>
</head>
<body>
<header><div><a class="brand" href="/">${icon}Stack to Source</a><span>Guide</span><a class="return" href="/">Open map <span aria-hidden="true">↗</span></a></div></header>
<main><nav aria-label="In this guide"><b>In this guide</b>${menu}</nav>
<article>${body}</article></main></body></html>`,
)
