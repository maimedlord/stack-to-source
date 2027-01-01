import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import { journeyStatus, type Journey } from '../src/model'

const scan = (files: Record<string, string>) =>
  buildModel({
    title: 'Examples',
    inputs: Object.entries(files).map(([path, text]) => ({ path, text })),
  })
const under = (dir: string, files: Record<string, string>) =>
  Object.fromEntries(Object.entries(files).map(([path, text]) => [dir + '/' + path, text]))
function hops(j: Journey, kind: string) {
  return j.branches.flatMap((b) => b.hops.filter((h) => h.kind === kind))
}
const proxy =
  "const { createProxyMiddleware } = require('http-proxy-middleware')\nmodule.exports = function(app) {\n app.use('/api', createProxyMiddleware({\n  target:'http://backend:8100',\n  pathRewrite:{'^/api':''}\n }))\n}"
const app = {
  'compose.yaml':
    "services:\n  frontend:\n    build: ./frontend\n    depends_on: [backend]\n  backend:\n    build:\n      context: backend\n    depends_on: [db]\n    ports:\n      - '9100:8100'\n  db:\n    image: postgres:16",
  'compose.deploy.yaml': 'services:\n  db:\n    restart: always',
  'frontend/src/setupProxy.js': proxy,
  'frontend/src/App.js': "button.addEventListener('click',()=>fetch('/api/notes'))",
  'backend/main.js': "app.get('/notes',(req,res)=>{\n db.query('SELECT * FROM notes')\n})",
  'backend/schema.sql': 'CREATE TABLE notes(id INT);',
}
test('a base image survives a restart-only overlay and every service section retains its own source', () => {
  const m = scan(app)
  const db = m.items.get('svc:db')!
  assert.equal(db.role, 'postgres')
  assert.equal(db.file, 'compose.yaml')
  assert.equal(db.span!.start, 11)
  assert.equal(db.children.length, 2)
  for (const p of ['compose.yaml', 'compose.deploy.yaml'])
    assert.equal(m.items.get('compose:' + p + '#db')!.parent, db.id)
  const conflict = scan({ ...app, 'compose.local.yml': 'services:\n  db:\n    image: redis:7' })
  assert.equal(conflict.items.get('svc:db')!.role, 'normal')
})
test('same-named services, proxy rules, handlers and tables are local to a Compose project', () => {
  const m = scan({
    ...under('a', app),
    ...under('b', app),
    'other/compose.yml': 'services:\n  backend:\n    build: .',
    'other/nginx.conf': 'server {location /api {proxy_pass http://backend:9000;}}',
    'unrelated/compose.yml': 'services:\n  backend:\n    depends_on: [db]',
  })
  assert.equal(m.journeys.length, 2)
  for (const [i, p] of ['a', 'b'].entries()) {
    const j = m.journeys[i]
    assert.equal(journeyStatus(j), 'database')
    assert.equal(j.application, p)
    assert.equal(hops(j, 'service')[0].node, 'compose:' + p + '/compose.yaml#backend')
    assert.equal(hops(j, 'proxy')[0].title, 'Development proxy')
    assert.equal(hops(j, 'handler')[0].proof[0].file, p + '/backend/main.js')
    assert.equal(hops(j, 'table')[0].proof[0].file, p + '/backend/schema.sql')
    assert.ok(j.branches[0].hops.every((h) => h.proof.every((r) => r.file.startsWith(p + '/'))))
    assert.ok(
      m.links.some(
        (l) =>
          l.label === 'depends_on' &&
          l.from === 'compose:' + p + '/compose.yaml#backend' &&
          l.to === 'svc:' + p + '/db',
      ),
    )
  }
  assert.ok(!m.links.some((l) => l.from === 'compose:unrelated/compose.yml#backend'))
})
test('dynamic rewrites, conflicting ports and non-local proxy targets cannot inherit an unrelated route', () => {
  for (const altered of [
    proxy.replace("''", 'rewrite()'),
    proxy.replace('8100', '8101'),
    proxy.replace('backend:8100', 'external.example.com:8100'),
    proxy.replace('http-proxy-middleware', 'something-else'),
    proxy.replace('^/api', '^/ap.*'),
  ]) {
    const m = scan({ ...app, 'frontend/src/setupProxy.js': altered })
    assert.equal(journeyStatus(m.journeys[0]), 'partial')
    assert.equal(hops(m.journeys[0], 'handler').length, 0)
  }
})
test('published loopback port maps to a service, a metadata query stays tableless', () => {
  const m = scan({
    ...app,
    'frontend/src/App.js': "button.addEventListener('click',()=>fetch('http://localhost:9100/notes'))",
    'backend/main.js':
      "app.get('/notes', (req,res)=>{\n db.raw('select version() version').then(send)\n})",
  })
  const j = m.journeys[0]
  assert.equal(journeyStatus(j), 'partial')
  assert.ok(hops(j, 'service')[0].proof.some((r) => r.label === 'Published port' && r.line === 10))
  assert.equal(hops(j, 'sql')[0].title, 'SELECT VERSION()')
  assert.equal(hops(j, 'table').length, 0)
  assert.ok(j.branches[0].gaps.some((g) => g.includes('no table')))
})

