import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import { journeyCounts, journeyStatus, type Input, type Journey, type Model } from '../src/model'

const file = (path: string, text: string): Input => ({ path, text })
function scan(inputs: Input[]) {
  const m = buildModel({ title: 'Library', inputs })
  assert.deepEqual(m.warnings, [])
  assertProof(m)
  return m
}
function assertProof(m: Model) {
  for (const j of m.journeys) {
    assert.ok(m.files.get(j.site.file)?.split('\n')[j.site.line - 1]?.trim())
    for (const b of j.branches) {
      assert.equal(b.status === 'partial', !!b.gaps.length)
      for (const h of b.hops) {
        assert.ok(m.items.has(h.node))
        for (const p of h.proof) {
          assert.ok(m.files.get(p.file)?.split('\n')[p.line - 1]?.trim(), p.file + ':' + p.line)
        }
      }
      if (b.status === 'database') {
        const kinds = b.hops.map((h) => h.kind)
        if (j.origin === 'browser') assert.equal(kinds[0], 'event')
        assert.ok(kinds.includes('handler'))
        assert.deepEqual(kinds.slice(-2), ['sql', 'table'])
      }
    }
  }
}
const find = (m: Model, name: string): Journey => {
  const j = m.journeys.find((j) => j.name === name)
  assert.ok(j, 'Missing ' + name + ' in ' + m.journeys.map((j) => j.name).join(', '))
  return j
}
const web = file(
  'web/App.jsx',
  `import {useResults} from "./net"
export function Shelf(){
  const data=useResults("shelf")
  return <div>{data}</div>
}`,
)
const network = file(
  'web/net.js',
  `import {useEffect} from "react"
export function useResults(path) {
  useEffect(()=>{ if (path) request(path) },[path])
}
export async function request(section, filters, method=filters ? "POST" : "GET") {
  return fetch("./v1/"+section,{method, body:filters})
}`,
)
const service = file(
  'app.py',
  `from .records import Library
from pathlib import Path
def create_shelf():
    stacks = Library()
    portal = FastAPI()
    @portal.get("/")
    def catalog_index():
        pages = Path("static/catalog")
        return FileResponse(pages / "index.html")
    for extension in stacks.sections:
        extension.install(portal, stacks)
    return portal`,
)
const records = file(
  'records.py',
  `class Library:
    def __init__(self):
        from .catalog import list_sections
        self.sections = list_sections()
        for section in self.sections:
            db.executescript(section.bootstrap)
    def load(self):
        return db.execute("SELECT id FROM books JOIN authors ON author = authors.id")`,
)
const routes = file(
  'routes.py',
  `def register(server,lib):
    @server.get("/v1/shelf")
    def browse():
        return lib.load()`,
)
const schema = file(
  'tables.py',
  `DDL = """
CREATE TABLE IF NOT EXISTS books(id INT, author INT);
CREATE TABLE authors(id INT);
"""
ignored = "CREATE TABLE books(id INT)"`,
)
const catalog = file(
  'catalog.py',
  `def list_sections():
    from . import routes, tables
    return (Section("shelf", bootstrap=tables.DDL, install=routes.register),)`,
)
const app = [web, network, service, records, routes, schema, catalog]
test('two nested applications keep their hook, registration, receiver and executed schemas separate', () => {
  const inputs = ['apps/north', 'apps/south'].flatMap((root) =>
    app.map((f) => file(root + '/' + f.path, f.text)),
  )
  const m = scan(inputs)
  assert.deepEqual(journeyCounts(m.journeys), { database: 2, response: 0, partial: 0 })
  assert.equal(m.paths.length, 2)
  for (const j of m.journeys) {
    assert.equal(j.name, 'GET /v1/shelf')
    assert.equal(j.origin, 'browser')
    assert.equal(j.deployment, 'unverified')
    assert.equal(j.site.line, 3)
    assert.deepEqual(
      j.branches.map((b) => b.hops.at(-1)?.title),
      ['books', 'authors'],
    )
    const hops = j.branches[0].hops
    assert.deepEqual(
      hops.map((h) => h.kind),
      ['event', 'call', 'call', 'request', 'mount', 'handler', 'call', 'sql', 'table'],
    )
    assert.ok(hops.flatMap((h) => h.proof).every((p) => p.file.startsWith(j.application + '/')))
    assert.ok(hops.at(-1)?.proof.some((p) => p.label === 'Execute registered schema'))
    assert.ok(hops.find((h) => h.kind === 'mount')?.proof.some((p) => p.label === 'Registered callback'))
  }
  assert.deepEqual(scan(inputs.reverse()).journeys, m.journeys)
})
test('dead registrations, unknown relative bases and unused schema constants cannot complete a path', () => {
  for (const [target, before, after] of [
    [catalog, 'install=routes.register', 'unrelated=routes.register'],
    [service, '@portal.get("/")', '@portal.get("/other")'],
    [records, 'db.executescript(section.bootstrap)', 'print(section.bootstrap)'],
    [network, 'useEffect(()=>{ if (path) request(path) },[path])', 'request(path)'],
  ] as const) {
    const m = scan(app.map((f) => (f === target ? file(f.path, f.text.replace(before, after)) : f)))
    assert.equal(journeyStatus(find(m, 'GET /v1/shelf')), 'partial', before)
  }
})
const next = file(
  'frontend/next.config.ts',
  `const host = process.env.ORIGIN ?? "http://localhost:8020"
export default {async rewrites() {
  return [{source:"/catalog/:rest*",destination:` +
    '`${host}/v1/:rest*`' +
    `}]
}}`,
)
const form = file(
  'frontend/View.tsx',
  `export function Form(){
  function send(){return fetch('/catalog/books',{method:"POST"})}
  return <button onClick={send}>Find book</button>
}`,
)
const api = file(
  'backend/app.py',
  `from .database import get_session
from .entities import Book as Title
from sqlalchemy import select as choose
router=APIRouter(prefix="/v1/books")
@router.post("")
def find(db:Session=Depends(get_session)):
    q=choose(Title).where(Title.visible)
    q=(q.limit(10))
    return db.execute(q)
app=FastAPI()
app.include_router(router)`,
)
const provider = file('backend/database.py', 'def get_session():\n    yield session')
const entity = file(
  'backend/entities.py',
  `class Book(Base):
    __tablename__="books"`,
)
test('a Next rewrite, empty FastAPI route, injected session and aliased SQLAlchemy model have separate proof', () => {
  const m = scan([form, next, api, provider, entity])
  const j = find(m, 'POST /catalog/books')
  assert.equal(journeyStatus(j), 'database')
  assert.equal(j.deployment, 'unverified')
  const b = j.branches[0]
  assert.deepEqual(
    b.hops.map((h) => h.kind),
    ['event', 'request', 'proxy', 'mount', 'handler', 'sql', 'table'],
  )
  assert.equal(b.hops.at(-1)?.proof[0].file, entity.path)
  assert.equal(b.hops[2].title, 'Next.js rewrite')
  assert.equal(b.hops.at(-1)?.proof[0].line, 2)
  assert.ok(b.hops.at(-2)?.proof.some((p) => p.file === provider.path))
  assert.ok(b.hops.at(-2)?.proof.some((p) => p.line === 9))
})
test('a remote or conditional rewrite blocks a coincidental local match', () => {
  for (const replacement of ['"https://vendor.invalid"', 'process.env.UNKNOWN']) {
    const config = file(
      next.path,
      next.text.replace('process.env.ORIGIN ?? "http://localhost:8020"', replacement),
    )
    const m = scan([form, config, api, provider, entity])
    const j = m.journeys[0]
    assert.equal(j.matched, false)
    assert.equal(j.deployment, 'conflict')
    assert.equal(journeyStatus(j), 'partial')
  }
})
test('session.add needs an actual model and flush, while an unused or replaced query is not executed', () => {
  const pre = `from sqlalchemy import select
from .entities import Book
@app.post("/catalog/books")
def create():
    unused = select(Book)
    row = Book()
    db.add(row)
`
  const db = (code: string) => scan([form, entity, file('backend/app.py', pre + code)]).journeys[0]
  assert.equal(journeyStatus(db('    db.commit()')), 'database')
  for (const code of [
    '    pass',
    '    other.commit()',
    '    unused=unknown()\n    db.execute(unused)',
  ]) {
    assert.equal(journeyStatus(db(code)), 'partial')
  }
})
test('one helper carries different request methods, including a forwarded prop, without mixing argument values', () => {
  const m = scan([
    file(
      'web/net.ts',
      `export function request(path:string, data?:object, method=data?"POST":"GET"){
    return fetch("/library/"+path,{method,body:JSON.stringify(data)})
  }`,
    ),
    file(
      'web/Page.tsx',
      `import {request as send} from "./net"
function Child({load}){return <button onClick={()=>load("books")}>Load</button>}
export function Page(){
  return <><Child load={send}/><button onClick={()=>send("loan",{})}>Add</button>
  <button onClick={()=>send("loan/42",{}, "DELETE")}>Remove</button></>
}`,
    ),
    file(
      'api/app.py',
      `@app.get("/library/books")
def books(): return db.execute("SELECT * FROM books")
@app.post("/library/loan")
def loan(): return db.execute("INSERT INTO loans VALUES (1)")
@app.delete("/library/loan/{id}")
def remove(): return db.execute("DELETE FROM loans WHERE id=42")`,
    ),
    file('schema.sql', 'CREATE TABLE books(id int);\nCREATE TABLE loans(id int);'),
  ])
  assert.equal(m.journeys.length, 3)
  for (const path of ['GET /library/books', 'POST /library/loan', 'DELETE /library/loan/42'])
    assert.equal(journeyStatus(find(m, path)), 'database')
})
test('a response is only marked complete when the return is supported, independent of deployment', () => {
  const m = scan([
    file(
      'web/page.jsx',
      `function Page(){return <>
    <button onClick={()=>fetch("/ping")}>Ping</button>
    <button onClick={()=>fetch("/stats")}>Stats</button>
    <button onClick={()=>fetch("/file")}>File</button></>}`,
    ),
    file(
      'app.py',
      `@app.get("/ping")
def ping():
    return {"ok":True}
@app.get("/stats")
def stats():
    return query_external()
@app.get("/file")
def info():
    return {"available": path.is_file()}`,
    ),
  ])
  assert.equal(journeyStatus(find(m, 'GET /ping')), 'response')
  assert.equal(journeyStatus(find(m, 'GET /file')), 'response')
  assert.equal(journeyStatus(find(m, 'GET /stats')), 'partial')
  assert.ok(m.journeys.every((j) => j.deployment === 'unverified'))
})
test('unbound browser requests cannot claim an event, and scripts, jobs and tests stay distinct', () => {
  const paths = ['web/a.js', 'jobs/nightly.py', 'tests/check.py', 'lib/client.py']
  const m = scan([
    ...paths.map((path) =>
      file(path, path.endsWith('.py') ? 'requests.get("/list")' : 'fetch("/list")'),
    ),
    file('api/server.py', '@app.get("/list")\ndef get(): return db.execute("SELECT * FROM books")'),
    file('schema.sql', 'CREATE TABLE books(id int);'),
  ])
  assert.equal(m.journeys.length, 4)
  assert.deepEqual(m.journeys.map((j) => j.origin).sort(), ['browser', 'client', 'job', 'test'])
  assert.equal(journeyStatus(m.journeys.find((j) => j.origin === 'browser')!), 'partial')
  assert.equal(
    m.journeys.filter((j) => j.origin !== 'browser' && journeyStatus(j) === 'database').length,
    3,
  )
})

