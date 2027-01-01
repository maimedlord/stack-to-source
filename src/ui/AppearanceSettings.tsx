import { useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight,
  Check,
  CircleAlert,
  Crosshair,
  Database,
  Download,
  FileCode2,
  Monitor,
  RotateCcw,
  Route,
  Server,
  Table2,
  Upload,
} from 'lucide-react'
import {
  type Appearance,
  type ColorKey,
  type ThemeId,
  colorNames,
  colorWarnings,
  exportTheme,
  importTheme,
  isColor,
  journeyNames,
  maxThemeBytes,
  original,
  paletteOf,
  roles,
  setColors,
  themeIds,
  themes,
} from './appearance'
import { useAppearance } from './AppearanceProvider'

function ThemePicker({ prefs, choose }: { prefs: Appearance; choose: (id: ThemeId) => void }) {
  return (
    <div className="theme-list" role="group" aria-label="Theme">
      {themeIds.map((id) => {
        const base = themes[id]
        const colors = prefs.edits[id] ?? base.colors
        const current = id === prefs.preset
        return (
          <button
            key={id}
            type="button"
            aria-pressed={current}
            aria-label={base.name}
            aria-description={prefs.edits[id] ? 'Customized' : id === 'original' ? 'Default' : undefined}
            onClick={() => choose(id)}
            title={
              base.name + (prefs.edits[id] ? ' · Customized' : id === 'original' ? ' · Default' : '')
            }
          >
            <span
              aria-hidden="true"
              className="theme-sample"
              style={
                {
                  backgroundColor: base.canvas,
                  '--swatch-panel': base.panel,
                  '--swatch-wire': colors.connection,
                } as CSSProperties
              }
            >
              <i style={{ color: colors.web }} />
              <i style={{ color: colors.api }} />
              <i style={{ color: colors.postgres }} />
              {current && <Check size={15} strokeWidth={3} />}
            </span>
            <span>{base.name}</span>
            {prefs.edits[id] && <span className="customized" aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}

function PreviewNode({
  name,
  role,
  files,
  active,
}: {
  name: string
  role: 'web' | 'api' | 'postgres'
  files: [string, string]
  active?: number
}) {
  const Icon = { web: Monitor, api: Server, postgres: Database }[role]
  const File = role === 'postgres' ? Table2 : FileCode2
  return (
    <div
      className="sample-service"
      style={{ '--sample-role': 'var(--role-' + role + ')' } as CSSProperties}
    >
      <strong>
        <Icon size={14} />
        {name}
      </strong>
      {files.map((file, i) => (
        <div key={file} className={i === active ? 'selected' : ''}>
          <File size={12} />
          {file}
        </div>
      ))}
    </div>
  )
}
function PreviewWire({ label, active }: { label: string; active: boolean }) {
  return (
    <div className={'sample-wire' + (active ? ' active' : '')} aria-hidden="true">
      <span>{label}</span>
      <i />
    </div>
  )
}

function AppearancePreview() {
  const [step, setStep] = useState<'HTTP' | 'SQL'>('SQL')
  const sql = step === 'SQL'
  return (
    <section className="appearance-preview" aria-label="Live theme preview">
      <div className="appearance-bar">
        <span>
          <Route size={15} aria-hidden="true" />
          Live preview
        </span>
        <div role="group" aria-label="Preview connection">
          {(['HTTP', 'SQL'] as const).map((name) => (
            <button type="button" key={name} aria-pressed={name === step} onClick={() => setStep(name)}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="appearance-map">
        <PreviewNode
          name="Web client"
          role="web"
          files={['Cart.tsx', 'Catalog.tsx']}
          active={sql ? undefined : 0}
        />
        <PreviewWire active={!sql} label="HTTP" />
        <PreviewNode
          name="API server"
          role="api"
          files={['checkout.py', 'inventory.py']}
          active={sql ? 1 : 0}
        />
        <PreviewWire active={sql} label="SQL" />
        <PreviewNode
          name="PostgreSQL"
          role="postgres"
          files={['orders', 'products']}
          active={sql ? 1 : undefined}
        />
      </div>
      <div className="sample-source" aria-live="polite">
        <span>
          <Crosshair size={13} aria-hidden="true" />
          {sql ? 'inventory.py' : 'Cart.tsx'} <ArrowRight size={13} aria-hidden="true" />{' '}
          {sql ? 'products' : 'checkout.py'}
        </span>
        <code>
          {sql ? (
            <>
              <b>UPDATE</b> products <b>SET</b> …
            </>
          ) : (
            <>
              <b>POST</b> /api/checkout
            </>
          )}
        </code>
      </div>
    </section>
  )
}

function ColorField({
  name,
  value,
  change,
  warning,
}: {
  name: string
  value: string
  change: (v: string) => void
  warning?: string
}) {
  const [draft, setDraft] = useState<string>()
  const valid = draft === undefined || isColor(draft)
  return (
    <div className={'color-field' + (warning ? ' warning' : '')} title={warning}>
      <input
        type="color"
        aria-label={name + ' color'}
        aria-description={warning}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      <label>
        <span>{name}</span>
        <input
          aria-label={name + ' hex'}
          type="text"
          value={draft ?? value.toUpperCase()}
          maxLength={7}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={!valid}
          aria-description={valid ? warning : 'Use six hexadecimal digits, for example #61CCF6.'}
          title={warning ?? 'Six hexadecimal digits, for example #61CCF6'}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const text = e.target.value.trim()
            const hex = text.startsWith('#') ? text : '#' + text
            setDraft(hex)
            if (isColor(hex)) change(hex.toLowerCase())
          }}
          onBlur={() => setDraft(undefined)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
          }}
        />
      </label>
    </div>
  )
}

function Warnings({ low, alike }: ReturnType<typeof colorWarnings>) {
  if (!low.length && !alike.length) return null
  return (
    <div className="appearance-message caution" role="status">
      <CircleAlert size={15} aria-hidden="true" />
      <div>
        {low.length > 0 && <p>Low contrast — {low.map((k) => colorNames[k]).join(', ')}.</p>}
        {alike.slice(0, 3).map(([a, b]) => (
          <p key={a + b}>
            {colorNames[a]} and {colorNames[b]} look similar.
          </p>
        ))}
        {alike.length > 3 && <p>Plus {alike.length - 3} other similar pairs.</p>}
      </div>
    </div>
  )
}

function download(prefs: Appearance) {
  const link = document.createElement('a')
  const url = URL.createObjectURL(new Blob([exportTheme(prefs)], { type: 'application/json' }))
  link.href = url
  link.download = 'stack-to-source-' + prefs.preset + '.json'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function AppearanceSettings({ close }: { close: () => void }) {
  const { prefs, save, available } = useAppearance()
  const { preset } = prefs
  const colors = paletteOf(prefs)
  const warnings = colorWarnings(preset, colors)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<File | null>(null)
  const [message, setMessage] = useState<{ text: string; undo?: Appearance; error?: boolean }>()
  function update(next: Appearance, text?: string) {
    // Choosing a different theme or editing a color supersedes a slow file read.
    pending.current = null
    setMessage(text ? { text, undo: prefs } : undefined)
    save(next)
  }
  function field(key: ColorKey) {
    const pair = warnings.alike.find(([a, b]) => a === key || b === key)
    const warning = warnings.low.includes(key)
      ? 'Low contrast against the theme background.'
      : pair && 'Similar to ' + colorNames[pair[0] === key ? pair[1] : pair[0]] + '.'
    return (
      <ColorField
        key={key}
        name={colorNames[key]}
        warning={warning}
        value={colors[key]}
        change={(color) => update(setColors(prefs, preset, { ...colors, [key]: color }))}
      />
    )
  }
  async function read(file: File) {
    pending.current = file
    try {
      if (file.size > maxThemeBytes) throw new Error('Theme files must be 16 KiB or smaller.')
      const text = await file.text()
      if (!input.current || pending.current !== file) return
      const theme = importTheme(text)
      update(
        setColors(prefs, theme.preset, theme.colors),
        themes[theme.preset].name + ' theme imported.',
      )
    } catch (error) {
      if (!input.current || pending.current !== file) return
      pending.current = null
      setMessage({
        error: true,
        text: error instanceof Error ? error.message : 'Could not read this theme.',
      })
    }
  }
  return (
    <>
      <div className="appearance-content">
        <ThemePicker prefs={prefs} choose={(id) => update({ ...prefs, preset: id })} />
        <AppearancePreview />
        <div className="colors-heading">
          <h3>Service colors</h3>
          <button
            type="button"
            className="text-btn"
            disabled={!prefs.edits[preset]}
            title="Reset service and journey colors for this theme"
            onClick={() =>
              update(setColors(prefs, preset, themes[preset].colors), 'Preset colors restored.')
            }
          >
            Reset colors
          </button>
        </div>
        <div className="color-fields" role="group" aria-label="Service colors">
          {roles.map(field)}
        </div>
        <div className="colors-heading">
          <h3>Journey colors</h3>
        </div>
        <div className="color-fields" role="group" aria-label="Journey colors">
          {(Object.keys(journeyNames) as ColorKey[]).map(field)}
        </div>
        <Warnings {...warnings} />
        <div className="theme-transfer">
          <input
            hidden
            type="file"
            aria-label="Theme file"
            accept=".json,application/json"
            ref={input}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0]
              e.currentTarget.value = ''
              if (file) void read(file)
            }}
          />
          <button className="btn" type="button" onClick={() => input.current?.click()}>
            <Upload size={14} /> Import theme
          </button>
          <button className="btn" type="button" onClick={() => download(prefs)}>
            <Download size={14} /> Export theme
          </button>
          <small>JSON · Colors only</small>
        </div>
      </div>
      {message && (
        <div
          className={'appearance-message transfer-result' + (message.error ? ' caution' : '')}
          role={message.error ? 'alert' : 'status'}
        >
          {message.error ? <CircleAlert size={15} /> : <Check size={15} />}
          <span>{message.text}</span>
          {message.undo && (
            <button type="button" className="text-btn" onClick={() => update(message.undo!)}>
              Undo
            </button>
          )}
        </div>
      )}
      <div className="timing-footer">
        <button
          type="button"
          className="text-btn"
          title="Restore the original theme and clear all color edits"
          onClick={() => update(original, 'Original appearance restored.')}
        >
          <RotateCcw size={14} aria-hidden="true" /> Restore defaults
        </button>
        <small role="status" className={available ? '' : 'local-only'}>
          {available
            ? 'Saved automatically in this browser'
            : 'Storage unavailable. Changes last for this tab.'}
        </small>
        <button type="button" className="btn" onClick={close}>
          Done
        </button>
      </div>
    </>
  )
}