const spring = {
  ...app,
  'backend/main.js': '',
  'backend/demo/Notes.java':
    'package demo;\nimport org.springframework.web.bind.annotation.RestController;\nimport org.springframework.web.bind.annotation.GetMapping;\nimport org.springframework.beans.factory.annotation.Autowired;\nimport demo.data.NoteRepo;\n@RestController public class Notes {\n @Autowired private NoteRepo repo;\n @GetMapping("/notes")\n public Note read() {\n  return repo.findById(5).orElse(null);\n }\n}',
  'backend/demo/data/NoteRepo.java':
    'package demo.data;\nimport org.springframework.data.repository.CrudRepository;\nimport demo.models.Note;\npublic interface NoteRepo extends CrudRepository<Note,Integer> {}',
  'backend/demo/models/Note.java':
    'package demo.models;\nimport jakarta.persistence.Table;\nimport jakarta.persistence.Entity;\n@Entity\n@Table(name="rows")\npublic class Note { }',
}
test('a Spring REST controller can reach a repository type and a declared JPA table', () => {
  const m = scan(spring)
  const j = m.journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.equal(hops(j, 'table')[0].title, 'rows')
  assert.ok(hops(j, 'sql')[0].proof.some((r) => r.file.endsWith('NoteRepo.java') && r.line === 4))
  assert.equal(hops(j, 'table')[0].proof[0].line, 5)
  for (const [file, before, after] of [
    ['backend/demo/Notes.java', '@Autowired', ''],
    ['backend/demo/Notes.java', 'read()', 'read(NoteRepo repo)'],
    ['backend/demo/Notes.java', 'GetMapping;', 'PutMapping;'],
    ['backend/demo/data/NoteRepo.java', 'CrudRepository<Note', 'CrudRepository<Other'],
    ['backend/demo/models/Note.java', 'jakarta.persistence.Entity', 'other.Entity'],
    ['backend/demo/models/Note.java', '@Table(name="rows")', ''],
  ] as const) {
    const variant = scan({ ...spring, [file]: spring[file].replace(before, after) })
    assert.equal(journeyStatus(variant.journeys[0]), 'partial', before)
  }
})
const actix = {
  ...app,
  'backend/main.js': '',
  'backend/src/main.rs':
    'use actix_web::{get,App};\nmod records;\n#[get("/notes")]\nasync fn index(){\n records::Record::all(&connection).await;\n}\nfn main(){\n App::new().service(index);\n}',
  'backend/src/records.rs':
    'use tokio_postgres::GenericClient;\nimpl Record {\n pub async fn all<C: GenericClient>(client: &C){\n  let stmt=client.prepare("SELECT * FROM notes").await?;\n  client.query(&stmt, &[]).await?;\n }\n}',
}
test('Actix services reach awaited prepared statements in declared Rust modules', () => {
  const m = scan(actix)
  const j = m.journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.ok(hops(j, 'handler')[0].proof.some((p) => p.line === 8))
  assert.ok(hops(j, 'call').some((h) => h.title === 'Record::all'))
  assert.ok(hops(j, 'sql')[0].proof.some((p) => p.line === 5 && p.file.endsWith('records.rs')))
  for (const [file, before, after] of [
    ['backend/src/main.rs', 'service(index)', 'service(other)'],
    ['backend/src/main.rs', 'mod records;', ''],
    ['backend/src/main.rs', '#[get', '// #[get'],
    ['backend/src/records.rs', 'client.query', 'other.query'],
    ['backend/src/records.rs', '&stmt', '&unknown'],
    ['backend/src/records.rs', '&[]).await', '&[])'],
    ['backend/src/records.rs', 'client.query', '// client.query'],
  ] as const) {
    const variant = scan({ ...actix, [file]: actix[file].replace(before, after) })
    assert.equal(journeyStatus(variant.journeys[0]), 'partial', before)
  }
})
const hyper = {
  ...app,
  'backend/main.js': '',
  'backend/schema.sql': '',
  'frontend/src/App.js':
    "form.addEventListener('submit',()=>fetch('http://localhost:9100/notes',{method:'POST'}))\nbutton.addEventListener('click',()=>fetch('http://localhost:9100/notes'))",
  'backend/src/main.rs':
    'use hyper::{Method,Request};\nuse hyper::service::service_fn;\nuse mysql_async::prelude::*;\nasync fn api(req: Request<Body>,pool:Pool) {\n match (req.method(),req.uri().path()) {\n  (&Method::GET,"/notes")=>{\n   let mut conn=pool.get_conn().await.unwrap();\n   "CREATE TABLE notes(id int);".ignore(&mut conn).await?;\n  }\n  (&Method::POST,"/notes")=>{\n   let mut conn=pool.get_conn().await.unwrap();\n   "INSERT INTO notes VALUES(1)".with(()).ignore(&mut conn).await?;\n  }\n  _=>error()\n }\n}\nfn main(){service_fn(move |req| { api(req,pool) });}',
}
test('Hyper match arms have independent methods, with separate evidence for schema creation', () => {
  const m = scan(hyper)
  assert.equal(m.journeys.length, 2)
  for (const j of m.journeys) {
    assert.equal(journeyStatus(j), 'database')
    assert.deepEqual(
      hops(j, 'sql').map((h) => h.title),
      [j.method === 'GET' ? 'CREATE TABLE notes' : 'INSERT INTO notes'],
    )
    assert.equal(hops(j, 'table')[0].proof[0].line, 8)
  }
  for (const [before, after] of [
    ['api(req,pool)', 'other(req,pool)'],
    ['req.method()', 'other.method()'],
    ['.ignore(&mut conn).await?;', '.ignore(&mut conn);'],
    ['pool.get_conn()', 'other()'],
  ]) {
    const m = scan({
      ...hyper,
      'backend/src/main.rs': hyper['backend/src/main.rs'].replace(before, after),
    })
    assert.ok(
      m.journeys.every((j) => journeyStatus(j) === 'partial'),
      before,
    )
  }
})

test('list and map service dependencies cite each specific line', () => {
  for (const value of ['\n      - db', '\n      db:\n        condition: service_healthy']) {
    const m = scan({ ...app, 'compose.yaml': app['compose.yaml'].replace(' [db]', value) })
    const refs = m.links.filter((l) => l.label === 'depends_on')
    assert.deepEqual(refs.map((l) => l.evidence?.line).sort(), [4, 9])
    assert.equal(refs.find((l) => l.to === 'svc:db')?.supporting?.[0].line, 5)
  }
})
