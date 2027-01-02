import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildModel } from '../src/analysis/build'
import { journeyStatus, type Input } from '../src/model'

const file = (path: string, text: string): Input => ({ path, text })
function trace(source: string, extra: Input[] = []) {
  const m = buildModel({
    title: 'Calculations',
    inputs: [
      file(
        'web/Main.jsx',
        `function Screen(){
        return <button onClick={()=>fetch('/summary')}>Summary</button>
      }`,
      ),
      file('api/main.py', source),
      ...extra,
    ],
  })
  assert.deepEqual(m.warnings, [])
  assert.equal(m.journeys.length, 1)
  const j = m.journeys[0]
  assert.ok(j.matched)
  const b = j.branches[0]
  const last = b.hops.at(-1)!
  for (const h of b.hops) {
    assert.ok(m.items.has(h.node))
    for (const p of h.proof)
      assert.ok(m.files.get(p.file)?.split('\n')[p.line - 1]?.trim(), JSON.stringify(p))
  }
  return { b, j, last, status: journeyStatus(j) }
}
const delegated = `@app.get('/summary')
def summary(size: int=5):
    from .calc import compute
    return compute(size)`
const calc = (body: string) => trace(delegated, [file('api/calc.py', body)])

test('computed response follows function imports, validation, cached calculations, generators and dictionary merges', () => {
  const { b, last, status } = calc(`from functools import lru_cache
import numpy as array_api
from scipy.stats import norm
@lru_cache(maxsize=4)
def compute(n):
    if n < 1:
        raise ValueError("with invalid input")
    return stats(n) | {"count": n}

def stats(n):
    values = array_api.asarray(list(samples(n)))
    return {"average": float(values.mean()), "score": float(norm.cdf(values.sum()))}

def samples(n):
    for i in range(n):
        yield i * 2`)
  assert.equal(status, 'response')
  assert.equal(b.name, 'Computed response')
  assert.equal(last.kind, 'response')
  assert.deepEqual(
    b.hops.filter((h) => h.kind === 'call').map((h) => h.title),
    ['compute', 'stats'],
  )
  assert.equal(last.proof[0].line, 12)
  assert.match(last.detail, /numerical/)
  for (const line of [3, 6, 7, 11, 12, 16])
    assert.ok(
      last.proof.some((p) => p.line === line),
      String(line),
    )
  assert.ok(b.hops.every((h) => h.kind !== 'sql' && h.kind !== 'table'))
})