test('an unused JSX callback prop never counts as a click, and a consumed prop links to its real button', () => {
  const component = file(
    'ui/Child.jsx',
    `export default function Child({onSave}) {
    return <button onClick={()=>onSave()}>Save card</button>
}`,
  )
  const page = file(
    'ui/Page.jsx',
    `import Child from './Child'
function Page(){
  function persist(){return fetch('/catalog/books',{method:'POST'})}
  return <Child onSave={persist}/>
}`,
  )
  const code = file(
    'api.py',
    '@app.post("/catalog/books")\ndef save(): return db.execute("SELECT id FROM books")',
  )
  const ddl = file('scripts/ddl.sql', 'CREATE TABLE books(id int);')
  const dead = scan([
    page,
    file(component.path, component.text.replace('onSave()', 'other()')),
    code,
    ddl,
  ])
  assert.equal(journeyStatus(dead.journeys[0]), 'partial')
  const j = scan([page, component, code, ddl]).journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.equal(j.branches[0].hops[0].proof[0].file, component.path)
  assert.ok(j.branches[0].hops.flatMap((h) => h.proof).some((p) => p.file === page.path && p.line === 4))
})
test('executed schema constants, optional SQL filters and grouped joins keep real source line numbers', () => {
  const m = scan([
    file('web/main.js', `document.addEventListener('click',()=>fetch('/cart'))`),
    file(
      'api/main.py',
      `SCHEMA="""
CREATE TABLE lines(id int);
"""
db.executescript(SCHEMA)
text = "CREATE TABLE customer(id int)"
@app.get("/cart")
def list_cart():
    return db.execute("SELECT * FROM lines JOIN customer ON customer.id=lines.id " + ("WHERE id=?" if active else ""))`,
    ),
  ])
  const j = m.journeys[0]
  assert.deepEqual(
    j.branches.map((b) => b.status),
    ['database', 'partial'],
  )
  assert.equal(journeyStatus(j), 'partial')
  assert.equal(j.branches[0].hops.at(-1)?.proof[0].line, 2)
  assert.ok(j.branches[0].hops.at(-1)?.proof.some((p) => p.line === 4))
  assert.equal(j.branches[1].hops.at(-1)?.kind, 'sql')
})
test('a retry inside a request wrapper does not multiply the number of logical browser requests', () => {
  const m = scan([
    file(
      'frontend/api.ts',
      `const base=process.env.PUBLIC_URL ?? ""
function verb(config?:RequestInit){return (config?.method || "GET").toUpperCase()}
function options(init?:RequestInit){return {...init,method:verb(init)}}
export async function load(bookUrl:string,init?:RequestInit){
  const url=bookUrl.startsWith("https://")?bookUrl:` +
        '`${base}${bookUrl}`' +
        `
  const result=await fetch(url,options(init))
  if(!result.ok)return fetch(url,options(init))
  return result
}`,
    ),
    file(
      'frontend/Card.tsx',
      `import {load} from './api'
export function Card(){return <>
<button onClick={()=>load('/books',{method:'POST'})}>Add</button>
<button onClick={()=>load('https://vendor.example/books')}>External</button>
</>}`,
    ),
    file(
      'api/main.py',
      '@app.post("/books")\ndef add():return db.execute("INSERT INTO books VALUES(1)")',
    ),
    file('schema.sql', 'CREATE TABLE books(id int);'),
  ])
  assert.equal(m.journeys.length, 1)
  const j = find(m, 'POST /books')
  assert.equal(journeyStatus(j), 'database')
  const request = j.branches[0].hops.find((h) => h.kind === 'request')!
  assert.ok(request.proof.some((p) => p.line === 7 && p.file === 'frontend/api.ts'))
  assert.ok(request.proof.some((p) => p.line === 2 && p.file === 'frontend/api.ts'))
})
test('the request URL can fork at a conditional without guessing a dynamic method', () => {
  const m = scan([
    file(
      'web/example.jsx',
      `function send(path,method="GET") {return fetch("/"+path,{method})}
function Example(){return <>
  <button onClick={()=>send(flag?"past":"future")}>Calendar</button>
  <button onClick={()=>send("future",unknown)}>Other</button>
</>}`,
    ),
    file(
      'app.py',
      `@app.get("/past")
def past():return {"ok":True}
@app.get("/future")
def future():return {"ok":True}`,
    ),
  ])
  assert.deepEqual(
    m.journeys.map((j) => j.name),
    ['GET /past', 'GET /future', '? /future'],
  )
  assert.deepEqual(journeyCounts(m.journeys), { database: 0, response: 2, partial: 1 })
})
test('a local call to a FastAPI registration function passes the right store, not an unrelated same-named method', () => {
  const m = scan([
    file('web/home.js', 'button.addEventListener("click",()=>fetch("/items"))'),
    file(
      'backend/main.py',
      `from .routes import register as add_routes
from .data import Shelf
def build():
    service=Shelf()
    app=FastAPI()
    add_routes(app,service)
    return app`,
    ),
    file(
      'backend/routes.py',
      `def register(api,store):
    @api.get("/items")
    def items():return store.all()`,
    ),
    file(
      'backend/data.py',
      `class Shelf:
    def all(self):return self.read()
    def read(self):return db.execute("SELECT * FROM books")
class People:
    def all(self):return db.execute("SELECT * FROM decoy")`,
    ),
    file('schema.sql', 'CREATE TABLE books(id int);CREATE TABLE decoy(id int);'),
  ])
  const j = find(m, 'GET /items')
  assert.equal(journeyStatus(j), 'database')
  assert.deepEqual(
    j.branches.map((b) => b.name),
    ['SELECT … FROM books'],
  )
})
test('an injected service resolves a mapped SQLAlchemy join and cites its provider', () => {
  const j = scan([
    form,
    entity,
    file(
      'backend/main.py',
      `from .entities import Book
import sqlalchemy as sa
class Editor(Base):
    __tablename__ = "editors"
class Service:
    def read(self):
        return self.db.execute(sa.select(Book).join(Editor))
def provider():
    return Service()
@app.post("/catalog/books")
def submit(store=Depends(provider)):
    return store.read()`,
    ),
  ]).journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.deepEqual(
    j.branches.map((b) => b.name),
    ['SELECT … FROM books', 'JOIN editors'],
  )
  assert.ok(j.branches[0].hops.flatMap((h) => h.proof).some((p) => p.label === 'Dependency provider'))
})
test('unmounted routers cannot provide a coincidental local source path', () => {
  const j = scan([
    form,
    file('backend/main.py', 'app=FastAPI()'),
    file(
      'backend/unused.py',
      `router=APIRouter(prefix="/catalog")
@router.post("/books")
def save():return db.execute("SELECT * FROM books")`,
    ),
    file('schema.sql', 'CREATE TABLE books(id int)'),
  ]).journeys[0]
  assert.equal(j.matched, false)
})
test('thread pool callbacks carry a receiver and their own execution proof', () => {
  const app = file(
    'api.py',
    `from starlette.concurrency import run_in_threadpool as on_worker
class Catalog:
    def read(self):
        return db.execute("SELECT title FROM books")
catalog=Catalog()
@app.post("/catalog/books")
async def view():
    return await on_worker(
        catalog.read
    )`,
  )
  const j = scan([form, app, file('schema.sql', 'CREATE TABLE books(title text);')]).journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.ok(
    j.branches[0].hops
      .flatMap((h) => h.proof)
      .some((r) => r.label === 'Thread pool callback' && r.line === 9),
  )
  const dead = scan([
    form,
    file(app.path, app.text.replaceAll('run_in_threadpool', 'ignore_callback')),
    file('schema.sql', 'CREATE TABLE books(title text);'),
  ])
  assert.equal(journeyStatus(dead.journeys[0]), 'partial')
})
test('an instance dictionary is a response destination only with initializer and mutation evidence', () => {
  const memory = `class Store:
    def __init__(self):
        self.cache={}
    def remember(self):
        self.cache["visited"]=True
        return self.cache
store=Store()
@app.post("/catalog/books")
def view():return store.remember()`
  const complete = scan([form, file('app.py', memory)]).journeys[0]
  assert.equal(journeyStatus(complete), 'response')
  assert.equal(complete.branches[0].name, 'In-memory state')
  assert.deepEqual(
    complete.branches[0].hops.at(-1)?.proof.map((p) => p.line),
    [5, 3],
  )
  assert.equal(
    journeyStatus(scan([form, file('app.py', memory.replace('{}', 'external()'))]).journeys[0]),
    'partial',
  )
})
test('a context action needs a provider, consumer hook, destructuring and actual event binding', () => {
  const provider = file(
    'web/Actions.tsx',
    `import {createContext,useCallback,useContext,useMemo} from 'react'
const C=createContext<Actions|null>(null)
export function Provider({children}){
  const save=useCallback(()=>fetch('/save'),[])
  const actions=useMemo(()=>({save}),[save])
  return <C.Provider value={actions}>{children}</C.Provider>
}
export function useActions(){
  const c=useContext(C)
  if(!c)throw Error()
  return c
}`,
  )
  const page = file(
    'web/Page.tsx',
    `import {useActions} from './Actions'
function Page(){
  const {save}=useActions()
  return <button onClick={save}>Save</button>
}`,
  )
  const backend = file(
    'api/app.py',
    '@app.get("/save")\ndef save():return db.execute("SELECT * FROM inventory")',
  )
  const ddl = file('schema.sql', 'CREATE TABLE inventory(id int);')
  const j = scan([page, backend, ddl, provider]).journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.ok(j.branches[0].hops[0].proof.some((p) => p.label === 'Context provider'))
  const broken = file(provider.path, provider.text.replace('useContext(C)', 'useContext(Other)'))
  assert.equal(journeyStatus(scan([page, backend, ddl, broken]).journeys[0]), 'partial')
})
test('a registered screen can pass an invoking callback through a spread, while a callback merely stored is not a trigger', () => {
  const page = file(
    'web/app.jsx',
    `import {pages} from './pages'
function Main(){
  function invoke(fn){fn()}
  const props={invoke}
  const Screen=pages[current][0]
  return <Screen {...props}/>
}`,
  )
  const others = [
    file('web/pages.js', 'import {Orders} from "./Orders"\nexport const pages={orders:[Orders]}'),
    file(
      'web/Orders.jsx',
      `export function Orders({invoke}){
      const submit=()=>fetch("/orders")
      return <form onSubmit={event=>invoke(submit)}/>
    }`,
    ),
    file('api.py', '@app.get("/orders")\ndef orders():return db.execute("SELECT id FROM orders")'),
    file('schema.sql', 'CREATE TABLE orders(id int);'),
  ]
  const j = scan([page, ...others]).journeys[0]
  assert.equal(journeyStatus(j), 'database')
  assert.ok(j.branches[0].hops.flatMap((h) => h.proof).some((p) => p.label === 'Registered component'))
  assert.equal(
    journeyStatus(
      scan([file(page.path, page.text.replace('fn()', 'list.push(fn)')), ...others]).journeys[0],
    ),
    'partial',
  )
})
test('a callback prop can pass its body into a method default, while unmatched runtime alternatives stay partial', () => {
  const m = scan([
    file(
      'web/app.jsx',
      `function send(resource, payload, method=payload ? "POST" : "GET"){
    return fetch("/"+resource,{method, body:payload})
  }
  function Form({save}){
    return <form onSubmit={()=>save({title:"New"})}/>
  }
  function Screen(){
    function store(path,body){return send(path,body)}
    return <><Form save={body=>store("books",body)}/>
      <button onClick={()=>send("raw",JSON.parse(value))}>Send</button></>
  }`,
    ),
    file('api.py', '@app.post("/books")\ndef add():return db.execute("INSERT INTO books VALUES(1)")'),
    file('schema.sql', 'CREATE TABLE books(id int)'),
  ])
  assert.equal(journeyStatus(find(m, 'POST /books')), 'database')
  const raw = find(m, 'POST/GET /raw')
  assert.equal(journeyStatus(raw), 'partial')
  assert.deepEqual(
    raw.branches.map((b) => b.when?.method),
    ['POST', 'GET'],
  )
  assert.ok(raw.branches.every((b) => b.when?.missingHandler))
})

