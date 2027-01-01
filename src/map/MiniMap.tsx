import { useRef, type PointerEvent } from 'react'
import { colors } from '../ui/icons'
import type { Controller } from './useCamera'
import { type Scene, world, clamp } from './layout'

export function MiniMap({ scene, camera }: { scene: Scene; camera: Controller }) {
  const { view: v, size: s } = camera
  const { w, h } = scene.root.box
  const a = world(v, { x: 0, y: 0 }),
    b = world(v, { x: s.w, y: s.h })
  const x = clamp(a.x, -54, w + 54),
    y = clamp(a.y, -48, h + 48)
  const rw = clamp(b.x, -54, w + 54) - x,
    rh = clamp(b.y, -48, h + 48) - y
  const drag = useRef(false)
  function move(e: PointerEvent<SVGSVGElement>) {
    const inverse = e.currentTarget.getScreenCTM()?.inverse()
    if (!inverse) return
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse)
    camera.moveTo({ x: clamp(p.x, 0, w), y: clamp(p.y, 0, h) }, true)
  }
  return (
    <div className="minimap panel" data-hud="">
      <svg
        viewBox={`-80 -73 ${w + 160} ${h + 146}`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = true
          move(e)
        }}
        onPointerMove={(e) => {
          if (drag.current) move(e)
        }}
        onPointerUp={() => (drag.current = false)}
        onPointerCancel={() => (drag.current = false)}
        aria-label="Minimap"
      >
        {scene.root.children.slice(0, 500).map((tile) => {
          const it = scene.model.items.get(tile.id)!
          const fill = colors[it.role]
          return (
            <g key={tile.id}>
              <rect
                x={tile.box.x}
                y={tile.box.y}
                width={tile.box.w}
                height={tile.box.h}
                rx="18"
                fill={fill}
                fillOpacity={0.26}
                stroke={fill}
                strokeOpacity={0.76}
                strokeWidth={5}
              />
              {tile.children.slice(0, 14).map((c) => (
                <rect
                  key={c.id}
                  x={c.box.x}
                  y={c.box.y}
                  width={c.box.w}
                  height={c.box.h}
                  rx="5"
                  fill={colors[scene.model.items.get(c.id)!.role]}
                  opacity=".38"
                />
              ))}
            </g>
          )
        })}
        <rect
          x={x}
          y={y}
          width={Math.max(30, rw)}
          height={Math.max(30, rh)}
          rx="15"
          fill="var(--selection, #96f5d9)"
          fillOpacity=".04"
          stroke="var(--selection, #a4b3c2)"
          strokeOpacity=".83"
          strokeWidth="9"
        />
      </svg>
    </div>
  )
}