test('a calculated return can be more than five local calls deep, without inventing edges between siblings', () => {
  const steps = Array.from(
    { length: 9 },
    (_, i) => 'def step' + i + '(x): return step' + (i + 1) + '(x+1)',
  ).join('\n')
  const { status, b, last } = calc(`from collections import defaultdict
def compute(n):
    return step0(n)
${steps}
def step9(n):
    rows = defaultdict(list)
    def add(i):
        rows[i%2].append(i)
    for i in range(n):
        add(i)
    return {"data": sorted(rows.values(),key=lambda group: len(group))}`)
  assert.equal(status, 'response')
  assert.deepEqual(
    b.hops
      .filter((h) => h.kind === 'call')
      .slice(-2)
      .map((h) => h.title),
    ['step8', 'step9'],
  )
  assert.ok(last.proof.some((p) => p.label === 'step9 calls add'))
})
test('record methods and data selection keep their own evidence', () => {
  const { status, last } = calc(`from dataclasses import dataclass
from bisect import bisect_left as lower_bound, bisect_right as upper_bound

@dataclass
class Scores:
    values: list
    def ordered(self):
        return sorted(self.values)

def compute(n):
    data=Scores([3,1,2])
    index=upper_bound if n>3 else lower_bound
    return {"i":index(data.ordered(),n)}`)
  assert.equal(status, 'response')
  assert.ok(last.proof.some((p) => p.label === 'Return from ordered'))
  assert.ok(last.proof.some((p) => p.label === 'Calculation alternatives'))
})
test('both success and validation fallback need evidence', () => {
  const safe = `@api.get('/summary')
def summary(text: str):
    try:
        return {"score":float(text)*10}
    except ValueError:
        return {"score":0}`
  assert.equal(trace(safe).status, 'response')
  assert.equal(trace(safe.replace('{"score":0}', 'client.fetch()')).status, 'partial')
})
test('unknown effects and unsupported inputs never become computation evidence', () => {
  for (const danger of [
    'return external(n)',
    'return client.get(n)',
    'return store.read(n)',
    'return open("sample").read()',
    'global state\n    state = n\n    return {"n":n}',
    'from stranger import invoke\n    return invoke(n)',
    'return sorted([n],key=lambda item: publish(item))',
    'return [store.load(i) for i in range(n)]',
    'return compute(n - 1)',
    'return eval("n")',
    'return (lambda x:x)(n)',
    'return other.model_dump()',
    'return arbitrary_result',
    'return np.save("data", n)',
    'with lock():\n        return {"n":n}',
    'if n>0: return {"n":n}',
    'state.value=n\n    return {"n":n}',
    'return getattr(n,"name")',
  ])
    assert.equal(calc('import numpy as np\ndef compute(n):\n    ' + danger).status, 'partial', danger)
  for (const code of [
    'import strange as np\ndef compute(n): return np.mean([n])',
    'from strange import sum\ndef compute(n): return sum([n])',
    'import numpy as np\nnp = service\ndef compute(n): return np.mean([n])',
    'def compute(n):\n    source=get_data()\n    return source.get(n)',
    'def compute(n):\n    return {"n":n,"s":hidden(n)}\ndef hidden(n):return remote(n)',
    'def compute(n): return sum(sequence())\ndef sequence():\n    yield client.get(1)',
    '@measure\ndef compute(n): return {"n":n}',
    'DATA=client.get(1)\ndef compute(n):return {"data":DATA}',
    'def compute(n):\n    def later(x=log(n)): return x\n    return {"n":n}',
    'def compute(n):\n    items=[row for client in [] for row in []]\n    return client.get(n)',
    'def compute(n):\n    alias = remote if n else len\n    return alias([n])',
  ])
    assert.equal(calc(code).status, 'partial', code)
})
test('generators, dependency injection and arbitrary HTTP clients are not verified as JSON responses', () => {
  for (const route of [
    'def view():\n    yield {"x":1}',
    'def view(client): return client.get("row")',
    'def view(client: Client): return client.get("row")',
    'def view(db=Depends(session)): return {"ok":1}',
    'def view(n:int):\n    if n>2: return {"n":n}',
    'def view():\n    from .data import unknown\n    return unknown()',
    '@log_access\ndef view(): return {"n":1}',
  ])
    assert.equal(trace("@api.get('/summary')\n" + route).status, 'partial', route)
})

test('independent function-local imports cannot redirect one handler into the other handler’s store', () => {
  const m = buildModel({
    title: 'Reports',
    inputs: [
      file(
        'web/View.jsx',
        `function View(){return <>
      <button onClick={()=>fetch('/preview')}>Preview</button>
      <button onClick={()=>fetch('/recent')}>Recent</button>
    </>}`,
      ),
      file(
        'api/main.py',
        `@app.get('/preview')
def preview():
    from .transforms import score as render
    return render(4)

@app.get('/recent')
def recent():
    from .storage import load as render
    return render(4)`,
      ),
      file('api/transforms.py', 'def score(n): return {"score":sum(range(n))}'),
      file('api/storage.py', 'def load(n): return db.execute("SELECT * FROM reports")'),
      file('schema.sql', 'CREATE TABLE reports(id int)'),
    ],
  })
  const preview = m.journeys.find((j) => j.url === '/preview')!
  const recent = m.journeys.find((j) => j.url === '/recent')!
  assert.equal(journeyStatus(preview), 'response')
  assert.equal(journeyStatus(recent), 'database')
  assert.ok(preview.branches[0].hops.some((h) => h.title === 'score'))
  assert.ok(!preview.branches[0].hops.flatMap((h) => h.proof).some((p) => p.file === 'api/storage.py'))
  assert.ok(!recent.branches[0].hops.flatMap((h) => h.proof).some((p) => p.file === 'api/transforms.py'))
})
test('only consumed generators and value-producing calls can be the response', () => {
  for (const code of [
    'def compute(n):\n    def local(): pass\n    return local()',
    'def compute(n): return rows(n)\ndef rows(n): yield n',
    'def compute(n):\n    def update():\n        return\n    return update()',
    'def compute(n):\n    result: int\n    return result',
    'def compute(n):\n    return [i for i in unsafe()]',
    'from numpy import mean\ndef mean(n):return network(n)\ndef compute(n): return mean([n])',
  ])
    assert.equal(calc(code).status, 'partial', code)
})
test('module data is distinguished from reads in a handler, including hidden operations', () => {
  const source = `from pathlib import Path
import json
SOURCE = Path(__file__).resolve().parent / "data.json"
VALUES = json.loads(SOURCE.read_text())
def compute(n):
    return {"first":VALUES[0],"size":n}`
  const safe = calc(source)
  assert.equal(safe.status, 'response')
  assert.ok(safe.last.proof.some((p) => p.label === 'JSON loaded at module initialization'))
  assert.equal(calc(source.replace('VALUES[0]', 'SOURCE.read_text()')).status, 'partial')
  assert.equal(calc(source.replace('SOURCE.read_text()', 'download()')).status, 'partial')
})

