import { usePage } from '../engine/context'
import { useMemo, type ReactNode, type CSSProperties } from 'react'
import { ArrowUpRight, Maximize2 } from 'lucide-react'
import { type Item, type Model, type Link, contains, ancestors } from '../model'
import { NodeIcon, accent } from '../ui/icons'
import { CodeLine } from '../ui/Source'
import {
  type Rect,
  type Scene,
  type Tile,
  type Camera,
  type Size,
  transform,
  overlaps,
  clamp,
  paged,
  sheet,
  blockRect,
} from './layout'

type Props = {
  scene: Scene
  view: Camera
  size: Size
  selected?: string
  emphasis?: Set<string>
  related: Set<string>
  openSource: (id: string) => void
  focusedLine?: { id: string; n: number }
  fileHold?: string
}
const pos = (r: Rect) => ({ left: r.x, top: r.y, width: r.w, height: r.h })
export function isOpen(tile: Tile, r: Rect, model: Model) {
  if (tile.depth === 0) return true
  if (!tile.children.length) return false
  const it = model.items.get(tile.id)!
  const header = (tile.header * r.w) / tile.box.w
  if (it.kind === 'group' && r.w * r.h < tile.children.length * 1100) return false
  if (it.kind === 'service') return r.w >= 131 && r.h > 70 && header >= 36
  return r.w > 95 && r.h > 54 && header >= 15
}

