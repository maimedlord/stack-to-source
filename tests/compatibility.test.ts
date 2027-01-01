import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import { journeyCounts, journeyStatus, type Model } from '../src/model'

const scan = (files: Record<string, string>) =>
  buildModel({ title: 'Example', inputs: Object.entries(files).map(([path, text]) => ({ path, text })) })
function verify(m: Model) {
  assert.ok(m.journeys.length)
  for (const j of m.journeys)
    for (const b of j.branches)
      for (const h of b.hops) {
        assert.ok(m.items.has(h.node), h.node)
        assert.ok(h.proof.length > 0)
        for (const r of h.proof)
          assert.ok(m.files.get(r.file)?.split('\n')[r.line - 1]?.trim(), r.file + ':' + r.line)
      }
}
function methodCase(body: string) {
  const m = scan({
    'web/submit.js':
      "button.addEventListener('click', () => fetch('/entry'))\nbutton.addEventListener('click', () => fetch('/entry', {method:'POST'}))",
    'server.py':
      "def save():\n    db.execute('INSERT INTO entries VALUES(1)')\n@app.route('/entry',methods=('GET','POST'))\ndef entry():\n" +
      body,
    'schema.sql': 'CREATE TABLE entries (k int);',
  })
  verify(m)
  assert.equal(m.journeys.length, 2)
  return m
}
for (const body of [
  '    if request.method == "POST":\n        db.execute("INSERT INTO entries VALUES(2)")',
  '    if request.method == "POST" and valid():\n        save()',
  '    if flask.request.method != "POST":\n        return "read"\n    save()',
  '    if request.method == "GET":\n        return "read"\n    else:\n        save()',
  '    if request.method in ("PUT","POST"):\n        save()',
]) {
  test('HTTP guards restrict SQL and helper calls · ' + body.trim().split('\n')[0], () => {
    const m = methodCase(body)
    assert.deepEqual(journeyCounts(m.journeys), { database: 1, partial: 1, response: 0 })
    const get = m.journeys.find((j) => j.method === 'GET')!
    const post = m.journeys.find((j) => j.method === 'POST')!
    assert.equal(journeyStatus(post), 'database')
    assert.equal(
      get.branches.some((b) => b.hops.some((h) => h.kind === 'sql')),
      false,
    )
    assert.ok(get.branches[0].review?.some((r) => r.label.includes('method guard')))
    assert.ok(post.branches[0].hops.some((h) => h.proof.some((r) => r.label.includes('method guard'))))
  })
}
test('a read-only guard cannot hide the write outside its branch', () => {
  const m = methodCase('    if request.method == "GET":\n        log()\n    save()')
  assert.equal(journeyCounts(m.journeys).database, 2)
})

