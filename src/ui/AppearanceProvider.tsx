import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import {
  type Appearance,
  foreground,
  loadAppearance,
  original,
  paletteOf,
  roles,
  storageKey,
  themes,
} from './appearance'

// Change CSS variables once on the document. The scene, camera, playback
// state and analysis worker do not depend on appearance.
function applyAppearance(prefs: Appearance) {
  const root = document.documentElement
  const { preset } = prefs
  const theme = themes[preset]
  const colors = paletteOf(prefs)
  root.dataset.theme = preset
  const set = (name: string, value: string) => root.style.setProperty('--' + name, value)
  set('bg', theme.canvas)
  set('panel', theme.panel)
  set('active', theme.accent)
  // Original uses different shades for a focused line, a file and its glow.
  // Empty variables restore those exact fallback colors when edits are reset.
  const override = (key: keyof typeof colors) =>
    preset === 'original' && colors[key] === themes.original.colors[key] ? '' : colors[key]
  for (const role of roles) {
    set('role-' + role, colors[role])
    set('hop-' + role, override(role))
    set('on-role-' + role, override(role) ? foreground(colors[role]) : '')
  }
  for (const key of ['connection', 'selection', 'source'] as const) {
    const color = override(key)
    set(key, color)
    if (key !== 'source') set('on-' + key, color ? foreground(color) : '')
  }
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (meta) meta.content = preset === 'original' ? '#101216' : theme.canvas
}

type Preferences = { prefs: Appearance; save: (prefs: Appearance) => void; available: boolean }
const Context = createContext<Preferences | null>(null)

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const [{ prefs, available }, setState] = useState(() => {
    try {
      return { prefs: loadAppearance(localStorage), available: true }
    } catch {
      return { prefs: original, available: false }
    }
  })
  useLayoutEffect(() => applyAppearance(prefs), [prefs])
  function save(next: Appearance) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setState({ prefs: next, available: true })
    } catch {
      setState({ prefs: next, available: false })
    }
  }
  return <Context.Provider value={{ prefs, save, available }}>{children}</Context.Provider>
}
export function useAppearance() {
  return useContext(Context)!
}
