import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import { journeyStatus, type Journey } from '../src/model'

const scan = (files: Record<string, string>) =>
  buildModel({
    title: 'Application',
    inputs: Object.entries(files).map(([path, text]) => ({ path, text })),
  })
const proof = (j: Journey, label: string) =>
  j.branches.flatMap((b) => b.hops.flatMap((h) => h.proof)).find((r) => r.label === label)
const pages = {
  'app/templates/base.html': [
    "<p>fetch('/documentation')</p>",
    "<!-- <script>fetch('/comment')</script> -->",
    "<script type='application/json'>fetch('/data')</script>",
    "<script src='/other.js'>fetch('/remote')</script>",
    '<script>',
    ' function save(){',
    "  return fetch('/service/entry',{method:'POST'})",
    ' }',
    ' function setup(){',
    "  setInterval(()=>fetch('{{ url_for('entries.notes') }}?since=' + since),500)",
    ' }',
    " document.addEventListener('DOMContentLoaded', setup)",
    " button.addEventListener('show.popup',e=>fetch('/service/user/'+e.target.innerText.trim()+'/card'))",
    '</script>',
  ].join('\n'),
  'app/templates/index.html': "{% extends 'base.html' %}\n{% include '_link.html' %}",
  'app/templates/_link.html': '<a href="javascript:save()">Save</a>',
  'app/__init__.py':
    "from flask import Flask\nfrom flask_sqlalchemy import SQLAlchemy\nfrom flask_login import LoginManager\ndb = SQLAlchemy()\nlogin = LoginManager()\ndef create():\n    app=Flask(__name__)\n    from app.routes import bp as entries\n    app.register_blueprint(entries,url_prefix='/service')\n    return app",
  'app/models.py':
    "import sqlalchemy.orm as so\nfrom app import db,login\nclass User(db.Model):\n    id=db.Column(primary_key=True)\n    notes: so.WriteOnlyMapped['EntryNote'] = so.relationship(back_populates='user')\nclass EntryNote(db.Model):\n    id: so.Mapped[int] = so.mapped_column(primary_key=True)\n@login.user_loader\ndef load(id):\n    return db.session.get(User,id)",
  'app/routes.py':
    "from flask import Blueprint\nfrom app import db\nfrom app.models import User\nfrom flask_login import current_user\nimport sqlalchemy as sa\nbp=Blueprint('entries',__name__)\n@bp.route('/entry',methods=['POST'])\ndef save():\n    return remote_service()\n@bp.route('/notes')\ndef notes():\n    query=current_user.notes.select().where(visible)\n    return db.session.scalars(query)\n@bp.route('/user/<name>/card')\ndef card(name):\n    return db.first_or_404(sa.select(User).where(User.name==name))",
}
test('inline scripts and linked Jinja templates retain exact event, request and blueprint source locations', () => {
  const m = scan(pages)
  assert.equal(m.journeys.length, 3)
  const save = m.journeys.find((j) => j.method === 'POST')!
  assert.equal(save.site.line, 7)
  assert.equal(save.matched, true)
  assert.equal(journeyStatus(save), 'partial')
  assert.equal(proof(save, 'Event binding')?.file, 'app/templates/_link.html')
  assert.equal(proof(save, 'Template include')?.line, 2)
  assert.equal(proof(save, 'Template extends')?.line, 1)
  assert.equal(proof(save, 'Router mount')?.line, 9)
  assert.equal(proof(save, 'Route registration')?.line, 7)
  const notes = m.journeys.find((j) => j.site.line === 10)!
  assert.equal(notes.name, 'GET /service/notes')
  assert.equal(journeyStatus(notes), 'database')
  assert.equal(notes.branches[0].hops.at(-1)?.title, 'entry_note')
  assert.equal(proof(notes, 'Collection relationship')?.line, 5)
  assert.equal(proof(notes, 'Current user model')?.line, 10)
  const card = m.journeys.find((j) => j.site.line === 13)!
  assert.equal(journeyStatus(card), 'database')
  assert.equal(card.branches[0].hops.at(-1)?.title, 'user')
  assert.equal(proof(card, 'Primary key for default table name')?.line, 4)
})
test('unrelated templates, unknown Blueprint prefixes, untyped relationships and unkeyed models supply no proof', () => {
  const disconnected = scan({ ...pages, 'app/templates/index.html': '<p>No links</p>' })
  assert.equal(
    proof(
      disconnected.journeys.find((j) => j.method === 'POST')!,
      'Event binding',
    ),
    undefined,
  )
  for (const [file, before, after, line] of [
    ['app/__init__.py', "url_prefix='/service'", 'url_prefix=get_prefix()', 13],
    ['app/models.py', 'db.Column(primary_key=True)', 'db.Column()', 13],
    ['app/models.py', '@login.user_loader', '', 10],
    ['app/models.py', 'so.WriteOnlyMapped', 'so.Unknown', 10],
    ['app/__init__.py', 'db = SQLAlchemy()', 'db = SQLAlchemy(disable_autonaming=True)', 13],
    ['app/routes.py', 'db.first_or_404', 'other.first_or_404', 13],
    ['app/templates/base.html', 'entries.notes', 'missing.notes', 10],
  ] as const) {
    const m = scan({ ...pages, [file]: pages[file].replace(before, after) })
    assert.ok(!m.journeys.some((j) => j.site.line === line && journeyStatus(j) === 'database'), before)
  }
})
test('native inline controls are executable script locations but templates and inert data are not', () => {
  const m = scan({
    'page.html':
      "<template><script>fetch('/inert')</script></template>\n<script type='text/plain'>fetch('/literal')</script>\n<button onclick=\"fetch('/items')\">Load</button>",
    'app.py': "@app.get('/items')\ndef get():\n    return db.execute('SELECT * FROM items')",
    'schema.sql': 'CREATE TABLE items(id int);',
  })
  assert.equal(m.journeys.length, 1)
  assert.equal(m.journeys[0].origin, 'browser')
  assert.equal(m.journeys[0].site.line, 3)
  assert.equal(journeyStatus(m.journeys[0]), 'database')
})
const api = {
  'frontend/src/client.js':
    "export const api = {\n async read(){\n  return fetch('/notes')\n },\n async save(){\n  return fetch('/notes',{method:'POST'})\n }\n}",
  'frontend/src/App.jsx':
    "import {api as local} from './client'\nimport {useEffect} from 'react'\nimport Button from './Button'\nfunction App(){\n const load=()=>local.read()\n useEffect(()=>{\n load() },[])\n const save=()=>local.save()\n return <Button onSave={save}/>\n}",
  'frontend/src/Button.jsx':
    'export default function Button({onSave}){\n return <button onClick={onSave}>Save</button>\n}',
  'server.py':
    "@app.route('/notes', methods=['GET','POST'])\ndef notes():\n    return db.execute('SELECT * FROM notes')",
  'schema.sql': 'CREATE TABLE notes(id int);',
}
test('imported object methods follow a React effect and a callback passed directly to a DOM control', () => {
  const m = scan(api)
  assert.equal(m.journeys.length, 2)
  assert.ok(m.journeys.every((j) => journeyStatus(j) === 'database'))
  assert.equal(proof(m.journeys[0], 'React effect')?.line, 6)
  assert.equal(proof(m.journeys[1], 'Event binding')?.file, 'frontend/src/Button.jsx')
  assert.equal(proof(m.journeys[1], 'Function passed as a prop')?.line, 9)
  const other = scan({
    ...api,
    'frontend/src/App.jsx': api['frontend/src/App.jsx'].replace('function App()', 'function App(local)'),
  })
  assert.ok(other.journeys.every((j) => journeyStatus(j) === 'partial'))
})
test('unrelated test-local catchall handlers stay in their own test', () => {
  const model = scan({
    'tests/test_api.py':
      "def test_a(app,client):\n    @app.get('/notes')\n    def read():\n        return 'ok'\n    client.get('/notes')\ndef test_other(app):\n    @app.get('/<slug>')\n    def wrong(slug):\n        db.execute('DELETE FROM notes')",
    'schema.sql': 'CREATE TABLE notes(id int);',
  })
  assert.equal(model.journeys[0].matched, true)
  assert.equal(proof(model.journeys[0], 'Route registration')?.line, 2)
  assert.ok(!proof(model.journeys[0], 'SQL statement'))
})

test('opening a Python package itself keeps absolute imports under that package name', () => {
  const inputs = Object.entries(pages).map(([path, text]) => ({
    path: path.replace(/^app\//, ''),
    text,
  }))
  const m = buildModel({ title: 'app', inputs })
  assert.equal(m.journeys.filter((j) => journeyStatus(j) === 'database').length, 2)
  assert.ok(
    m.journeys.some((j) =>
      j.branches.some((b) => b.hops.some((h) => h.kind === 'table' && h.proof[0].file === 'models.py')),
    ),
  )
  const wrong = buildModel({ title: 'other', inputs })
  const namespace = buildModel({ title: 'app', inputs: inputs.filter((f) => f.path !== '__init__.py') })
  for (const other of [wrong, namespace])
    assert.ok(!other.journeys.some((j) => journeyStatus(j) === 'database'))
})