const commonApp = {
  'web/index.js': "form.addEventListener('submit', () => fetch('/visits', {method:'POST'}))",
  'app.js': "const store=require('./routes/store')\napp.post('/visits',store)",
  'routes/store.js':
    "const db = require('../db')\nmodule.exports = async (req,res) => {\n await db.insert(req.body)\n res.end()\n}",
  'db/index.js':
    "if (process.env.USE_SERVER) module.exports = require('./server')\nelse module.exports = require('./local')",
  'db/server.js':
    "const db = createPool()\nfunction setup() { db.query('CREATE TABLE visits(id INT)') }\nfunction insert(row){ db.query('INSERT INTO visits VALUES(?)',row) }\nmodule.exports = {insert}",
  'db/local.js':
    "let db\nfunction setup() {\n db=connect()\n db.run('CREATE TABLE visits(id INT)')\n}\nfunction insert(row){ db.run('INSERT INTO visits VALUES(?)',row) }\nmodule.exports = {insert}",
}
test('static CommonJS imports preserve both sides of a conditional database adapter', () => {
  const m = scan(commonApp)
  verify(m)
  const j = m.journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.equal(j.deployment, 'unverified')
  assert.equal(j.branches.length, 2)
  for (const b of j.branches) {
    assert.match(b.name, /USE_SERVER/)
    assert.equal(b.review, undefined)
    const [event, req, handler, call, sql, table] = b.hops
    assert.equal(event.kind, 'event')
    assert.equal(req.kind, 'request')
    assert.equal(handler.proof[0].file, 'app.js')
    assert.ok(handler.proof.some((p) => p.file === 'routes/store.js' && p.line === 2))
    assert.ok(call.proof.some((p) => p.file === 'db/index.js'))
    assert.equal(sql.proof[0].file, table.proof[0].file)
  }
  assert.deepEqual(j.branches.map((b) => b.hops.at(-1)!.proof[0].file).sort(), [
    'db/local.js',
    'db/server.js',
  ])
})
test('missing and ambiguous module choices never count as verified', () => {
  for (const change of [
    {
      'app.js': "const store=require('./routes/store')\nfunction init(store){app.post('/visits',store)}",
    },
    {
      'app.js':
        "const store=require('./routes/store')\nfunction init({store}){app.post('/visits',store)}",
    },
    {
      'app.js':
        "const store=require('./routes/store')\nfunction init(){const {handle:store}=other;app.post('/visits',store)}",
    },
    { 'db/local.js': 'function insert() {} \nmodule.exports = {insert}' },
    { 'db/index.js': 'module.exports = require(process.env.PLUGIN)' },
    { 'db/index.js': "module.exports = require('./server')\nmodule.exports = require('./local')" },
    {
      'db/local.js': commonApp['db/local.js'].replace('function insert(row)', 'function insert(db,row)'),
    },
  ]) {
    const m = scan({ ...commonApp, ...change })
    assert.equal(journeyStatus(m.journeys[0]), 'partial')
  }
})
test('destructured CommonJS aliases and property handlers resolve explicit exports', () => {
  for (const handler of [
    "const {read: load}=require('./handler')\napp.get('/v',load)",
    "const routes=require('./handler')\napp.get('/v',routes.read)",
  ]) {
    const m = scan({
      'web/events.js': "button.addEventListener('click',()=> fetch('/v'))",
      'app.js': handler,
      'handler.js': "exports.read = (req,res) => { db.query('SELECT * FROM visits') }",
      'schema.sql': 'CREATE TABLE visits(id INT)',
    })
    verify(m)
    assert.equal(journeyStatus(m.journeys[0]), 'database')
  }
})

const subscription = {
  'app/page.tsx':
    "'use client'\nimport useSWR from 'swr'\nconst load=(key:string) => fetch(key).then(r=>r.json())\nexport function Panel(){\n const {data} = useSWR<User>('/api/records',load)\n return <div>{data}</div>\n}",
  'app/api/records/route.ts':
    "import { lookup } from '@/data/lookup'\nexport async function GET(){ return Response.json(await lookup()) }",
  'data/lookup.ts':
    "import { db } from './db'\nimport { records } from './schema'\nexport async function lookup() {\n return await db.select().from(records)\n}",
  'data/db.ts':
    "import { drizzle } from 'drizzle-orm/node-postgres'\nimport * as schema from './schema'\nexport const db = drizzle(pool, {schema})",
  'data/schema.ts':
    "import { pgTable } from 'drizzle-orm/pg-core'\nexport const records = pgTable('notes',{})",
}
test('SWR keys connect the invoked typed fetcher, App Router handler, query and imported table', () => {
  const m = scan(subscription)
  verify(m)
  const j = m.journeys[0]
  assert.equal(j.origin, 'browser')
  assert.equal(journeyStatus(j), 'database')
  const b = j.branches[0]
  assert.deepEqual(
    b.hops.map((x) => x.kind),
    ['event', 'call', 'request', 'handler', 'call', 'sql', 'table'],
  )
  assert.equal(b.hops[0].proof[0].line, 5)
  assert.equal(b.hops[2].proof[0].line, 3)
  assert.equal(b.hops.at(-1)!.title, 'notes')
  assert.ok(b.hops.at(-2)!.proof.some((r) => r.file === 'data/db.ts'))
})
test('SWR needs a real hook, client, executed query, and exported method', () => {
  for (const [file, before, after] of [
    ['app/page.tsx', "'swr'", "'not-swr'"],
    ['app/page.tsx', "'/api/records',load", "'/api/records',unknown"],
    ['data/db.ts', 'drizzle-orm/node-postgres', 'different-library'],
    ['data/lookup.ts', 'return await', 'const query ='],
    ['app/api/records/route.ts', 'export async', 'async'],
    ['data/schema.ts', 'drizzle-orm/pg-core', 'other-schema'],
  ]) {
    const m = scan({
      ...subscription,
      [file]: subscription[file as keyof typeof subscription].replace(before, after),
    })
    assert.equal(journeyCounts(m.journeys).database, 0, file)
  }
})
test('Drizzle relationships require matching schema registration and relation declarations', () => {
  const records =
    subscription['data/schema.ts'] +
    "\nimport { relations } from 'drizzle-orm'\nexport const teams=pgTable('teams', {})\nexport const related=relations(records, ({one})=>({ team:one(teams,{}) }))"
  const query = subscription['data/lookup.ts'].replace(
    'db.select().from(records)',
    'db.query.records.findFirst({with:{team:true}})',
  )
  const m = scan({ ...subscription, 'data/schema.ts': records, 'data/lookup.ts': query })
  verify(m)
  assert.deepEqual(
    m.journeys[0].branches.map((b) => b.hops.at(-1)?.title),
    ['notes', 'teams'],
  )
  assert.equal(m.journeys[0].branches[1].hops.at(-2)?.title, 'Related rows in teams')
  assert.match(m.journeys[0].branches[1].hops.at(-2)!.detail, /db\.query\.records\.findFirst/)
  assert.equal(journeyStatus(m.journeys[0]), 'database')
  const unknown = scan({ ...subscription, 'data/lookup.ts': query })
  assert.equal(journeyStatus(unknown.journeys[0]), 'partial')
})

