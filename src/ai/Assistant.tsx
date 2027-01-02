import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CodeXml,
  FileSearch,
  HelpCircle,
  LoaderCircle,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { fileID, type Model } from '../model'
import { useEngine } from '../engine/context'
import { describeError } from '../engine/client'
import { EvidenceLink } from '../github/Links'
import { adapters, enforce, location, type Policy, type Profile } from './providers'
import { access, active, configuration, useAI, update } from './preferences'
import { ask, usage, unlocked } from './client'
import {
  actions,
  tourQuestion,
  compose,
  gather,
  interpret,
  targetLabel,
  type Evidence,
  type Target,
} from './evidence'
import { bytes, money, reservation, type Totals } from './usage'
import { useConversation, type Walk, type Turn } from './navigation'
import { redact } from './privacy'

export type Menu = { x: number; y: number; target: Target }
export function ActionMenu({
  menu,
  model,
  extra,
  choose,
  close,
}: {
  menu: Menu
  model: Model
  extra: typeof actions
  choose: (q: string) => void
  close: () => void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const hide = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) close()
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      }
    }
    window.addEventListener('pointerdown', hide, true)
    window.addEventListener('keydown', esc, true)
    box.current?.querySelector('button')?.focus()
    return () => {
      window.removeEventListener('pointerdown', hide, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [])
  return (
    <div
      role="group"
      aria-label="AI actions"
      className="ai-menu"
      ref={box}
      style={{
        left: Math.max(8, Math.min(innerWidth - 265, menu.x)),
        top: Math.max(8, Math.min(innerHeight - 358, menu.y)),
      }}
    >
      <div className="ai-menu-title">
        <Sparkles size={14} />
        <strong>{targetLabel(model, menu.target)}</strong>
      </div>
      <button onClick={() => choose('')}>Ask about this…</button>
      {[...actions, ...extra].map((a, i) => (
        <button key={i} onClick={() => choose(a.instruction)}>
          {a.label}
        </button>
      ))}
    </div>
  )
}
type Preview = {
  autoplay: boolean
  sendGaps: boolean
  evidence: Evidence
  original: Profile
  policy: Policy
  question: string
  excluded: string[]
  total?: Totals
  prior?: { question: string; answer: string }
}
function reviewData(v: Preview) {
  const evidence = { ...v.evidence, items: v.evidence.items.filter((a) => !v.excluded.includes(a.id)) }
  const chat = compose(v.question, v.sendGaps ? evidence : { ...evidence, gaps: [] }, v.prior)
  const wire = adapters[v.original.kind].chat(v.original, chat)
  const length = bytes(JSON.stringify(wire.body))
  return { chat, evidence, wire, length, hold: reservation(v.original, length) }
}
function Review({
  v,
  change,
  back,
  send,
}: {
  v: Preview
  change: (v: Preview) => void
  back: () => void
  send: () => void
}) {
  const { evidence, wire, hold, length } = reviewData(v)
  const p = v.original,
    local = location(p) !== 'public'
  const blocked =
    p.budget > 0 && (!v.total || v.total.unpriced > 0 || v.total.cost + hold.cost > p.budget)
  const tooLong = length > 29000
  return (
    <>
      <div className="ai-scroll">
        <button className="text-btn" onClick={back}>
          <ArrowLeft size={14} />
          Edit question
        </button>
        <h3>Review request</h3>
        <div className="ai-destination">
          <b>
            {p.name} · {p.model}
          </b>
          <code>{p.endpoint + wire.path}</code>
          <span>
            {p.route === 'browser' ? 'Direct from this browser' : 'Through the local viewer'} ·{' '}
            {location(p) === 'private' ? 'Private network' : local ? 'Loopback' : 'Remote endpoint'}
          </span>
        </div>
        {location(p) === 'private' && (
          <p className="ai-warn">
            Evidence leaves this computer for a private network server. Use a trusted endpoint.
            {p.endpoint.startsWith('http:') ? ' This connection is unencrypted.' : ''}
          </p>
        )}
        <p className="ai-question">{redact(v.question)}</p>
        <div className="ai-row">
          <strong>{evidence.items.length} selected references</strong>
          <span className="grow" />
          <button
            className="text-btn"
            onClick={() =>
              change({ ...v, excluded: v.excluded.length ? [] : v.evidence.items.map((a) => a.id) })
            }
          >
            {v.excluded.length ? 'Select all' : 'Clear all'}
          </button>
        </div>
        <p className="ai-fine">
          Uncheck an item to leave it out. Inspect the full payload below. Automatic redaction can miss
          sensitive data.
        </p>
        {!!v.evidence.gaps.length && (
          <details className="ai-gap-review">
            <summary>Analyzer gaps ({v.evidence.gaps.length})</summary>
            {v.evidence.gaps.map((gap, i) => (
              <p key={i}>{gap}</p>
            ))}
          </details>
        )}
        {!!v.evidence.gaps.length && (
          <label className="ai-check">
            <input
              type="checkbox"
              checked={v.sendGaps}
              onChange={(e) => change({ ...v, sendGaps: e.target.checked })}
            />{' '}
            Include analyzer gaps
          </label>
        )}
        {v.evidence.redacted && (
          <p className="ai-notice">Potential secrets or local paths were redacted.</p>
        )}
        {v.evidence.items.map((a) => (
          <div key={a.id} className="ai-item">
            <label className="ai-check">
              <input
                type="checkbox"
                checked={!v.excluded.includes(a.id)}
                onChange={(e) =>
                  change({
                    ...v,
                    excluded: e.target.checked
                      ? v.excluded.filter((id) => id !== a.id)
                      : [...v.excluded, a.id],
                  })
                }
              />
              <span>
                <strong>
                  {a.id} · {a.title}
                </strong>
                <small>{a.file ? redact(a.file) + ':' + a.line : a.fact}</small>
              </span>
            </label>
            {a.source && (
              <details>
                <summary>Excerpt</summary>
                <pre>{a.source}</pre>
              </details>
            )}
          </div>
        ))}
        {!!v.prior && (
          <p className="ai-fine">Includes the preceding question and a summary of the answer.</p>
        )}
        <label className="ai-check ai-autoplay">
          <input
            type="checkbox"
            checked={v.autoplay}
            onChange={(e) => change({ ...v, autoplay: e.target.checked })}
          />{' '}
          Start tour when the answer arrives
        </label>
        <details className="ai-payload">
          <summary>Exact request body · {length.toLocaleString()} bytes</summary>
          <pre>{JSON.stringify(wire.body, null, 2)}</pre>
        </details>
        <p className="ai-fine">
          Up to {p.maxOutput.toLocaleString()} output tokens.{' '}
          {hold.unpriced
            ? 'Rates not set. Provider charges may apply.'
            : 'Estimated reserve ' + money(hold.cost) + '.'}
          {p.budget > 0 && v.total
            ? ' ' + money(v.total.cost) + ' of ' + money(p.budget) + ' used this month.'
            : ''}
        </p>
        {blocked && (
          <p role="alert" className="ai-warn">
            This request exceeds the monthly allowance or earlier usage is unpriced.
          </p>
        )}
        {tooLong && (
          <p role="alert" className="ai-warn">
            Select fewer references or exclude source excerpts.
          </p>
        )}
      </div>
      <div className="ai-bottom">
        <button className="btn" onClick={back}>
          Back
        </button>
        <span className="grow" />
        <button
          className="btn primary"
          disabled={blocked || tooLong || !evidence.items.length}
          onClick={send}
        >
          <Send size={14} />
          {local ? 'Send to local model' : 'Send to ' + adapters[p.kind].label}
        </button>
      </div>
    </>
  )
}
function Response({
  turn,
  walk,
  read,
}: {
  turn: Turn
  walk: Walk
  read: (id: string, n?: number) => void
}) {
  const { answer, provider, usage: u } = turn
  const current = walk.steps[walk.index]
  const playing = walk.playback.state === 'playing'
  const action = playing
    ? 'Pause walkthrough'
    : walk.playback.state === 'paused'
      ? 'Resume walkthrough'
      : walk.playback.replay
        ? 'Replay walkthrough'
        : 'Play walkthrough'
  return (
    <article className="ai-response">
      <p className="ai-question">{turn.question}</p>
      <div className="ai-confidence inferred">
        <Sparkles size={13} /> {answer.steps.length ? 'AI inferred' : 'AI answer · No linked evidence'} ·{' '}
        {provider}
      </div>
      <p className="ai-summary">{answer.summary}</p>
      {turn.partial && (
        <p className="ai-warn">Output limit reached. Ask a narrower question or raise the limit.</p>
      )}
      {answer.unlinked > 0 && (
        <p className="ai-warn">
          {answer.unlinked} unsupported citation(s) omitted. Only reviewed locations can move the map.
        </p>
      )}
      {answer.steps.length > 0 && (
        <>
          <div className="ai-guidance">
            <div className="ai-row">
              <button
                className="btn primary"
                aria-label={action}
                onClick={() => walk.navigate(0, true)}
                disabled={answer.steps.length < 2}
              >
                {playing ? (
                  <Pause size={13} />
                ) : walk.playback.replay ? (
                  <RotateCcw size={13} />
                ) : (
                  <Play size={13} />
                )}
                {action.split(' ')[0]} tour
              </button>
              {walk.active && (
                <button
                  className="icon-btn"
                  aria-label="End walkthrough"
                  title="End tour"
                  onClick={walk.stop}
                >
                  <Square size={14} />
                </button>
              )}
              <span className="grow" />
              <span>
                {walk.index + 1} / {walk.steps.length}
              </span>
              <button
                className="icon-btn"
                aria-label="Previous AI step"
                disabled={walk.index <= 0}
                onClick={() => walk.navigate(walk.index - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <button
                className="icon-btn"
                aria-label="Next AI step"
                disabled={walk.index >= walk.steps.length - 1}
                onClick={() => walk.navigate(walk.index + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </div>
            {current && (
              <div className="ai-current" aria-live="polite">
                <b>{current.anchor.title}</b>
                <p>{current.note}</p>
                <small>{current.anchor.file && current.anchor.file + ':' + current.anchor.line}</small>
              </div>
            )}
          </div>
          <ol className="ai-steps">
            {answer.steps.map(({ anchor: a, note }, i) => (
              <li key={a.id} className={walk.index === i ? 'selected' : ''}>
                <button
                  className="ai-step-link"
                  onClick={() => walk.navigate(i)}
                  aria-label={'Show ' + a.id + ' on map'}
                >
                  <span>{i + 1}</span>
                  <b>{a.title}</b>
                  <MapPin size={14} />
                </button>
                <p>{note}</p>
                {a.file && (
                  <button
                    className="ai-read text-btn"
                    onClick={() => {
                      walk.playback.pause()
                      read(fileID(a.file!), a.line)
                    }}
                  >
                    <CodeXml size={13} />
                    {a.file}:{a.line}
                  </button>
                )}
                {a.file && <EvidenceLink path={a.file} line={a.line} />}
              </li>
            ))}
          </ol>
        </>
      )}
      {!!answer.gaps.length && (
        <section className="ai-gaps">
          <div className="ai-confidence">
            <HelpCircle size={14} /> Unresolved
          </div>
          {answer.gaps.map((g, i) => (
            <p key={i}>{g}</p>
          ))}
        </section>
      )}
      <details className="ai-facts">
        <summary>
          <CheckCircle2 size={14} /> Verified · {turn.facts.filter((a) => a.verified).length} source
          locations
        </summary>
        <p className="ai-fine">
          Static source evidence only. AI explanations cannot change analyzer results.
        </p>
        {turn.facts
          .filter((a) => a.verified)
          .map((a) => (
            <button key={a.id} className="ai-fact" onClick={() => walk.reveal(a)}>
              {a.id} · {a.file}:{a.line}
              <small>{a.fact}</small>
            </button>
          ))}
      </details>
      <p className="ai-hint">
        {u.estimated ? 'Estimated · ' : ''}
        {u.input.toLocaleString()} in · {u.output.toLocaleString()} out ·{' '}
        {u.unpriced ? 'Unpriced' : money(u.cost) + ' estimated'} · {turn.totals.requests} requests this
        month
      </p>
    </article>
  )
}

export function Assistant({
  project,
  model,
  walk,
  settings,
  close,
  read,
}: {
  project: string
  model: Model
  walk: Walk
  settings: () => void
  close: () => void
  read: (id: string, n?: number) => void
}) {
  const { request, history, change } = useConversation()
  const { provider, policy, config } = useAI(project)
  const engine = useEngine()
  const [question, set] = useState(request!.question)
  const [include, code] = useState(policy === 'local')
  const [previous, follow] = useState(false)
  const [useFocus, focus] = useState(true)
  const [preview, review] = useState<Preview>()
  const [busy, wait] = useState('')
  const [error, report] = useState('')
  const previousConfig = useRef(config)
  const autoplay = useRef<Turn | undefined>(undefined)
  const operation = useRef<AbortController | undefined>(undefined)
  const scroll = useRef<HTMLDivElement>(null)
  const controls = useRef<HTMLDivElement>(null)
  const last = history.at(-1)
  function cancel() {
    operation.current?.abort()
    operation.current = undefined
    autoplay.current = undefined
    wait('')
  }
  useEffect(() => {
    if (previousConfig.current !== config) {
      walk.stop()
      previousConfig.current = config
    }
    cancel()
    review(undefined)
    report('')
    follow(false)
    code(policy === 'local')
    return () => operation.current?.abort()
  }, [config, policy])
  useEffect(() => {
    cancel()
    set(request!.question)
    focus(true)
    review(undefined)
    report('')
    follow(false)
  }, [request])
  useEffect(() => {
    if (walk.active) scroll.current?.querySelector('.ai-guidance')?.scrollIntoView({ block: 'nearest' })
  }, [walk.index])
  useEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0
    if (last && autoplay.current === last && last.answer.steps.length && !document.hidden) {
      autoplay.current = undefined
      walk.navigate(0, last.answer.steps.length > 1)
    }
  }, [last])
  let blocked = ''
  if (provider && policy !== 'off') {
    try {
      enforce(provider, policy)
      if ((config.boxes[provider.id] || adapters[provider.kind].cloud) && !unlocked(provider))
        blocked = 'Unlock or enter the key in AI provider settings first.'
    } catch (e) {
      blocked = describeError(e)
    }
  }
  const run = async (label: string, fn: (signal: AbortSignal) => Promise<void>) => {
    cancel()
    walk.stop()
    const op = new AbortController()
    operation.current = op
    report('')
    wait(label)
    try {
      await fn(op.signal)
    } catch (e) {
      if (!op.signal.aborted) report(describeError(e))
    } finally {
      if (operation.current === op) wait('')
    }
  }
  const target = useFocus ? request!.target : {}
  async function prepare() {
    if (!question.trim() || !provider) return
    await run('Gathering evidence locally', async (signal) => {
      const evidence = await gather(model, target, question, include, signal, engine?.client)
      const total = await usage(provider)
      signal.throwIfAborted()
      review({
        original: provider,
        policy,
        evidence,
        question: question.trim(),
        prior: previous && last ? { question: last.question, answer: last.answer.summary } : undefined,
        excluded: [],
        total,
        autoplay: question === tourQuestion,
        sendGaps: true,
      })
    })
  }
  async function send(v: Preview) {
    await run('Waiting for ' + v.original.name, async (signal) => {
      const current = configuration()
      if (active(current) !== v.original || access(current, project) !== v.policy)
        throw Error('Provider or privacy settings changed. Review the request again.')
      if (blocked) throw Error(blocked)
      const { chat, evidence } = reviewData(v)
      const { result, ...receipt } = await ask(v.original, v.policy, chat, signal)
      signal.throwIfAborted()
      const facts = evidence.items.map(({ source: _, ...item }) => item)
      const answer = interpret(result.text, { ...evidence, items: facts })
      const turn = {
        ...receipt,
        question: redact(v.question),
        provider: v.original.model,
        partial: !!result.partial,
        facts,
        answer,
      }
      if (v.autoplay) autoplay.current = turn
      change([...history.slice(-7), turn])
      set('')
      follow(true)
      review(undefined)
    })
  }
  const settingsOnly = policy === 'off' || !provider
  return (
    <aside aria-label="Ask the map" className={'ai-drawer' + (walk.active ? ' touring' : '')}>
      <div className="ai-head">
        <div className="ai-mark">
          <Sparkles size={17} />
        </div>
        <div className="grow">
          <h2>Ask the map</h2>
          <small>
            {policy === 'off' ? 'AI off' : policy === 'local' ? 'Local only' : 'Review before sending'}
          </small>
        </div>
        {history.length > 0 && (
          <button
            className="icon-btn"
            aria-label="Clear AI conversation"
            title="Clear conversation"
            onClick={() => {
              cancel()
              walk.stop()
              change([])
              review(undefined)
              follow(false)
              set('')
              report('')
            }}
          >
            <Trash2 size={15} />
          </button>
        )}
        <button
          className="icon-btn"
          aria-label="AI provider settings"
          title="AI providers"
          onClick={() => {
            cancel()
            walk.playback.pause()
            settings()
          }}
        >
          <Settings2 size={16} />
        </button>
        <button
          className="icon-btn"
          aria-label="Close assistant"
          onClick={() => {
            cancel()
            close()
          }}
        >
          <X size={17} />
        </button>
      </div>
      {error && (
        <div className="ai-msg warn" role="alert">
          {error}
        </div>
      )}
      {busy ? (
        <div className="ai-placeholder">
          <LoaderCircle size={24} className="ai-spin" />
          <strong role="status">{busy}…</strong>
          <p>Keep this tab open. Large local models may need time to load.</p>
          <button className="btn" onClick={cancel}>
            Cancel request
          </button>
        </div>
      ) : preview ? (
        <Review
          v={preview}
          change={review}
          back={() => {
            review(undefined)
            report('')
          }}
          send={() => void send(preview)}
        />
      ) : settingsOnly ? (
        <div className="ai-placeholder">
          <ShieldCheck size={26} />
          <h3>{policy === 'off' ? 'AI is off' : 'Connect a model'}</h3>
          <p>
            Ask about a file, follow a request or have a model explain a connection. Choose a local
            server or use your own API key.
          </p>
          <button className="btn primary" onClick={settings}>
            Set up AI <ArrowRight size={14} />
          </button>
          <small>No model is contacted when you open a project.</small>
        </div>
      ) : (
        <>
          <div className="ai-scroll" ref={scroll}>
            <div className="ai-row ai-model">
              <select
                aria-label="Active AI provider"
                value={provider.id}
                onChange={(e) => {
                  walk.stop()
                  update({ active: e.target.value })
                }}
              >
                {config.profiles.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </select>
            </div>
            {blocked && (
              <div className="ai-warn" role="alert">
                {blocked}{' '}
                <button type="button" className="text-btn" onClick={settings}>
                  Open provider settings
                </button>
              </div>
            )}
            {history.length > 1 && (
              <details className="ai-history">
                <summary>Previous questions ({history.length - 1})</summary>
                {history.slice(0, -1).map((t, i) => (
                  <div key={i}>
                    <b>{t.question}</b>
                    <p>{t.answer.summary}</p>
                  </div>
                ))}
              </details>
            )}
            {last ? (
              <Response turn={last} walk={walk} read={read} />
            ) : (
              <>
                <h3>What would you like to explore?</h3>
                <p className="ai-fine">
                  Choose a question or write your own. A preview opens before any evidence is sent.
                </p>
                <div className="ai-actions">
                  {[...actions, ...provider.actions].map((a, i) => (
                    <button
                      key={i}
                      onClick={() => {
                        set(a.instruction)
                        controls.current?.querySelector('textarea')?.focus()
                      }}
                    >
                      <span>{a.label}</span>
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="ai-compose" ref={controls}>
            <div className="ai-row ai-focus">
              <FileSearch size={14} />
              <span className="grow">{targetLabel(model, target)}</span>
              {!!Object.keys(request!.target).length && (
                <button className="text-btn" onClick={() => focus(!useFocus)}>
                  {useFocus ? 'Whole map' : 'Use selection'}
                </button>
              )}
            </div>
            <textarea
              aria-label="Question about the map"
              spellCheck={false}
              autoComplete="off"
              rows={3}
              value={question}
              maxLength={2200}
              placeholder={last ? 'Ask a follow-up…' : 'How does checkout reach the database?'}
              onChange={(e) => set(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !blocked) void prepare()
              }}
            />
            <label className="ai-check">
              <input type="checkbox" checked={include} onChange={(e) => code(e.target.checked)} />{' '}
              Include short source excerpts
            </label>
            {last && (
              <label className="ai-check">
                <input type="checkbox" checked={previous} onChange={(e) => follow(e.target.checked)} />{' '}
                Include previous question and answer
              </label>
            )}
            <button className="btn primary" disabled={!question.trim() || !!blocked} onClick={prepare}>
              Review request <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}
    </aside>
  )
}