test('a dynamic fetch beside a literal one cannot inherit a neighboring URL or trigger', () => {
  const m = scan([
    file(
      'web/entry.jsx',
      `function Shelf(){return <>
      <button onClick={()=>fetch(external)}>Outside</button><button onClick={()=>fetch('/books')}>Books</button>
    </>}`,
    ),
    file('server.py', '@app.get("/books")\ndef get(): return {"ok": True}'),
  ])
  assert.equal(m.journeys.length, 1)
  const j = find(m, 'GET /books')
  assert.equal(j.branches[0].hops[0].title, 'Books')
  assert.equal(journeyStatus(j), 'response')
})

test('object spreads preserve a previous request method unless the later options override it', () => {
  const m = scan([
    file(
      'web/entry.jsx',
      `function Shelf(){
      const data = {body:'text'}
      const update = {method:'PUT'}
      return <>
        <button onClick={()=>fetch('/one', {method:'POST', ...data})}>Add</button>
        <button onClick={()=>fetch('/two', {method:'POST', ...update})}>Update</button>
        <button onClick={()=>fetch('/three', {method:'POST', ...unknown, ...data})}>Unknown</button>
        <button onClick={()=>fetch('/four', {[key]:'POST'})}>Dynamic</button>
        <button onClick={()=>fetch('/five', {...unknown, method:'DELETE'})}>Remove</button>
      </>
    }`,
    ),
  ])
  assert.deepEqual(
    m.journeys.map((j) => j.name).sort(),
    ['POST /one', 'PUT /two', '? /three', '? /four', 'DELETE /five'].sort(),
  )
})