function SourceFace({ item, box, props }: { item: Item; box: Rect; props: Props }) {
  const { scene, view, size, selected, emphasis, focusedLine } = props
  const model = scene.model
  const tile = scene.tiles.get(item.id)!
  const data = sheet(model, item, tile.box)
  const entry = model.index?.get(item.id)
  const streamed = paged(model, item)
  const target =
    focusedLine?.id === item.id
      ? focusedLine.n
      : selected
        ? model.items.get(selected)?.span?.start
        : undefined
  const state = usePage(entry, streamed && target && entry?.lines ? { line: target } : {})
  const page = state?.page
  const text = page?.text ?? model.files.get(item.file!) ?? ''
  const tokenFile = useMemo(() => (entry ? { ...item } : item), [item, entry, page])
  const offset = streamed ? Math.max(0, (page?.first ?? 1) - 1, (target ?? 1) - 1) : 0
  const skipped = streamed ? offset - Math.max(0, (page?.first ?? 1) - 1) : 0
  const content = useMemo(
    () => (page ? text.split('\n', streamed ? skipped + 20 : undefined).slice(skipped) : data.lines),
    [page, text, streamed, skipped, data],
  )
  const visibleHeader = clamp(box.h * 0.11, 17, 40)
  return (
    <>
      <div
        className="source-bar"
        style={{
          height: visibleHeader,
          left: clamp(10, -box.x + 14, Math.max(10, box.w - 240)),
          top: clamp(0, -box.y + 4, Math.max(0, box.h - visibleHeader - 1)),
          maxWidth: Math.min(box.w - 15, size.w - 24),
        }}
      >
        <NodeIcon item={item} size={16} />
        <b>{item.name}</b>
        <span>
          {item.span
            ? 'L' + item.span.start + '–' + item.span.end
            : (entry?.lines ?? data.lines.length) + ' lines'}
        </span>
        <button
          data-hud=""
          aria-label={'Read ' + item.name}
          title="Open source"
          onClick={() => props.openSource(item.id)}
        >
          Read <ArrowUpRight size={13} />
        </button>
      </div>
      {entry && !page ? (
        <div className="eng-tile-hint">
          {state?.error ||
            (!entry.included || ['binary', 'unavailable', 'changed', 'oversized'].includes(entry.state)
              ? entry.state
              : 'Reading…')}
        </div>
      ) : (
        data.blocks.map((b) => {
          const r = transform(blockRect(tile.box, data, b.index), view)
          if (!overlaps(r, size) || r.h < 6 || r.w < 9) return null
          const onLine = focusedLine?.id === item.id ? focusedLine.n : undefined
          const chosen = selected && model.items.get(selected)
          const chosenSymbol =
            chosen && chosen.kind === 'symbol' && chosen.file === item.file ? chosen : undefined
          const highlight = chosenSymbol?.span
          const active =
            (!!b.symbol && (selected === b.symbol || emphasis?.has(b.symbol))) ||
            (!!highlight && highlight.start <= b.end && highlight.end >= b.start) ||
            (onLine !== undefined && b.start <= onLine && b.end >= onLine)
          const style: CSSProperties = {
            left: r.x - box.x,
            top: r.y - box.y,
            width: r.w - 3,
            height: r.h - 3,
          }
          const count = b.end - b.start + 1
          const titleH = clamp(r.h * 0.15, 14, 29)
          const font = clamp(
            Math.min((r.h - titleH - 9) / ((count + 0.28) * 1.53), (r.w - 26) / (b.width * 0.625 + 6)),
            1.25,
            29,
          )
          const lineHeight = font * 1.53
          const scale = font >= 6
          const symbol = b.symbol ? model.items.get(b.symbol) : undefined
          // Keep the text inside its fixed tile and inside the visible part of a very wide file.
          // A pan can still expose the full line when it is wider than the viewport.
          const visibleLeft = Math.max(0, -r.x),
            visibleRight = Math.min(r.w, size.w - r.x)
          const codeW = Math.min(r.w - 3, font * (b.width * 0.61 + 6) + 18)
          const codeH = count * lineHeight + titleH + 7
          const left = clamp((visibleLeft + visibleRight - codeW) / 2, 0, Math.max(0, r.w - 3 - codeW))
          const inset = clamp(-r.y + Math.max(14, size.h * 0.1), 0, Math.max(0, r.h - codeH - 4))
          const firstLine = Math.max(
            b.start,
            b.start + Math.floor((-r.y - inset - titleH) / lineHeight) - 2,
          )
          const lastLine = Math.min(b.end, b.start + Math.ceil((size.h - r.y - inset) / lineHeight) + 2)
          const headerPos = clamp(visibleLeft + 9, 0, Math.max(0, r.w - 200))
          return (
            <div
              key={b.index}
              data-node={b.symbol || item.id}
              data-code-start={b.start}
              className={'code-piece' + (active ? ' emphasized' : '')}
              style={style}
            >
              {r.h >= 34 && r.w >= 80 && (
                <div
                  className="piece-title"
                  style={{
                    height: titleH,
                    fontSize: clamp(r.w / 18, 8, 12),
                    marginLeft: headerPos,
                    marginTop: inset,
                    width: Math.min(r.w - headerPos - 3, Math.max(170, visibleRight - headerPos - 4)),
                  }}
                >
                  {symbol && <NodeIcon item={symbol} size={clamp(titleH * 0.57, 10, 15)} />}
                  <b>{b.name}</b>
                  {r.w > 155 && (
                    <span>
                      L{b.start + offset}–{b.end + offset}
                    </span>
                  )}
                </div>
              )}
              {r.h > 25 && (
                <div
                  className="code-lines"
                  style={{
                    fontSize: font,
                    lineHeight: lineHeight + 'px',
                    marginLeft: left,
                    paddingTop: Math.max(0, firstLine - b.start) * lineHeight,
                  }}
                >
                  {content.slice(firstLine - 1, lastLine).map((l, j) => {
                    const n = firstLine + j + offset
                    const highlight = onLine === n || chosenSymbol?.span?.start === n
                    return (
                      <div
                        key={n}
                        data-line={n}
                        className={'mini-line' + (highlight ? ' highlight-line' : '')}
                        style={{ height: lineHeight }}
                      >
                        {scale ? (
                          <>
                            <span>{n}</span>
                            <code>
                              {streamed ? (
                                l.slice(0, 500)
                              ) : (
                                <CodeLine file={tokenFile} text={text} n={n} />
                              )}
                            </code>
                          </>
                        ) : (
                          <i
                            style={{
                              marginLeft: (2 + Math.max(0, l.search(/\S/))) * font * 0.55,
                              width: Math.max(0, l.trim().length) * font * 0.55,
                              height: Math.max(1, font * 0.54),
                            }}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })
      )}
    </>
  )
}
function TableFace({ item, props, box }: { item: Item; props: Props; box: Rect }) {
  const scale = clamp(box.w / 240, 0.72, 1.4)
  return (
    <>
      <div className="group-face" style={{ height: '26%', fontSize: clamp(13.4 * scale, 11.8, 16) }}>
        <NodeIcon item={item} size={16 * scale} />
        <b>{item.name}</b>
        <small>{item.children.length}</small>
      </div>
      <div className="tables">
        {item.children.map((k) => {
          const child = props.scene.model.items.get(k)!
          return (
            <div
              key={k}
              data-node={k}
              role="button"
              tabIndex={0}
              className={'table-face' + (props.selected === k || props.emphasis?.has(k) ? ' on' : '')}
              style={{ fontSize: clamp(12.8 * scale, 11, 16) }}
            >
              <NodeIcon item={child} size={14 * scale} />
              <span>{child.name}</span>
            </div>
          )
        })}
      </div>
    </>
  )
}
function Face({
  tile,
  props,
  item,
  box,
  open,
}: {
  tile: Tile
  props: Props
  item: Item
  box: Rect
  open: boolean
}) {
  const { model } = props.scene
  const service = item.kind === 'service',
    group = item.kind === 'folder' || item.kind === 'group'
  const header = open ? tile.header * props.view.z : box.h
  const scale = clamp(Math.min(box.w / 248, header / (service ? 68 : 33)), 0.66, 1.39)
  const withCode =
    item.kind === 'file' && box.h >= 100 && box.w >= 285 && !(item.lang === 'SQL' && box.w < 365)
  if (withCode) return <SourceFace item={item} props={props} box={box} />
  if (
    item.kind === 'file' &&
    item.lang === 'SQL' &&
    item.children.length > 0 &&
    item.children.length <= 4 &&
    box.h > 90 &&
    box.w > 150 &&
    box.h > item.children.length * 25
  )
    return <TableFace item={item} props={props} box={box} />
  if (box.h < 12 || box.w < 30) return null
  const x = clamp(-box.x + 10, 0, Math.max(0, box.w - 240))
  const y = clamp(-box.y + 4, 0, Math.max(0, header - 42))
  const headerWidth = Math.min(box.w - x, Math.max(280, props.size.w - 25))
  if (service) {
    if (box.w < 145 && !open)
      return (
        <div className="tiny-service" style={{ height: header }}>
          {header > 42 && (
            <NodeIcon item={item} example={model.sample} size={clamp(header * 0.32, 14, 24)} />
          )}
          <b style={{ fontSize: clamp(box.w / 8, 8, 12.5) }}>{item.name}</b>
        </div>
      )
    const large = box.w >= 166 && header >= 45
    const roomy = box.w > 201
    const mark = clamp(scale * 38, 26, 54)
    return (
      <div
        className="service-face"
        style={{
          left: x,
          top: y,
          height: Math.min(header - y, 105),
          width: headerWidth,
          paddingInline: clamp(16 * scale, 8, 24),
          gap: clamp(11 * scale, 7, 14),
        }}
      >
        {box.w > 49 && header > 24 && (
          <span className="brand-badge" style={{ width: mark, height: mark, borderRadius: mark * 0.26 }}>
            <NodeIcon item={item} example={model.sample} size={mark * 0.61} />
          </span>
        )}
        <div className="service-copy">
          <strong style={{ fontSize: clamp(16.5 * scale, 12.5, 23) }}>{item.name}</strong>
          {large && (
            <span style={{ fontSize: clamp(12.2 * scale, 10.3, 15) }}>
              {item.info === item.name
                ? item.count + (item.count === 1 ? ' file' : ' files')
                : item.info}
            </span>
          )}
        </div>
        {item.port && (roomy || (box.w > 175 && item.name.length < 9)) && (
          <div className="port" style={{ fontSize: clamp(11.5 * scale, 10, 13) }}>
            :{item.port}
          </div>
        )}
      </div>
    )
  }
  const symbols = item.children.map((k) => model.items.get(k)!)
  const preview = !group && !model.sample && !!item.file && box.h > 97 && box.w >= 128
  const chips = !group && !preview && box.h >= 72 && box.w >= 265 && symbols.length > 0
  const isTop = tile.depth <= 2
  const fontSize = clamp(
    (isTop || group ? 13.3 : 12.7) * (0.34 + 0.66 * scale),
    Math.min(11.6, header * 0.65),
    Math.min(18, header * 0.67),
  )
  const glyph = clamp(fontSize * 1.22, 10, 21)
  const innerPadding = group || isTop ? clamp(12 * scale, 6, 20) : clamp(8 * scale, 5, 16)
  return (
    <>
      <div
        className={group ? 'group-face' : 'file-face'}
        style={{
          height: Math.min(header - y, chips || preview ? 37 : 74),
          width: headerWidth,
          left: x,
          top: y,
          fontSize,
          paddingInline: innerPadding,
          gap: glyph * 0.55,
        }}
      >
        {box.w > 42 && <NodeIcon item={item} size={glyph} open={open} />}
        <b>{item.kind === 'group' && box.w < 195 ? item.name.split(' ').at(-1) : item.name}</b>
        {group && box.w > (item.kind === 'group' ? 230 : 120) && <small>{item.count}</small>}
        {!group && box.w > 185 && box.h > 19 && <Maximize2 className="node-zoom" size={13} />}
      </div>
      {preview && <FilePreview item={item} model={model} box={box} />}
      {chips && (
        <div className="symbol-strip" style={{ left: x + innerPadding }}>
          {symbols.slice(0, 8).map((s) => (
            <span
              key={s.id}
              data-node={s.id}
              className={props.emphasis?.has(s.id) || props.selected === s.id ? 'on' : ''}
            >
              <NodeIcon item={s} size={13} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </>
  )
}
function FilePreview({ item, model, box }: { item: Item; model: Model; box: Rect }) {
  const raw = (model.files.get(item.file!) || '').split('\n')
  const lines = item.span ? raw.slice(item.span.start - 1, item.span.end) : raw
  const n = Math.floor((box.h - 70) / 4.5)
  return (
    <div className="file-preview">
      <span>
        {item.lang} · {lines.length} lines
      </span>
      {lines.slice(0, n).map((line, i) => (
        <i
          key={i}
          style={{
            width: Math.min(98, line.trim().length * 1.24) + '%',
            marginLeft: Math.max(0, line.search(/\S/)) * 1.3 + '%',
          }}
        />
      ))}
    </div>
  )
}
export function Nodes(props: Props) {
  const { scene, view, size, selected, emphasis } = props,
    model = scene.model
  const nodes: ReactNode[] = []
  const trail = props.fileHold ? new Set(ancestors(model, props.fileHold).map((a) => a.id)) : undefined
  function emit(tile: Tile) {
    const b = transform(tile.box, view)
    if (!overlaps(b, size, 4) || b.w < 4 || b.h < 3) return
    const item = model.items.get(tile.id)!
    const held = props.fileHold === tile.id
    const open = isOpen(tile, b, model) || (!!tile.children.length && !!trail?.has(tile.id))
    const isSource =
      item.kind === 'file' && b.h >= 100 && b.w >= 285 && !(item.lang === 'SQL' && b.w < 365)
    const isTable = item.lang === 'SQL' && b.h > 85
    const isFrame = item.kind !== 'file' || tile.depth < 3 || b.h > 58 || isTable
    const on = trail ? held : selected === item.id || !!emphasis?.has(item.id)
    const related = props.related.has(item.id)
    const cls = [
      'node',
      item.kind,
      isFrame ? 'framed' : 'flat',
      open ? 'opened' : '',
      isSource ? 'with-source' : '',
      on ? 'on' : '',
      related ? 'related' : '',
      emphasis && !trail && !on ? 'muted' : '',
      held ? 'file-hold' : '',
      model.sample ? 'demo-item' : '',
    ].join(' ')
    const normalRadius = clamp(
      Math.min(b.h / 5, b.w / 18),
      2,
      item.kind === 'service' ? 16 : item.kind === 'folder' ? 11 : 9,
    )
    const style = { ...pos(b), ...accent(item.role), borderRadius: normalRadius } as CSSProperties
    nodes.push(
      <div
        key={item.id}
        data-node={item.id}
        data-kind={item.kind}
        className={cls}
        aria-label={item.name}
        tabIndex={b.w > 68 && b.h > 22 && b.x >= 0 && b.y >= 0 ? 0 : -1}
        role="button"
        style={style}
      >
        {held ? (
          <div className="held-file">
            <NodeIcon item={item} size={16} />
            <b>{item.name}</b>
          </div>
        ) : (
          <Face tile={tile} item={item} box={b} props={props} open={open} />
        )}
      </div>,
    )
    if (open) tile.children.forEach(emit)
  }
  scene.root.children.forEach(emit)
  return <>{nodes}</>
}
export function relationTargets(model: Model, selected: string | undefined, links: Link[]) {
  const ids = new Set<string>()
  if (selected)
    for (const l of links) {
      if (contains(model, selected, l.from)) ids.add(l.to)
      else if (contains(model, selected, l.to)) ids.add(l.from)
    }
  return ids
}
