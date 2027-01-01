import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { defaultTiming, moveTime, presets, timingKeys, validDuration } from '../src/map/timing'
import { currentTiming, defaults, loadTimings } from '../src/ui/timingPreferences'

function load(entries: Record<string, string>) {
  return loadTimings({
    getItem(key) {
      return entries[key] ?? null
    },
  })
}
const key = 'stack-to-source/journey-timing-v1'

test('fresh installs start with file holds and preserve earlier explicit speed, reading and camera choices', () => {
  assert.deepEqual(load({}), defaults)
  assert.deepEqual(currentTiming(load({})), defaultTiming)
  const legacy = {
    'stack-to-source/zoom-speed': 'presentation',
    'stack-to-source/camera-motion': 'curved',
    'stack-to-source/read-time': '4',
  }
  assert.deepEqual(load(legacy), { pace: 'presentation', motion: 'curved', read: 4000 })
  const restored = { ...defaults, motion: 'curved' }
  assert.deepEqual(load({ ...legacy, [key]: JSON.stringify(restored) }), restored)
})

test('damaged or unavailable settings cannot cause invalid timing or load arbitrary presets', () => {
  for (const raw of [
    '{',
    'null',
    '[]',
    '{"pace":"toString"}',
    '{"pace":"custom"}',
    '{"motion":42,"read":-1}',
    '{"pace":"__proto__"}',
  ]) {
    assert.deepEqual(load({ [key]: raw }), defaults)
  }
  for (const hold of [0.5, -100, 3000, '400', null]) {
    const custom = { ...defaultTiming, hold }
    assert.deepEqual(load({ [key]: JSON.stringify({ pace: 'custom', custom }) }), defaults)
  }
  assert.deepEqual(
    loadTimings({
      getItem() {
        throw Error('Storage unavailable')
      },
    }),
    defaults,
  )
})

test('every preset is editable and a custom zero-duration move retains the independent reading time', () => {
  const totals = [3500, 0, 500, 1500, 3000, 5000]
  assert.deepEqual(Object.values(presets).map(moveTime), totals)
  for (const preset of Object.values(presets)) {
    const t = { ...preset, read: defaultTiming.read }
    for (const k of timingKeys) assert.ok(validDuration(k, t[k]))
  }
  const custom = { ...presets.instant, read: 750 }
  const saved = { pace: 'custom', read: 750, custom }
  assert.deepEqual(currentTiming(load({ [key]: JSON.stringify(saved) })), custom)
})