test('test fixtures cannot supply a receiver, event or executed schema for a browser journey', () => {
  const m = scan([
    file(
      'web/shelf.jsx',
      `export function view(){return fetch('/shelf')}
function Page(){return <>
  <button onClick={()=>fetch('/items')}>List</button>
  <button onClick={()=>fetch('/profile')}>Profile</button>
</>}`,
    ),
    file(
      'tests/page.test.jsx',
      `import {view} from '../web/shelf'
function Preview(){return <button onClick={view}>List</button>}`,
    ),
    file(
      'server.py',
      `class Inventory:
    def all(self): return db.execute("SELECT * FROM books")
def show(repo): return repo.all()
@app.get("/shelf")
def shelf(): return db.execute("SELECT * FROM books")
@app.get("/items")
def items(): return show(get_runtime_store())
@app.get("/profile")
def profile(): return db.execute("SELECT * FROM people")
DDL="CREATE TABLE people(id int)"`,
    ),
    file(
      'tests/test_data.py',
      `from server import Inventory, show, DDL
db.executescript(DDL)
repo = Inventory()
show(repo)`,
    ),
    file('schema.sql', 'CREATE TABLE books(id int)'),
  ])
  for (const route of ['/items', '/shelf', '/profile']) {
    const j = find(m, 'GET ' + route)
    assert.equal(journeyStatus(j), 'partial', route)
    assert.ok(
      !j.branches
        .flatMap((b) => b.hops)
        .flatMap((h) => h.proof)
        .some((p) => p.file.startsWith('tests/')),
      route,
    )
  }
})