const sdkFiles = {
  'frontend/client/http.ts': "import {createClient} from './factory'\nexport const http=createClient()",
  'frontend/client/index.ts': "export {Notes} from './sdk'",
  'frontend/client/sdk.ts':
    "import {http} from './http'\nexport class Unrelated {\n static list() {return http.get({url:'/wrong'})}\n}\nexport class Notes {\n static list(options?:Config) {\n  return (options?.client ?? http).get<Data>({\n    url:'/v1/notes', ...options})\n }\n static add() {return http.post({url:'/v1/notes'})}\n}",
  'frontend/Notes.tsx':
    "import {Notes as Api} from './client'\nimport {useQuery} from '@tanstack/react-query'\nfunction options(){\n return {queryFn:()=>Api.list(),queryKey:['notes']}\n}\nexport function NotesPage(){\n const data=useQuery(options())\n return <div />\n}",
  'backend/settings.py':
    "from pydantic_settings import BaseSettings\nclass Config(BaseSettings):\n    PREFIX: str = '/v1'\nsettings=Config()",
  'backend/records.py':
    'from sqlmodel import SQLModel\nclass NoteInput(SQLModel):\n    subject: str\nclass Note(NoteInput, table=True):\n    id: int',
  'backend/routes.py':
    "from fastapi import APIRouter\nfrom sqlmodel import select\nfrom records import Note,NoteInput\nrouter=APIRouter(prefix='/notes')\n@router.get('')\ndef list_notes(session):\n    stmt=select(Note)\n    return session.exec(stmt).all()\n@router.post('')\ndef new_note(session, body):\n    note=Note.model_validate(body)\n    session.add(note)\n    session.commit()",
  'backend/main.py':
    'from fastapi import FastAPI\nfrom routes import router\nfrom settings import settings\napp=FastAPI()\napp.include_router(router,prefix=settings.PREFIX)',
}
test('React Query resolves an invoked static SDK method through a barrel and a mounted SQLModel router', () => {
  const m = scan(sdkFiles)
  verify(m)
  assert.equal(m.journeys.length, 1)
  const j = m.journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.equal(j.origin, 'browser')
  assert.equal(j.name, 'GET /v1/notes')
  assert.ok(j.deploymentNotes.some((s) => s.includes('default')))
  const b = j.branches[0]
  assert.equal(b.hops.at(-1)!.title, 'note')
  assert.equal(b.hops.at(-1)!.proof[0].file, 'backend/records.py')
  for (const label of [
    'Default router prefix',
    'Client re-export',
    'Query options returned',
    'Client method',
  ])
    assert.ok(
      b.hops.some((h) => h.proof.some((p) => p.label === label)),
      label,
    )
})
test('a generated client, schema name or query callback alone cannot prove a journey', () => {
  for (const [file, before, after] of [
    ['frontend/Notes.tsx', 'Api.list()', "Api.list({url:'/elsewhere'})"],
    ['frontend/Notes.tsx', 'Api.list()', 'Api.list({...config})'],
    ['frontend/Notes.tsx', 'Api.list()', 'Api.list({client:foreign})'],
    ['frontend/Notes.tsx', 'function options()', 'function options(Api)'],
    ['frontend/Notes.tsx', 'queryKey:', 'enabled:false,queryKey:'],
    ['frontend/Notes.tsx', '@tanstack/react-query', 'other-library'],
    ['backend/settings.py', "'/v1'", "getenv('PREFIX')"],
    ['backend/routes.py', 'select(Note)', 'select(NoteInput)'],
    ['backend/records.py', 'table=True', 'table=False'],
    ['backend/records.py', 'from sqlmodel', 'from unrelated'],
    ['frontend/client/index.ts', 'export {Notes}', 'export {Unrelated}'],
  ]) {
    const m = scan({
      ...sdkFiles,
      [file]: sdkFiles[file as keyof typeof sdkFiles].replace(before, after),
    })
    assert.equal(journeyCounts(m.journeys).database, 0, after)
  }
})
const mutationFiles = {
  ...sdkFiles,
  'frontend/Notes.tsx':
    "import {useAdd} from './useAdd'\nimport {useForm} from 'react-hook-form'\nexport function AddPage(){\n const form=useForm<Data>()\n const {create: createNote}=useAdd()\n function submit(data){\n   createNote.mutate(data)\n }\n return <form onSubmit={form.handleSubmit(submit)}/>\n}",
  'frontend/useAdd.ts':
    "import {useMutation} from '@tanstack/react-query'\nimport {Notes} from './client'\nexport function useAdd(){\n const create=useMutation({mutationFn:data=>Notes.add(data)})\n return {create}\n}",
}
test('a submitted form must dispatch the mutation returned by its custom hook', () => {
  const m = scan(mutationFiles)
  verify(m)
  const j = m.journeys[0]
  assert.equal(j.name, 'POST /v1/notes')
  assert.equal(journeyStatus(j), 'database')
  assert.equal(j.branches[0].hops.at(-2)?.title, 'INSERT INTO note')
  const evidence = j.branches[0].hops.at(-2)!.proof
  assert.equal(evidence[0].line, 12)
  assert.ok(evidence.some((p) => p.line === 11 && p.label === 'Model reference'))
  assert.ok(evidence.some((p) => p.line === 13 && p.label === 'Session flush or commit'))
  const step = j.branches[0].hops[0]
  for (const label of [
    'Event binding',
    'Component calls custom hook',
    'Form controller',
    'Mutation dispatch',
    'Mutation registration',
  ])
    assert.ok(
      step.proof.some((p) => p.label === label),
      label,
    )
  for (const [key, before, after] of [
    ['frontend/Notes.tsx', 'handleSubmit(submit)', 'handleSubmit(other)'],
    ['frontend/Notes.tsx', 'createNote.mutate', 'other.mutate'],
    ['frontend/useAdd.ts', 'return {create}', 'return {}'],
    ['frontend/useAdd.ts', 'return {create}', 'return {create:anotherMutation}'],
    ['backend/routes.py', 'session.commit()', 'pass'],
    ['backend/routes.py', 'session.commit()', 'session.rollback()\n    session.commit()'],
    ['backend/routes.py', 'session.commit()', 'return\n    session.commit()'],
    ['backend/routes.py', 'session.commit()', 'if unrelated:\n        session.commit()'],
    [
      'backend/routes.py',
      'session.add(note)\n    session.commit()',
      'cache.add(note)\n    cache.commit()',
    ],
    ['backend/routes.py', 'Note.model_validate', 'NoteInput.model_validate'],
  ]) {
    const m = scan({
      ...mutationFiles,
      [key]: mutationFiles[key as keyof typeof mutationFiles].replace(before, after),
    })
    assert.equal(journeyCounts(m.journeys).database, 0, before)
  }
})
const apiFiles = {
  'web/widget.js':
    "button.addEventListener('click',()=>fetch('/notes/mine'))\nbutton.addEventListener('click',()=>fetch('/notes/mine',{method:'PATCH'}))\nbutton.addEventListener('click',()=>fetch('/notes/mine',{method:'DELETE'}))",
  'records.py': sdkFiles['backend/records.py'],
  'deps.py':
    'from typing import Annotated\nfrom fastapi import Depends\nfrom records import Note\ndef lookup(session) -> Note:\n    return session.get(Note, 1)\nMine = Annotated[Note, Depends(lookup)]',
  'api.py':
    "from fastapi import APIRouter,FastAPI\nfrom deps import Mine\nrouter=APIRouter(prefix='/notes')\n@router.get('/mine')\ndef mine(note: Mine):\n    return note\n@router.patch('/mine')\ndef change(note: Mine,session):\n    note.subject = 'new'\n    session.add(note)\n    session.commit()\n@router.delete('/mine')\ndef erase(note: Mine,session):\n    session.delete(note)\n    session.commit()\n@router.get('/{id}')\ndef by_id(id):\n    return 1\napp=FastAPI()\napp.include_router(router)",
}
test('FastAPI ordered literals, returned Annotated dependencies and persisted model mutations carry separate proof', () => {
  const m = scan(apiFiles)
  verify(m)
  assert.equal(journeyCounts(m.journeys).database, 3)
  assert.deepEqual(
    m.journeys.map((j) => j.branches[0].hops.at(-2)!.title),
    ['SELECT … FROM note', 'SAVE note', 'DELETE FROM note'],
  )
  const get = m.journeys[0].branches[0]
  assert.ok(
    get.hops.some((h) => h.proof.some((p) => p.label === 'Parameterized route registered later')),
  )
  assert.ok(get.hops.some((h) => h.proof.some((p) => p.label === 'Annotated dependency')))
  for (const j of m.journeys) assert.equal(j.branches.length, 1)
})
test('dependency lookups cannot certify unrelated responses, unresolved providers, or uncommitted writes', () => {
  for (const [key, before, after, expected] of [
    ['api.py', '    return note', '    return 1', 2],
    ['api.py', '    session.commit()', '    pass', 2],
    ['api.py', "    note.subject = 'new'", '    pass', 2],
    [
      'api.py',
      "@router.get('/mine')",
      "@router.get('/{other}')\ndef generic(other):\n    return 1\n@router.get('/mine')",
      2,
    ],
    ['deps.py', 'Depends(lookup)', 'Depends(unknown)', 0],
    ['deps.py', '-> Note', '-> Other', 0],
  ] as const) {
    const m = scan({ ...apiFiles, [key]: apiFiles[key].replace(before, after) })
    assert.equal(journeyCounts(m.journeys).database, expected, after)
  }
})

