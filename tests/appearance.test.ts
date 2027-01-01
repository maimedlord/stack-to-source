import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { buildModel } from '../src/analysis/build'
import { createScene } from '../src/map/layout'
import { fileID, serviceID } from '../src/model'
import {
  type Appearance,
  colorKeys,
  colorWarnings,
  contrast,
  exportTheme,
  foreground,
  importTheme,
  isColor,
  loadAppearance,
  maxThemeBytes,
  original,
  paletteOf,
  setColors,
  storageKey,
  themeIds,
  themes,
} from '../src/ui/appearance'

const read = (text: string | null) =>
  loadAppearance({
    getItem(key) {
      assert.equal(key, storageKey)
      return text
    },
  })

test('Original is the default and all five presets are complete, legible and portable', () => {
  assert.equal(read(null).preset, 'original')
  assert.deepEqual(themeIds, ['original', 'midnight', 'daylight', 'dusk', 'contrast'])
  assert.equal(paletteOf(original).web, '#61ccf6')
  assert.equal(paletteOf(original).connection, '#77f4d0')
  for (const preset of themeIds) {
    const colors = themes[preset].colors
    assert.deepEqual(Object.keys(colors).sort(), [...colorKeys].sort())
    assert.deepEqual(colorWarnings(preset, colors), { low: [], alike: [] })
    for (const value of Object.values(colors)) {
      assert.ok(isColor(value))
      assert.ok(contrast(value, foreground(value)) >= 4.5)
    }
    const text = exportTheme({ preset, edits: {} })
    assert.ok(Buffer.byteLength(text) < maxThemeBytes)
    assert.deepEqual(importTheme(text), { preset, colors })
  }
})

test('edits are local to each preset and reselecting the preset recovers them', () => {
  const first = setColors(original, 'original', { ...themes.original.colors, selection: '#edfbca' })
  const next = setColors(first, 'daylight', { ...themes.daylight.colors, api: '#702040' })
  assert.equal(paletteOf(original).selection, '#68e1be')
  assert.equal(paletteOf(next).api, '#702040')
  const saved = read(JSON.stringify(next))
  assert.deepEqual(saved, next)
  assert.equal(paletteOf({ ...saved, preset: 'original' }).selection, '#edfbca')
  const restored = setColors(saved, 'daylight', themes.daylight.colors)
  assert.deepEqual(restored.edits, first.edits)
  assert.deepEqual(setColors(restored, 'original', themes.original.colors), original)
})

test('stale, malformed and unavailable storage fall back safely without discarding other valid edits', () => {
  for (const serialized of [
    '',
    'null',
    'false',
    '[]',
    '{',
    '{"preset":"unknown","edits":{}}',
    '{"preset":"toString","edits":{}}',
    '{"preset":"dusk","edits":null}',
  ])
    assert.deepEqual(read(serialized), original)
  assert.deepEqual(
    loadAppearance({
      getItem: () => {
        throw Error('denied')
      },
    }),
    original,
  )
  const dusk = { ...themes.dusk.colors, redis: '#fde012' }
  assert.deepEqual(
    read(
      JSON.stringify({
        preset: 'original',
        edits: { dusk, original: { ...themes.original.colors, gateway: 'blue' }, fake: dusk },
      }),
    ),
    { preset: 'original', edits: { dusk } },
  )
})

test('exports include only the selected preset and its editable colors, including custom values', () => {
  const prefs: Appearance = {
    preset: 'dusk',
    edits: {
      dusk: { ...themes.dusk.colors, queue: '#afc484', source: '#46ebd8' },
      original: { ...themes.original.colors, connection: '#123456' },
    },
  }
  const json = exportTheme(prefs)
  assert.deepEqual(JSON.parse(json), {
    format: 'stack-to-source-theme',
    version: 1,
    preset: 'dusk',
    colors: prefs.edits.dusk,
  })
  assert.deepEqual(importTheme('\uFEFF' + json.replace('#afc484', '#AFC484')), {
    preset: 'dusk',
    colors: prefs.edits.dusk,
  })
})

test('import rejects unknown versions, unexpected data, missing keys and non-color input', () => {
  const data = JSON.parse(exportTheme(original))
  const { web, ...missing } = data.colors
  assert.equal(web, '#61ccf6')
  assert.throws(() => importTheme('{'), /valid JSON/)
  assert.throws(() => importTheme('é'.repeat(maxThemeBytes / 2 + 1)), /16 KiB/)
  for (const invalid of [
    null,
    [],
    1,
    {},
    { ...data, format: 'other' },
    { ...data, version: 2 },
    { ...data, version: '1' },
    { ...data, preset: 'constructor' },
    { ...data, preset: '__proto__' },
    { ...data, colors: missing },
    { ...data, colors: [] },
    { ...data, colors: null },
    { ...data, name: 'extra' },
    { ...data, colors: { ...data.colors, ['__proto__']: '#fff000' } },
    ...[
      null,
      false,
      ['#000000'],
      1,
      '123456',
      '#123',
      '#ab124g',
      '#ffffff00',
      'var(--text)',
      '#000000;opacity:0',
      'url(https://example.invalid)',
    ].map((web) => ({ ...data, colors: { ...data.colors, web } })),
  ])
    assert.throws(() => importTheme(JSON.stringify(invalid)))
})

test('warnings identify low contrast and similar colors separately for services and journey cues', () => {
  assert.equal(contrast('#000000', '#ffffff'), 21)
  const base = themes.midnight.colors
  const colors = {
    ...base,
    web: '#0c121d',
    postgres: '#c1a2ff',
    selection: base.source,
    queue: base.source,
  }
  const { low, alike } = colorWarnings('midnight', colors)
  assert.deepEqual(low, ['web'])
  assert.ok(alike.some(([a, b]) => a === 'api' && b === 'postgres'))
  assert.ok(alike.some(([a, b]) => a === 'selection' && b === 'source'))
  assert.ok(!alike.some(([a, b]) => a === 'queue' && b === 'source'))
  assert.deepEqual(colorWarnings('daylight', { ...themes.daylight.colors, source: '#ffffff' }).low, [
    'source',
  ])
})

test('queue services, configuration and their children carry the message queue role on the map', () => {
  const model = buildModel({
    title: 'Orders',
    inputs: [
      {
        path: 'compose.yml',
        text: 'services:\n  api:\n    depends_on: [broker]\n  broker:\n    image: rabbitmq:3-management\n  feed:\n    image: apache/kafka:latest\n',
      },
      { path: 'infra/rabbitmq.conf', text: 'listeners.tcp.default = 5672' },
      { path: 'worker/jobs.py', text: 'def run(): pass' },
    ],
  })
  const scene = createScene(model)
  for (const name of ['broker', 'feed', 'rabbitmq']) {
    const id = serviceID(name)
    assert.equal(model.items.get(id)?.role, 'queue')
    assert.ok(scene.tiles.get(id)!.box.w > 0)
    for (const key of model.items.get(id)!.children) assert.equal(model.items.get(key)?.role, 'queue')
  }
  assert.equal(model.items.get(fileID('infra/rabbitmq.conf'))?.role, 'queue')
  assert.equal(model.items.get(serviceID('worker'))?.role, 'worker')
})