test('same-name imports keep their branch and stop at an ambiguous join', () => {
  const extra = [
    file('api/add.py', 'def score(x):return {"score":x+1}'),
    file('api/sub.py', 'def score(x):return {"score":x-1}'),
  ]
  const { b, status } = trace(
    `@app.get('/summary')
def stats(x: int):
    if x<0:
        from .add import score
        return score(x)
    else:
        from .sub import score
        return score(x)`,
    extra,
  )
  assert.equal(status, 'response')
  const files = new Set(b.hops.flatMap((h) => h.proof.map((p) => p.file)))
  assert.ok(files.has('api/add.py') && files.has('api/sub.py'))
  const ambiguous = `@app.get('/summary')
def stats(x: int):
    if x<0:
        from .add import score
    else:
        from .sub import score
    return score(x)`
  assert.equal(trace(ambiguous, extra).status, 'partial')
  assert.equal(trace(ambiguous.replace('.sub', '.add'), extra).status, 'response')
})

test('a custom callback or a record method cannot masquerade as a trusted data operation', () => {
  const unsafe = calc(`from dataclasses import dataclass
@dataclass
class Count:
    value: int
    def get(self, field):
        return service.read(field)
def compute(n):
    record=Count(n)
    return record.get("value")`)
  assert.equal(unsafe.status, 'partial')
  for (const source of [
    'from network import len\n@app.get("/summary")\ndef view(): return len([1])',
    '@app.get("/summary")\ndef view(sorted): return sorted([1,2])',
    'from extra import worker as list\n@app.get("/summary")\ndef view(): return list([1,2])',
  ])
    assert.equal(trace(source).status, 'partial')
})

test('an injected function must have an unambiguous, inspected source and an unmodified default', () => {
  const mounted = (callback: string, setup = 'app=build()', forward = '') =>
    trace(
      `from .routes import register
from .providers import reading

def build(sample=reading,*,nested=False):
    app=FastAPI()
    ${forward}
    register(app,sample)
    return app
${setup}`,
      [
        file(
          'api/routes.py',
          `def register(api, provider):
    @api.get('/summary')
    def show(): return {"value":provider()}`,
        ),
        file('api/providers.py', callback),
      ],
    )
  const clock =
    'from datetime import datetime, timezone\ndef reading():return datetime.now(timezone.utc).timestamp()'
  const { last, status } = mounted(clock)
  assert.equal(status, 'response')
  assert.match(last.detail, /override/)
  assert.ok(last.proof.some((p) => p.label === 'Factory callback default'))
  assert.ok(last.proof.some((p) => p.file === 'api/providers.py' && p.line === 2))
  assert.equal(mounted('def reading():return opaque()').status, 'partial')
  const nested = mounted(clock, undefined, 'if not nested: build(sample,nested=True)')
  assert.equal(nested.status, 'response')
  assert.ok(nested.last.proof.some((p) => p.label === 'Original callback forwarded'))
  assert.equal(mounted(clock, undefined, 'if not nested: build(other,nested=True)').status, 'partial')
  assert.equal(mounted(clock, 'app=build(sample)').status, 'partial')
  assert.equal(mounted(clock, 'app=build(other)').status, 'partial')
  assert.equal(mounted(clock, 'app=build(sample=other)').status, 'partial')
  assert.equal(trace('@app.get("/summary")\ndef view():return time()').status, 'partial')
  assert.equal(
    trace('from time import sleep as time\n@app.get("/summary")\ndef view():return time()').status,
    'partial',
  )
})