test('constructor parameters flow through instance fields to helpers independently of test fixtures', () => {
  const inputs = [
    file('web/home.jsx', `function Home(){return <button onClick={()=>fetch('/books')}>Read</button>}`),
    file(
      'api.py',
      `from routes import register
from data import Catalog
def make():
    app=FastAPI()
    db=Catalog()
    register(app, db)
    return app`,
    ),
    file(
      'data.py',
      `class Catalog:
    def list(self):return db.execute("SELECT * FROM books")`,
    ),
    file(
      'routes.py',
      `def render(repository):
    return repository.list()
class Screen:
    def __init__(self, source):
        self.library=source
    def show(self):
        return render(self.library)
def register(portal, catalog):
    screen=Screen(catalog)
    @portal.get("/books")
    def books():return screen.show()`,
    ),
    file('schema.sql', 'CREATE TABLE books(id int);'),
  ]
  const fixture = file(
    'tests/test_screen.py',
    `from data import Catalog
from routes import render
catalog=Catalog()
render(catalog)`,
  )
  for (const files of [inputs, [fixture, ...inputs], [...inputs, fixture]]) {
    const j = find(scan(files), 'GET /books')
    assert.equal(journeyStatus(j), 'database')
    const proof = j.branches[0].hops.flatMap((h) => h.proof)
    assert.ok(proof.some((p) => p.file === 'routes.py' && p.line === 5))
    assert.ok(proof.some((p) => p.file === 'routes.py' && p.line === 9))
    assert.ok(proof.some((p) => p.file === 'api.py' && p.line === 5))
    assert.ok(!proof.some((p) => p.file === fixture.path))
  }
})

