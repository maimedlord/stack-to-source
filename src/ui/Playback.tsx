import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { GuideSettings } from './ZoomSpeed'
import { ArrowLeft, ArrowRight, Map as MapIcon, StepForward, Pause, Play, RotateCcw } from 'lucide-react'

type State = 'manual' | 'playing' | 'paused'

// The camera owns its animation clock. Only a settled step owns a reading
// timer, so instant zooms, resizing, and live speed changes need no estimates.
export function usePlayback({
  index,
  count,
  readMs,
  blocked,
  go,
  onPlay,
}: {
  index: number
  count: number
  readMs: number
  blocked: boolean
  go: (step: number) => void
  onPlay: () => void
}) {
  const [state, setState] = useState<State>('manual')
  const [moving, setMoving] = useState(false)
  const elapsed = useRef(0)
  const last = index === count - 1 && index >= 0
  const stop = useCallback(() => setState('manual'), [])
  const pause = useCallback(() => setState((s) => (s === 'playing' ? 'paused' : s)), [])
  const advance = useEffectEvent(() => go(index + 1))

  useEffect(() => {
    const hide = () => {
      if (document.hidden) pause()
    }
    document.addEventListener('visibilitychange', hide)
    return () => document.removeEventListener('visibilitychange', hide)
  }, [pause])

  useLayoutEffect(() => {
    elapsed.current = 0
  }, [index, moving])
  useLayoutEffect(() => {
    if (state === 'manual' || index < 0 || !count) {
      elapsed.current = 0
      if (state !== 'manual') stop()
      return
    }
    if (blocked || document.hidden) {
      pause()
      return
    }
    if (state === 'paused' || moving) return
    if (last) {
      stop()
      return
    }
    const start = performance.now()
    const timeout = window.setTimeout(
      () => {
        if (document.hidden) pause()
        else advance()
      },
      Math.max(0, readMs - elapsed.current),
    )
    return () => {
      window.clearTimeout(timeout)
      elapsed.current += performance.now() - start
    }
  }, [state, index, count, last, readMs, moving, blocked, pause, stop])

  function toggle() {
    if (!count) return
    if (state === 'playing') {
      pause()
      return
    }
    onPlay()
    setState('playing')
    if (state === 'manual' && (index < 0 || last)) go(0)
  }
  return { state, stop, pause, toggle, moving, setMoving, replay: last && !moving, disabled: !count }
}

export type Playback = ReturnType<typeof usePlayback>

export function PlayButton({
  playback,
  kind,
  compact = false,
}: {
  playback: Playback
  kind: 'journey' | 'path'
  compact?: boolean
}) {
  const { state, toggle, replay, disabled } = playback
  const active = state === 'playing'
  const name = active ? 'Pause' : state === 'paused' ? 'Resume' : replay ? 'Replay' : 'Play'
  const Icon = active ? Pause : name === 'Replay' ? RotateCcw : Play
  const label = name + ' ' + kind
  return (
    <button
      type="button"
      className={'play-guide ' + (compact ? 'icon-btn' : 'btn primary')}
      disabled={disabled}
      title={label}
      aria-label={label}
      onClick={toggle}
      data-playback={state}
    >
      <Icon
        size={compact ? 16 : 14}
        fill={name === 'Replay' ? 'none' : 'currentColor'}
        aria-hidden="true"
      />
      {!compact && (name === 'Play' ? label : name)}
    </button>
  )
}

export function GuideControls({
  playback,
  kind,
  index,
  count,
  go,
}: {
  playback: Playback
  kind: 'journey' | 'path'
  index: number
  count: number
  go: (index: number) => void
}) {
  return (
    <>
      <GuideSettings />
      <div className="journey-controls">
        {index < 0 ? (
          <button
            className="btn"
            disabled={!count}
            onClick={() => go(0)}
            title="Start at the first step and advance manually"
          >
            <StepForward size={14} />
            Start {kind}
          </button>
        ) : (
          <button className="btn" onClick={() => go(-1)}>
            <MapIcon size={14} />
            Overview
          </button>
        )}
        <PlayButton kind={kind} playback={playback} />
      </div>
      <div className="progress-nav">
        <button
          className="icon-btn"
          aria-label="Previous step"
          title="Previous step  ["
          disabled={index < 0}
          onClick={() => go(index - 1)}
        >
          <ArrowLeft size={15} />
        </button>
        <div className="guide-track" aria-hidden="true">
          <div style={{ width: count ? (100 * (index + 1)) / count + '%' : '0%' }} />
        </div>
        <span aria-live="polite">
          {index < 0 ? count + (kind === 'path' ? ' stops' : ' steps') : index + 1 + ' / ' + count}
        </span>
        <button
          className="icon-btn"
          aria-label="Next step"
          title="Next step  ]"
          disabled={index >= count - 1}
          onClick={() => go(index + 1)}
        >
          <ArrowRight size={15} />
        </button>
      </div>
    </>
  )
}
