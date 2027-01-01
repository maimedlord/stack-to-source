import type { Role } from '../model'

export const serviceNames: Record<Role, string> = {
  web: 'Web client',
  api: 'API server',
  postgres: 'Database',
  redis: 'Cache',
  gateway: 'Gateway / proxy',
  queue: 'Message queue',
  worker: 'Worker',
  config: 'Configuration',
  normal: 'General service',
}
export const journeyNames = {
  connection: 'Active connection',
  selection: 'Selected file',
  source: 'Source highlight',
}
export type ColorKey = Role | keyof typeof journeyNames
export type Colors = Record<ColorKey, string>
export const colorNames = { ...serviceNames, ...journeyNames }
export const colorKeys = Object.keys(colorNames) as ColorKey[]
export const roles = Object.keys(serviceNames) as Role[]
type Palette = { name: string; canvas: string; panel: string; accent: string; colors: Colors }

// The original values are the existing map, service, wire and focus colors.
// Theme files select a built-in surface and carry just the editable colors.
export const themes = {
  original: {
    name: 'Original',
    canvas: '#0d1015',
    panel: '#171c24',
    accent: '#68e1be',
    colors: {
      web: '#61ccf6',
      api: '#b497fc',
      postgres: '#73a9ff',
      redis: '#ff836d',
      gateway: '#56de9b',
      queue: '#faa4d5',
      worker: '#e9b773',
      config: '#efbc76',
      normal: '#83a3cc',
      connection: '#77f4d0',
      selection: '#68e1be',
      source: '#68e1be',
    },
  },
  midnight: {
    name: 'Midnight',
    canvas: '#0c121d',
    panel: '#171f2d',
    accent: '#89bdff',
    colors: {
      web: '#76b9ff',
      api: '#c0a2ff',
      postgres: '#5cdbb1',
      redis: '#ff8e88',
      gateway: '#60d9ee',
      queue: '#fca0d5',
      worker: '#ffb079',
      config: '#d6d98b',
      normal: '#a3b3cf',
      connection: '#ffd16e',
      selection: '#90c6ff',
      source: '#65e0c3',
    },
  },
  daylight: {
    name: 'Daylight',
    canvas: '#f1f5f9',
    panel: '#ffffff',
    accent: '#125aa8',
    colors: {
      web: '#175db2',
      api: '#7443ad',
      postgres: '#006b58',
      redis: '#af2d49',
      gateway: '#086882',
      queue: '#992476',
      worker: '#914600',
      config: '#62621a',
      normal: '#465b70',
      connection: '#b73e1d',
      selection: '#145fbd',
      source: '#006c52',
    },
  },
  dusk: {
    name: 'Dusk',
    canvas: '#211829',
    panel: '#302339',
    accent: '#f8abd2',
    colors: {
      web: '#82d5ef',
      api: '#ffa4c6',
      postgres: '#ffbd7a',
      redis: '#ff8c89',
      gateway: '#c5a4ff',
      queue: '#e6a2f5',
      worker: '#f0db8c',
      config: '#b9d8ac',
      normal: '#cfbcd9',
      connection: '#a1f4c5',
      selection: '#ffacd3',
      source: '#f6ca94',
    },
  },
  contrast: {
    name: 'High contrast',
    canvas: '#050505',
    panel: '#121212',
    accent: '#ffe633',
    colors: {
      web: '#60e8ff',
      api: '#ff9fed',
      postgres: '#99ff89',
      redis: '#ff8480',
      gateway: '#9ebcff',
      queue: '#daaeff',
      worker: '#ffbd70',
      config: '#f4f49d',
      normal: '#ededed',
      connection: '#ffe633',
      selection: '#ffffff',
      source: '#65f6ff',
    },
  },
} satisfies Record<string, Palette>
export type ThemeId = keyof typeof themes
export const themeIds = Object.keys(themes) as ThemeId[]
export type Appearance = { preset: ThemeId; edits: Partial<Record<ThemeId, Colors>> }
export const original: Appearance = { preset: 'original', edits: {} }
export const storageKey = 'stack-to-source/appearance-v1'
export const maxThemeBytes = 16 * 1024
export const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
const isPreset = (v: unknown): v is ThemeId => typeof v === 'string' && Object.hasOwn(themes, v)
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
function parseColors(raw: unknown): Colors | undefined {
  if (!object(raw) || Object.keys(raw).length !== colorKeys.length) return
  const result = {} as Colors
  for (const key of colorKeys) {
    const v = raw[key]
    if (!Object.hasOwn(raw, key) || !isColor(v)) return
    result[key] = v.toLowerCase()
  }
  return result
}
export function paletteOf(prefs: Appearance) {
  return prefs.edits[prefs.preset] ?? themes[prefs.preset].colors
}
export function setColors(prefs: Appearance, preset: ThemeId, colors: Colors): Appearance {
  const edits = { ...prefs.edits }
  if (colorKeys.every((k) => colors[k] === themes[preset].colors[k])) delete edits[preset]
  else edits[preset] = colors
  return { preset, edits }
}
export function loadAppearance(storage: Pick<Storage, 'getItem'>): Appearance {
  try {
    const saved: unknown = JSON.parse(storage.getItem(storageKey) ?? 'null')
    if (!object(saved) || !isPreset(saved.preset) || !object(saved.edits)) return original
    const edits: Appearance['edits'] = {}
    for (const preset of themeIds) {
      const colors = parseColors(saved.edits[preset])
      if (colors) edits[preset] = colors
    }
    return { preset: saved.preset, edits }
  } catch {
    return original
  }
}
const format = 'stack-to-source-theme'
export function exportTheme(prefs: Appearance) {
  return (
    JSON.stringify({ format, version: 1, preset: prefs.preset, colors: paletteOf(prefs) }, null, 2) +
    '\n'
  )
}
export function importTheme(text: string): { preset: ThemeId; colors: Colors } {
  if (new TextEncoder().encode(text).length > maxThemeBytes)
    throw new Error('Theme files must be 16 KiB or smaller.')
  let file: unknown
  try {
    file = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('This file is not valid JSON. Choose a Stack to Source theme.')
  }
  if (!object(file) || file.format !== format)
    throw new Error('Choose a theme exported from Stack to Source.')
  if (file.version !== 1) throw new Error('This theme version is not supported.')
  const colors = parseColors(file.colors)
  if (!isPreset(file.preset) || !colors || Object.keys(file).length !== 4)
    throw new Error('Invalid theme. Use a known preset and one #RRGGBB value for each color.')
  return { preset: file.preset, colors }
}

function channels(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
}
function luminance(color: string) {
  const [r, g, b] = channels(color)
    .map((x) => x / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return r * 0.2126 + g * 0.7152 + b * 0.0722
}
export function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
export function foreground(color: string) {
  return contrast(color, '#000000') > contrast(color, '#ffffff') ? '#000000' : '#ffffff'
}
// Background contrast and close pairs are separate failure modes. Only warn
// about pairs a user has edited. Some original highlights deliberately match.
export function colorWarnings(preset: ThemeId, colors: Colors) {
  const base = themes[preset]
  const low = colorKeys.filter(
    (k) =>
      Math.min(contrast(colors[k], base.canvas), contrast(colors[k], base.panel)) <
      (k === 'connection' ? 3 : 4.5),
  )
  const alike: [ColorKey, ColorKey][] = []
  for (const group of [roles, Object.keys(journeyNames) as ColorKey[]]) {
    group.forEach((a, index) => {
      for (const b of group.slice(index + 1)) {
        if (colors[a] === base.colors[a] && colors[b] === base.colors[b]) continue
        const second = channels(colors[b])
        if (Math.hypot(...channels(colors[a]).map((v, i) => v - second[i])) < 38) alike.push([a, b])
      }
    })
  }
  return { low, alike }
}
