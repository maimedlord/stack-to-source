import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { fileID, type Model } from '../model'
import { useEngine } from '../engine/context'
import { usePlayback } from '../ui/Playback'
import { hopLabel, pathConnection } from '../ui/Journeys'
import type { StepLink } from '../map/guided'
import type { Answer, Anchor, Target } from './evidence'
import type { Receipt } from './client'

export type Turn = Receipt & {
  question: string
  answer: Answer
  provider: string
  partial: boolean
  facts: Anchor[]
}
export type Request = { target: Target; question: string }
function useSessionState() {
  const [history, change] = useState<Turn[]>([])
  const [request, open] = useState<Request>()
  const pending = useRef<{ index: number; play: boolean; ids: number[] } | undefined>(undefined)
  return { history, change, request, open, pending }
}
const Context = createContext<ReturnType<typeof useSessionState> | undefined>(undefined)
// A conversation lives in memory for a single open project. Engine pages can
// change without dropping the answer. No conversation is written to disk.
export function AssistantSession({ children }: { children: ReactNode }) {
  const state = useSessionState()
  return <Context.Provider value={state}>{children}</Context.Provider>
}
export const useConversation = () => useContext(Context)!
export const nodeFor = (model: Model, a: Anchor) =>
  model.items.has(a.node)
    ? a.node
    : a.file && model.items.has(fileID(a.file))
      ? fileID(a.file)
      : undefined
export function useWalkthrough({
  model,
  blocked,
  readMs,
  prepare,
  focus,
  report,
}: {
  model: Model
  blocked: boolean
  readMs: number
  prepare: () => void
  focus: (node: string, line?: number, edge?: StepLink) => void
  report: (text: string) => void
}) {
  const engine = useEngine()
  const { history, pending, request } = useConversation()
  const steps = history.at(-1)?.answer.steps ?? []
  const [index, select] = useState(-1)
  const active = !!request && index >= 0
  function arrive(next: number) {
    const anchor = steps[next]?.anchor
    const node = anchor && nodeFor(model, anchor)
    if (!node) {
      stop()
      report('This map changed. Ask again to refresh the citations.')
      return
    }
    const prior = steps[index]?.anchor
    const from = prior && nodeFor(model, prior)
    let edge: StepLink | undefined
    if (from && from !== node) {
      // A citation points to a file. Its static hop can refer to a symbol
      // or service, whose broader links may point in the opposite direction.
      if (prior?.kind && anchor.kind && prior.hop !== undefined && anchor.hop !== undefined) {
        const difference = anchor.hop - prior.hop
        edge =
          Math.abs(difference) === 1
            ? difference === 1
              ? { from, to: node, label: hopLabel({ kind: prior.kind }, { kind: anchor.kind }) }
              : { from: node, to: from, label: hopLabel({ kind: anchor.kind }, { kind: prior.kind }) }
            : { from, to: node, label: 'Path order', orderOnly: true }
      } else edge = pathConnection(model, model.links, from, node)
    }
    select(next)
    focus(node, anchor.line, edge)
  }
  const playback = usePlayback({
    count: steps.length,
    index,
    readMs,
    blocked: blocked || !request,
    go: arrive,
    onPlay: prepare,
  })
  const stop = useCallback(() => {
    playback.stop()
    select(-1)
    pending.current = undefined
  }, [playback.stop, pending])
  function navigate(next: number, play = false) {
    if (play && playback.state === 'playing') {
      playback.pause()
      return
    }
    if (engine && steps.some((s) => !nodeFor(model, s.anchor))) {
      const ids = [...new Set(steps.map((s) => s.anchor.entry).filter((n): n is number => !!n))]
      if (ids.length && steps.every((s) => s.anchor.entry)) {
        pending.current = { index: next, play, ids }
        engine.navigate({ anchors: ids })
        return
      }
    }
    if (play) {
      playback.toggle()
      return
    }
    playback.stop()
    prepare()
    arrive(next)
  }
  useEffect(() => {
    const job = pending.current
    if (!job || !engine?.view.anchors || job.ids.join(',') !== engine.view.anchors.join(',')) return
    pending.current = undefined
    if (steps.some((v) => !nodeFor(model, v.anchor))) {
      report('This index has changed. Request a fresh explanation.')
      return
    }
    const frame = requestAnimationFrame(() => navigate(job.index, job.play))
    return () => cancelAnimationFrame(frame)
  }, [model])
  function reveal(a: Anchor, source = false) {
    stop()
    const node = nodeFor(model, a)
    const row = a.file && model.index?.get(fileID(a.file))
    if (source && engine && row) {
      engine.read(row, a.line)
      return
    }
    if (!node && a.entry && engine) {
      engine.navigate({ file: a.entry, line: a.line })
      return
    }
    if (node) {
      prepare()
      focus(node, a.line)
    } else report('Open this view again to see the selected evidence.')
  }
  return { active, index, steps, playback, navigate, reveal, stop }
}
export type Walk = ReturnType<typeof useWalkthrough>