test('review links highlight delegated results and possible methods without completing either journey', () => {
  const model = scan([
    file(
      'web/form.jsx',
      `function Menu(){return <>
      <button onClick={()=>fetch('/queue',{method:verb})}>Queue</button>
      <button onClick={()=>fetch('/report')}>Report</button>
    </>}`,
    ),
    file(
      'app.py',
      `@api.post('/queue')
def queue():return db.execute("INSERT INTO jobs VALUES(1)")
@api.get('/report')
def report():
    return build()
def build():
    return external_service()`,
    ),
    file('schema.sql', 'CREATE TABLE jobs(id int);'),
  ])
  const dynamic = find(model, '? /queue')
  assert.equal(dynamic.matched, false)
  assert.equal(journeyStatus(dynamic), 'partial')
  assert.equal(dynamic.branches[0].hops.at(-1)?.kind, 'request')
  assert.match(dynamic.branches[0].gaps.join(' '), /method is dynamic/)
  assert.match(dynamic.branches[0].review?.[0].label || '', /Possible POST/)
  assert.equal(dynamic.branches[0].review?.[0].line, 1)
  const other = find(model, 'GET /report')
  assert.equal(journeyStatus(other), 'partial')
  assert.match(other.branches[0].gaps.join(' '), /result from build/)
  assert.deepEqual(
    other.branches[0].review?.map((p) => p.line),
    [5, 7],
  )
})