test('unknown HTTP method comparisons cannot certify either branch', () => {
  const m = methodCase(
    '    if request.method == mode:\n        save()\n    else:\n        db.execute("SELECT * FROM entries")',
  )
  for (const j of m.journeys) {
    assert.equal(journeyStatus(j), 'partial')
    assert.ok(j.branches[0].gaps.some((g) => g.includes('method guard')))
    assert.ok(!j.branches[0].hops.some((h) => h.kind === 'sql'))
  }
})
test('a local parameter shadowing a CommonJS import cannot claim the imported database call', () => {
  const m = scan({
    ...commonApp,
    'routes/store.js': commonApp['routes/store.js'].replace('(req,res)', '(req,res,db)'),
  })
  assert.equal(journeyStatus(m.journeys[0]), 'partial')
  assert.ok(!m.journeys[0].branches.some((b) => b.hops.some((h) => h.kind === 'sql')))
})

test('an asserted HTTP error in a Python test leaves a possible write open for review', () => {
  const m = scan({
    'tests/test_blog.py':
      "def test_post(client):\n    assert client.post('/post').status_code == 403\n    assert 404 == client.post('/post').status_code\n    reply = client.post('/post')\n    assert reply.status_code == 409\n    assert client.post('/post').status_code != 400\n    assert client.post('/post').status_code == 201\n    client.post('/post')\n    assert other.status_code == 403",
    'server.py': "@app.post('/post')\ndef post():\n    db.execute('INSERT INTO posts VALUES(1)')",
    'schema.sql': 'CREATE TABLE posts (id int);',
  })
  verify(m)
  assert.equal(m.journeys.length, 6)
  for (const j of m.journeys) {
    assert.equal(j.origin, 'test')
    const b = j.branches[0]
    if (j.site.line < 6) {
      assert.equal(b.status, 'partial')
      assert.ok(!b.hops.some((h) => h.kind === 'sql'))
      assert.match(b.review![0].label, /Test expects HTTP 4/)
      assert.equal(b.review![0].line, j.site.line === 4 ? 5 : j.site.line)
      assert.equal(b.review![1].file, 'server.py')
    } else assert.equal(b.status, 'database')
  }
})
