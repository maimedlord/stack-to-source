import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FileCode2, Folder, Pause, Play, RotateCcw } from 'lucide-react'
import { previewMove, phaseAt, type JourneyTiming } from '../map/timing'
import { smooth } from '../map/guided'
import { clamp } from '../map/layout'

const example = [
  {
    folder: 'routes',
    files: ['products.py', 'checkout.py', 'profile.py'],
    active: 1,
    code: ['def checkout(…):', '    …', '    reserve_stock(…)'],
    line: 2,
  },
  {
    folder: 'services',
    files: ['inventory.py', 'orders.py'],
    active: 0,
    code: ['def reserve_stock(…):', '    …', '    db.execute(…)'],
    line: 0,
  },
]
const labels = {
  zoomOut: 'Zoom out · checkout.py',
  source: 'Locate checkout.py',
  panOut: 'Pan to connection',
  connection: 'Function call',
  panIn: 'Pan to destination',
  destination: 'Locate inventory.py',
  zoomIn: 'Zoom in · inventory.py',
  read: 'Read inventory.py',
}

// A self-contained example can preview the timings even on an empty map.
// It shares the journey clock and never moves the user's actual camera.
function SampleMap({
  pan,
  level,
  levels,
  connection,
  highlight,
}: {
  pan: number
  level: number
  levels: number
  connection?: number
  highlight: boolean
}) {
  const ref = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 540, h: 192 })
  useLayoutEffect(() => {
    const node = ref.current!
    // Dialog contents are mounted before showModal makes them measurable.
    const measure = () => {
      if (node.clientWidth > 64 && node.clientHeight)
        setSize({ w: node.clientWidth, h: node.clientHeight })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const { w, h } = size
  const stacked = w < 434
  const width = Math.min(242, stacked ? w - 42 : (w - 112) / 2)
  const row = stacked ? 25 : 35
  const header = stacked ? 23 : 28
  const pitch = row + 5
  const distance = stacked ? 123 : width + 80
  const start = stacked ? -distance / 2 + row / 2 + pitch + 7 : -distance / 2 + width / 2
  const end = stacked ? distance / 2 - row / 2 - header : distance / 2 - width / 2
  const tag = (start + end) / 2
  const travel = start + (end - start) * (connection ?? 0)
  const clip = useId()
  const scale = 2 ** Math.min(1, level)
  const zoom = scale - 1
  const pair = smooth(Math.min(pan, 1 - pan) * 2)
  const selected = pan < 0.5 ? 0 : 1
  const offset = (0.5 - pan) * distance
  const x = w / 2 + (stacked ? 0 : offset * scale)
  const y = h / 2 + (stacked ? offset * scale : 0)
  const blockW = Math.min(435, w - 22)
  const wide = (width - 16) * (1 - zoom) + blockW * zoom
  const tall = row * (1 - zoom) + 138 * zoom
  const connected = connection !== undefined
  return (
    <svg
      ref={ref}
      className="timing-map"
      role="img"
      aria-label="Sample call from checkout.py in routes to inventory.py in services"
    >
      <defs>
        <clipPath id={clip}>
          <rect x={-wide / 2} y={-tall / 2} width={wide} height={tall} rx="6" />
        </clipPath>
      </defs>
      <g transform={`translate(${x},${y}) scale(${scale})`}>
        <g opacity={pair} fill="var(--connection, var(--active))">
          <line
            x1={stacked ? 0 : start}
            y1={stacked ? start : 0}
            x2={stacked ? 0 : end}
            y2={stacked ? end : 0}
            strokeWidth="2"
            stroke={connected ? 'var(--connection,var(--active))' : 'var(--rim, #435468)'}
          />
          {connected && (
            <>
              <path
                transform={stacked ? `translate(0,${end}) rotate(90)` : `translate(${end},0)`}
                d="M-6 -4L0 0L-6 4"
                stroke="var(--connection, var(--active))"
                fill="none"
                strokeWidth="2"
              />
              <circle r="4" cx={stacked ? 0 : travel} cy={stacked ? travel : 0} />
              <g transform={stacked ? `translate(0,${tag})` : `translate(${tag},0)`}>
                <rect x="-22" y="-10" width="44" height="20" rx="5" />
                <text
                  y="4"
                  textAnchor="middle"
                  fill="var(--on-connection, #0e221c)"
                  fontWeight="650"
                  fontSize="12"
                >
                  calls
                </text>
              </g>
            </>
          )}
        </g>
        {example.map((item, i) => {
          const pos = (i - 0.5) * distance
          const active = selected === i
          const focus = active && highlight
          const left = -width / 2
          const top = -row / 2 - item.active * pitch - header
          const folderHeight = header + pitch * item.files.length + 2
          const codeScale = 2 ** (level - levels)
          return (
            <g
              key={item.folder}
              opacity={active ? 1 : pair}
              transform={stacked ? `translate(0,${pos})` : `translate(${pos},0)`}
            >
              <g opacity={1 - smooth(clamp(zoom / 0.62, 0, 1))}>
                <rect
                  x={left}
                  y={top}
                  width={width}
                  height={folderHeight}
                  rx="10"
                  fill="var(--map-label, #171f2a)"
                  stroke="var(--rim, #394759)"
                />
                <Folder x={left + 12} y={top + header / 2 - 7} size={14} color="var(--info, #95b4ff)" />
                <text
                  x={left + 33}
                  y={top + header / 2 + 4}
                  fontSize="12"
                  fontWeight="575"
                  fill="var(--text)"
                >
                  {item.folder}
                </text>
                {item.files.map((name, j) =>
                  j === item.active ? null : (
                    <g key={name} transform={`translate(0,${(j - item.active) * pitch})`}>
                      <rect
                        x={left + 8}
                        y={-row / 2}
                        width={width - 16}
                        height={row}
                        rx="5"
                        fill="var(--control, #202a37)"
                      />
                      <FileCode2 x={left + 17} y={-7} size={14} color="var(--detail, #99a7ba)" />
                      <text x={left + 38} y={4} fontSize="11.5" fill="var(--detail, #b1bdcc)">
                        {name}
                      </text>
                    </g>
                  ),
                )}
              </g>
              <g transform={`scale(${1 / scale})`}>
                <rect
                  x={-wide / 2}
                  y={-tall / 2}
                  width={wide}
                  height={tall}
                  rx="6"
                  fill={
                    zoom > 0.4
                      ? 'var(--code-bg, #0e141d)'
                      : focus
                        ? 'var(--selection-bg,#173933)'
                        : 'var(--control, #202a37)'
                  }
                  stroke={
                    focus || connected || zoom > 0
                      ? 'var(--selection,var(--active))'
                      : 'var(--rim, #435468)'
                  }
                  strokeWidth={focus && zoom < 0.4 ? 2.4 : 1.4}
                />
                <g opacity={1 - smooth(clamp((zoom - 0.22) / 0.2, 0, 1))}>
                  <FileCode2 x={-wide / 2 + 9} y={-7} size={14} color="var(--selection,var(--active))" />
                  <text x={-wide / 2 + 30} y={4} fontWeight="600" fontSize="12" fill="var(--text)">
                    {item.files[item.active]}
                  </text>
                </g>
                <g clipPath={`url(#${clip})`} opacity={smooth(clamp((zoom - 0.4) / 0.22, 0, 1))}>
                  {levels > 1 && <CodeContext level={level} levels={levels} width={blockW} />}
                  <g transform={`scale(${codeScale})`}>
                    <rect
                      x={-blockW / 2}
                      y="-69"
                      width={blockW}
                      height="138"
                      fill="var(--code-bg, #0e141d)"
                    />
                    <FileCode2
                      x={-blockW / 2 + 14}
                      y={-56}
                      size={15}
                      color="var(--selection,var(--active))"
                    />
                    <text x={-blockW / 2 + 38} y="-44" fontSize="12" fill="var(--text)" fontWeight="570">
                      {item.folder}/{item.files[item.active]}
                    </text>
                    <path d={`M${-blockW / 2} -30h${blockW}`} stroke="var(--divider, #2a3745)" />
                    {item.code.map((line, j) => (
                      <g key={line} transform={`translate(0,${j * 25 - 5})`}>
                        {item.line === j && (
                          <rect
                            x={-blockW / 2 + 1}
                            y="-16"
                            width={blockW - 2}
                            height="24"
                            fill="var(--source-bg,#173933)"
                          />
                        )}
                        <text
                          x={-blockW / 2 + 20}
                          fontSize={blockW < 250 ? 12 : 13}
                          xmlSpace="preserve"
                          fill={
                            item.line === j
                              ? 'var(--source,var(--active))'
                              : j === 0
                                ? 'var(--syntax-keyword, #d3b6ff)'
                                : 'var(--sub)'
                          }
                        >
                          {line}
                        </text>
                      </g>
                    ))}
                  </g>
                </g>
              </g>
            </g>
          )
        })}
      </g>
      {level > 0 && (
        <text x={w - 10} y="17" fill="var(--sub)" textAnchor="end" fontSize="11" aria-hidden="true">
          {Number((2 ** level).toFixed(1))}×
        </text>
      )}
    </svg>
  )
}

// Double the apparent size of the selected block at each level. The
// surrounding lines give the eye a reference during a multi-level zoom.
function CodeContext({ level, levels, width }: { level: number; levels: number; width: number }) {
  return Array.from({ length: levels - 1 }, (_, i) => {
    const scale = 2 ** (level - i - 1)
    if (scale > 2 || scale < 0.04) return null
    return (
      <g key={i} transform={`scale(${scale})`}>
        <rect x={-width / 2} y="-69" width={width} height="138" fill="var(--map-label, #101824)" />
        <rect
          x={-width / 4 - 2}
          y="-36.5"
          width={width / 2 + 4}
          height="73"
          fill="var(--selection-bg, #193933)"
          stroke="var(--selection, #5cd7b6)"
          rx="3"
        />
        {[-57, -45, 45, 57].map((y, j) => (
          <g key={y} transform={`translate(${-width * (j % 2 ? 0.34 : 0.41)},${y})`}>
            <rect
              width={width * 0.11}
              height="5"
              rx="2"
              fill={j % 2 ? 'var(--info, #6797c9)' : 'var(--syntax-keyword, #b197da)'}
            />
            <rect
              x={width * 0.13}
              width={width * (0.19 + 0.035 * ((i + j) % 4))}
              height="5"
              rx="2"
              fill="var(--detail, #596b81)"
            />
            <rect
              x={width * 0.47}
              width={width * 0.12}
              height="5"
              rx="2"
              fill="var(--syntax-string, #688e7c)"
            />
          </g>
        ))}
        <path
          d={`M${-width * 0.33} -28v56h${width * 0.05}`}
          fill="none"
          stroke="var(--rim, #3e5369)"
          strokeWidth="2"
        />
      </g>
    )
  })
}

export function TimingPreview({
  timing,
  reduced,
  levels,
}: {
  timing: JourneyTiming
  reduced: boolean
  levels: number
}) {
  const [running, setRunning] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const { phases, duration } = useMemo(() => previewMove(timing, levels), [timing, levels])
  const previous = useRef(phases)
  useLayoutEffect(() => {
    const old = previous.current
    previous.current = phases
    setElapsed((time) => {
      const current = phaseAt(old, time)
      if (!current || !time) return 0
      let start = 0
      for (const part of phases) {
        if (part.kind === current.phase.kind) return start + part.ms * current.progress
        start += part.ms
      }
      return 0
    })
  }, [phases])
  const done = elapsed >= duration
  useEffect(() => {
    if (!running) return
    if (done) {
      setRunning(false)
      return
    }
    let last = performance.now()
    let id = 0
    function tick(now: number) {
      const delta = Math.max(0, now - last)
      last = now
      setElapsed((t) => Math.min(duration, t + delta))
      id = requestAnimationFrame(tick)
    }
    function hide() {
      if (document.hidden) setRunning(false)
    }
    document.addEventListener('visibilitychange', hide)
    id = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(id)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [running, done, duration])
  const current = phaseAt(phases, elapsed)
  const idle = !elapsed && !running
  const key = idle ? 'zoomOut' : (current?.phase.kind ?? 'read')
  const progress = idle ? 0 : (current?.progress ?? 1)
  const isZoom = key === 'zoomOut' || key === 'zoomIn'
  const u = reduced ? Number(progress >= 0.5) : isZoom ? progress : smooth(progress)
  const level = levels * (key === 'zoomOut' ? 1 - u : key === 'zoomIn' ? u : key === 'read' ? 1 : 0)
  const pan =
    key === 'zoomOut' || key === 'source'
      ? 0
      : key === 'panOut'
        ? u / 2
        : key === 'connection'
          ? 0.5
          : key === 'panIn'
            ? 0.5 + u / 2
            : 1
  const Icon = running ? Pause : done ? RotateCcw : Play
  return (
    <div className="timing-preview">
      <SampleMap
        pan={pan}
        level={level}
        levels={levels}
        connection={key === 'connection' ? u : undefined}
        highlight={timing.hold > 0}
      />
      <div className="timing-play">
        <button
          className="btn primary"
          type="button"
          onClick={() => {
            if (done) setElapsed(0)
            setRunning(!running)
          }}
        >
          <Icon size={14} aria-hidden="true" />
          {running ? 'Pause' : done ? 'Replay' : elapsed ? 'Resume' : 'Play preview'}
        </button>
        <span aria-live="polite">
          {done ? 'At inventory.py' : elapsed === 0 ? 'checkout.py → inventory.py' : labels[key]}
        </span>
        <small>
          {(elapsed / 1000).toFixed(1)} / {(duration / 1000).toFixed(1)} s
        </small>
      </div>
      <div className="timing-progress" aria-hidden="true">
        <div style={{ width: (100 * elapsed) / duration + '%' }} />
      </div>
    </div>
  )
}