test('one submission has a proven write path and an explicit unmatched alternative', () => {
  const m = scan([
    file(
      'web/form.jsx',
      `function save(url,body,method=body ? 'POST' : 'GET'){
      return fetch('/'+url,{method,body})
    }
    function Form(){return <button onClick={()=>{
      const input=JSON.parse(text)
      save('items',input)
    }}>Save</button>}`,
    ),
    file('api.py', '@app.post("/items")\ndef save(): return db.execute("INSERT INTO items VALUES(1)")'),
    file('db.sql', 'CREATE TABLE items (id int)'),
  ])
  const j = find(m, 'POST/GET /items')
  assert.deepEqual(journeyCounts(m.journeys), { database: 0, response: 0, conditional: 1, partial: 0 })
  assert.equal(journeyStatus(j), 'conditional')
  assert.equal(j.branches.length, 2)
  const [post, get] = j.branches
  assert.equal(post.status, 'database')
  assert.equal(post.when?.method, 'POST')
  assert.equal(post.when?.condition, 'body is truthy')
  const req = post.hops.find((h) => h.kind === 'request')!
  assert.ok(req.proof.some((p) => p.line === 1 && p.label === 'HTTP method condition'))
  assert.ok(req.proof.some((p) => p.line === 5))
  assert.equal(get.when?.condition, 'body is falsy')
  assert.equal(get.status, 'partial')
  assert.equal(get.hops.at(-1)?.kind, 'request')
  assert.match(get.gaps.join(' '), /No matching GET handler/)
  assert.equal(
    get.hops.some((h) => h.kind === 'sql' || h.kind === 'handler'),
    false,
  )
})

