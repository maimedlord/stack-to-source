import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  defaultTiming,
  zoomTime,
  previewMove,
  presets,
  timingKeys,
  validDuration,
} from '../src/map/timing'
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

test('only an explicit choice enables guided motion when the browser requests less motion', () => {
  const favorite = { pace: 'presentation', motion: 'straight', read: 6000 }
  for (const allowGuidedMotion of [undefined, null, false, 1, 'true', [], {}]) {
    assert.deepEqual(load({ [key]: JSON.stringify({ ...favorite, allowGuidedMotion }) }), favorite)
  }
  const enabled = { ...favorite, allowGuidedMotion: true }
  assert.deepEqual(load({ [key]: JSON.stringify(enabled) }), enabled)
})

test('every preset is editable and a custom zero-duration move retains the independent reading time', () => {
  const totals = [3500, 0, 500, 1500, 3000, 5000]
  assert.deepEqual(
    Object.values(presets).map((preset) => previewMove({ ...preset, read: 2000 }, 1).duration - 2000),
    totals,
  )
  for (const preset of Object.values(presets)) {
    const t = { ...preset, read: defaultTiming.read }
    for (const k of timingKeys) assert.ok(validDuration(k, t[k]))
  }
  const custom = { ...presets.instant, read: 750 }
  const saved = { pace: 'custom', read: 750, custom }
  assert.deepEqual(currentTiming(load({ [key]: JSON.stringify(saved) })), custom)
})

test('each level is a doubling or halving, including fractional levels and asymmetric zoom rates', () => {
  assert.equal(zoomTime(defaultTiming, 1, 1), 0)
  for (const levels of [0.5, 1, 2, 3, 5, 8, 20]) {
    const far = 0.125
    const near = far * 2 ** levels
    assert.ok(Math.abs(zoomTime(defaultTiming, near, far) - 800 * levels) < 1e-8)
    assert.ok(Math.abs(zoomTime(defaultTiming, far, near) - 800 * levels) < 1e-8)
  }
  const custom = { ...defaultTiming, zoomIn: 500, zoomOut: 1200 }
  assert.equal(zoomTime(custom, 64, 2), 6000)
  assert.equal(zoomTime(custom, 2, 64), 2500)
  assert.equal(zoomTime({ ...custom, zoomOut: 0 }, 64, 2), 0)
  assert.equal(zoomTime({ ...custom, zoomOut: 0 }, 2, 64), 2500)
  assert.equal(zoomTime({ ...custom, zoomIn: 0 }, 2, 64), 0)
  assert.equal(zoomTime({ ...custom, zoomIn: 0 }, 64, 2), 6000)
})

test('only the two zoom times grow with preview depth', () => {
  const five = previewMove(defaultTiming, 5)
  assert.deepEqual(
    five.phases.map((p) => p.ms),
    [4000, 400, 250, 600, 250, 400, 4000, 2000],
  )
  assert.equal(five.duration, 11900)
  assert.deepEqual(
    previewMove({ ...defaultTiming, zoomIn: 450, zoomOut: 1100 }, 3).phases.map((p) => p.ms),
    [3300, 400, 250, 600, 250, 400, 1350, 2000],
  )
})