test('finite choices route independently and an unfinished matched method stays partial', () => {
  const requests = file(
    'web/form.jsx',
    `function Form({edit}){return <>
    <button onClick={()=>fetch('/both',{method:edit?'put':'GET'})}>Both</button>
    <button onClick={()=>fetch('/inspect',edit?{method:'POST'}:{})}>Check</button>
    <button onClick={()=>fetch('/unknown',{method:edit?'PUT':dynamic})}>Other</button>
    <button onClick={()=>fetch('/spread',{method:edit?'PUT':'GET',...opts})}>Spread</button>
    <button onClick={()=>fetch('/same',{method:edit?'GET':'GET'})}>One</button>
    <button onClick={()=>fetch('/fixed',{...opts,method:edit?'GET':'POST',method:'DELETE'})}>Fixed</button>
  </>}`,
  )
  const m = scan([
    requests,
    file(
      'api.py',
      `@app.put("/both")
def replace(): return db.execute("UPDATE sample SET n=3")
@app.get("/both")
def view(): return {"ready":True}
@app.post("/inspect")
def create(): return {"ok":True}
@app.get("/inspect")
def examine(): return unknown()
@app.put("/unknown")
def unsafe(): return {"ok":True}`,
    ),
    file('schema.sql', 'CREATE TABLE sample(n int)'),
  ])
  const both = find(m, 'PUT/GET /both')
  assert.equal(journeyStatus(both), 'conditional')
  assert.deepEqual(
    both.branches.map((b) => b.status),
    ['database', 'response'],
  )
  assert.equal(journeyStatus(find(m, 'POST/GET /inspect')), 'partial')
  for (const name of ['? /unknown', '? /spread', 'GET /same', 'DELETE /fixed']) {
    assert.equal(find(m, name).branches[0].when, undefined)
  }
})

test('method proofs respect the chosen branch, separate helpers, constants and correlated URLs', () => {
  const model = scan([
    file(
      'web/page.jsx',
      `function choose(x){return x ? 'POST' : 'GET'}
function ambiguous(x){
  if (disable) return 'PATCH'
  return x ? 'POST' : 'GET'
}
function Page({save}){
  const method=save ? 'PATCH' : 'PUT'
  return <>
    <button onClick={()=>fetch('/reports', save ?
      {method:'POST'} :
      {method:'GET'})}>Reports</button>
    <button onClick={()=>fetch('/new',{method:choose(save)})}>New</button>
    <button onClick={()=>fetch('/open',{method:ambiguous(save)})}>Open</button>
    <button onClick={()=>fetch('/users',{method})}>Store</button>
    <button onClick={()=>fetch(save?'/one':'/two',{method:save?'POST':'GET'})}>Unknown</button>
  </>
}`,
    ),
    file(
      'app.py',
      `@app.post("/reports")
def report(): return {"ready":True}
@app.post("/new")
def submit(): return {"ready":True}`,
    ),
  ])
  const rows = find(model, 'POST/GET /reports')
  for (const branch of rows.branches) {
    const refs = branch.hops.find((h) => h.kind === 'request')!.proof
    const post = branch.when!.method === 'POST'
    assert.ok(refs.some((p) => p.line === (post ? 10 : 11)))
    assert.ok(!refs.some((p) => p.line === (post ? 11 : 10)))
  }
  assert.equal(journeyStatus(find(model, 'POST/GET /new')), 'conditional')
  assert.equal(journeyStatus(find(model, '? /open')), 'partial')
  assert.equal(find(model, 'PATCH/PUT /users').branches.length, 2)
  for (const name of ['? /one', '? /two']) assert.equal(find(model, name).branches[0].when, undefined)
})
