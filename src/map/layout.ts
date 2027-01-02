import { type Model, type Item, type Role, serviceID, fileID, folderID } from '../model'

export type Point = { x: number; y: number }
export type Size = { w: number; h: number }
export type Rect = Size & Point
export type Camera = Point & { z: number }
export type Tile = {
  id: string
  box: Rect
  header: number
  gap: number
  children: Tile[]
  depth: number
}
export type Scene = { root: Tile; tiles: Map<string, Tile>; model: Model }
export const middle = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
export const transform = (r: Rect, v: Camera): Rect => ({
  x: r.x * v.z + v.x,
  y: r.y * v.z + v.y,
  w: r.w * v.z,
  h: r.h * v.z,
})
export const overlaps = (r: Rect, s: Size, pad = 0) =>
  r.x + r.w >= -pad && r.y + r.h >= -pad && r.x <= s.w + pad && r.y <= s.h + pad
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))
export const at = (v: Camera, p: Point, z: number): Camera => ({
  x: p.x - ((p.x - v.x) * z) / v.z,
  y: p.y - ((p.y - v.y) * z) / v.z,
  z,
})
export const world = (v: Camera, p: Point): Point => ({ x: (p.x - v.x) / v.z, y: (p.y - v.y) / v.z })
export const centerView = (p: Point, z: number, s: Size): Camera => ({
  x: s.w / 2 - p.x * z,
  y: s.h / 2 - p.y * z,
  z,
})
export function fit(box: Rect, size: Size, padX = 40, padY = 75): Camera {
  const z = Math.max(
    0.0001,
    Math.min(Math.max(100, size.w - 2 * padX) / box.w, Math.max(120, size.h - 2 * padY) / box.h),
  )
  return centerView(middle(box), z, size)
}
export function home(scene: Scene, s: Size) {
  const camera = fit(scene.root.box, s, Math.min(54, s.w * 0.048), Math.min(98, s.h * 0.138))
  if (!scene.model.sample && s.w > 540) camera.y -= Math.min(16, Math.max(0, s.h * 0.138 - 60))
  return camera
}

const samples: Partial<Record<Role, Rect>> = {
  gateway: { x: 0, y: 17, w: 270, h: 146 },
  web: { x: 0, y: 252, w: 270, h: 318 },
  api: { x: 390, y: 0, w: 340, h: 570 },
  postgres: { x: 850, y: 34, w: 270, h: 294 },
  redis: { x: 850, y: 401, w: 270, h: 146 },
}
const portraitSamples: Partial<Record<Role, Rect>> = {
  gateway: { x: 0, y: 61, w: 270, h: 146 },
  web: { x: 352, y: 0, w: 270, h: 280 },
  api: { x: 0, y: 376, w: 622, h: 274 },
  postgres: { x: 0, y: 746, w: 270, h: 294 },
  redis: { x: 352, y: 797, w: 270, h: 146 },
}
function row(parent: Rect, x: number, y: number, h: number): Rect {
  return { x: parent.x + x, y: parent.y + y, w: parent.w - 2 * x, h }
}
function partBox(parent: Item, child: Item, b: Rect, i: number): Rect | undefined {
  if (parent.kind === 'system') return (b.h > b.w ? portraitSamples : samples)[child.role]
  if (parent.kind === 'service') {
    if (parent.id === serviceID('api') && b.w > 600) {
      if (i < 2) return { x: b.x + 15 + i * 302, y: b.y + 73, w: 290, h: 131 }
      return { x: b.x + 15 + (i - 2) * 201, y: b.y + 216, w: 190, h: 43 }
    }
    if (parent.id === serviceID('web') && b.h < 300)
      return i === 0 ? row(b, 15, 74, 101) : row(b, 15, 185, 82)
    if (parent.id === serviceID('web')) return i === 0 ? row(b, 15, 75, 122) : row(b, 15, 207, 96)
    if (parent.id === serviceID('postgres'))
      return child.name === 'schema.sql' ? row(b, 15, 76, 144) : row(b, 15, 230, 48)
    if (parent.id === serviceID('api'))
      return i < 2 ? row(b, 16, 78 + i * 158, 146) : row(b, 16, 394 + (i - 2) * 55, 46)
    return row(b, 15, 77, 52)
  }
  if (parent.kind === 'folder') {
    const start = parent.role === 'web' ? 33 : 36
    const rh = (b.h - start - 6) / parent.children.length
    return row(b, 7, start + i * rh, rh - 1)
  }
}
// A deterministic, recursive weighted split gives every source a permanent address.
// Semantic changes are all in the renderer. Layout never depends on the camera.
function partition(nodes: Item[], box: Rect, pad: number): Map<string, Rect> {
  const out = new Map<string, Rect>()
  if (
    nodes.length >= 6 &&
    (nodes.every((n) => n.kind === 'group') || nodes.every((n) => n.kind === 'file'))
  ) {
    const aspect = nodes[0].kind === 'group' ? 2.45 : 4.9
    const cols = clamp(Math.round(Math.sqrt((nodes.length * box.w) / box.h / aspect)), 1, nodes.length)
    const rows = Math.ceil(nodes.length / cols)
    const gap = Math.min(pad, (box.w / cols) * 0.13, (box.h / rows) * 0.14)
    const w = (box.w - (cols - 1) * gap) / cols,
      h = (box.h - (rows - 1) * gap) / rows
    nodes.forEach((node, i) =>
      out.set(node.id, {
        x: box.x + (w + gap) * (i % cols),
        y: box.y + (h + gap) * Math.floor(i / cols),
        w,
        h,
      }),
    )
    return out
  }
  const weight = (node: Item) =>
    Math.pow(Math.max(1, node.count), 0.76) *
    (node.kind === 'service' ? 1.75 : node.kind === 'folder' ? 1.3 : 1)
  function split(group: Item[], area: Rect) {
    if (!group.length) return
    if (group.length === 1) {
      out.set(group[0].id, area)
      return
    }
    const sum = group.reduce((n, d) => n + weight(d), 0)
    let k = 1,
      left = weight(group[0])
    while (
      k < group.length - 1 &&
      Math.abs(sum / 2 - left) > Math.abs(sum / 2 - left - weight(group[k]))
    )
      left += weight(group[k++])
    const allFiles = group.every((n) => n.kind === 'file')
    const alongX = area.w / area.h > (allFiles ? (area.w < 450 ? 6 : 3.25) : 1.53)
    const len = alongX ? area.w : area.h,
      gap = Math.min(pad, len * 0.09)
    const a = ((len - gap) * left) / sum
    const first = { ...area },
      second = { ...area }
    if (alongX) {
      first.w = a
      second.x += a + gap
      second.w -= a + gap
    } else {
      first.h = a
      second.y += a + gap
      second.h -= a + gap
    }
    split(group.slice(0, k), first)
    split(group.slice(k), second)
  }
  split(nodes, box)
  return out
}

// Place common deployment roles in flow order when the inputs warrant it.
// Unknown layouts still use the weighted recursive partition, including loose files.
function serviceSlots(nodes: Item[], box: Rect) {
  const slots = new Map<string, Rect>()
  const top = nodes.filter((n) => n.kind === 'service' && n.role !== 'config')
  const rest = nodes.filter((n) => !top.includes(n))
  if (top.length < 2 || top.length > 10 || rest.length > 6 || rest.some((n) => n.count > 4)) return slots
  const columns = [
    top.filter((it) => it.role === 'gateway' || it.role === 'web'),
    top.filter((it) => it.role === 'api' || it.role === 'worker' || it.role === 'normal'),
    top.filter((it) => it.role === 'postgres' || it.role === 'redis' || it.role === 'queue'),
  ].filter((a) => a.length)
  if (columns.length < 2) return slots
  const gutter = columns.length === 3 ? 108 : 135
  const freeW = box.w - (columns.length - 1) * gutter
  const freeH = box.h - (rest.length ? 135 : 0)
  const units = columns.map((list) => (list.some((it) => it.role === 'api') ? 1.24 : 1))
  const total = units.reduce((a, b) => a + b, 0)
  let x = 0
  columns.forEach((list, i) => {
    const w = (freeW * units[i]) / total
    const dy = list.length > 2 ? 42 : 88
    const available = freeH - dy * (list.length - 1)
    const weights = list.map((it) => Math.max(1, Math.sqrt(it.count)))
    const sum = weights.reduce((a, b) => a + b, 0)
    const heights = weights.map((weight, j) => {
      const h = (available * weight) / sum
      return Math.min(h, Math.max(182, Math.min(freeH, list[j].count * 67 + 115)))
    })
    const extra = (available - heights.reduce((a, b) => a + b, 0)) / (list.length + 1)
    let y = extra
    list.forEach((it, j) => {
      slots.set(it.id, { x, y, w, h: heights[j] })
      y += heights[j] + dy + extra
    })
    x += w + gutter
  })
  for (const [k, v] of partition(rest, { x: 0, y: freeH + 44, w: box.w, h: 91 }, 25)) slots.set(k, v)
  return slots
}

function stackFiles(children: Item[], area: Rect, pad: number) {
  const rects = new Map<string, Rect>()
  const units = children.map((child) =>
    child.kind === 'folder'
      ? clamp(1 + child.children.length * 0.72, 1.8, 5)
      : child.lang === 'SQL' && child.children.length > 0 && children.length <= 3
        ? 2.8
        : 1,
  )
  const sum = units.reduce((a, b) => a + b, 0)
  const net = area.h - pad * (units.length - 1)
  let y = area.y
  children.forEach((it, i) => {
    const h = (net * units[i]) / sum
    rects.set(it.id, { ...area, y, h })
    y += h + pad
  })
  return rects
}

export function createScene(model: Model, portrait = false): Scene {
  const tiles = new Map<string, Tile>()
  const special =
    model.sample &&
    model.items.get(model.root)!.children.length === 5 &&
    model.items.get(serviceID('api'))?.children.length === 5 &&
    model.items.get(serviceID('web'))?.children.length === 2 &&
    model.items.has(folderID('api/routes')) &&
    model.items.has(fileID('postgres/schema.sql')) &&
    model.files.size === 18
  function layout(item: Item, b: Rect, depth: number): Tile {
    const example = !!special
    const units = Math.min(b.w / 285, b.h / 210)
    const isService = item.kind === 'service'
    const inset = item.kind === 'system' ? 0 : example ? (item.kind === 'service' ? 15 : 7) : units * 13
    const header =
      item.kind === 'system'
        ? 0
        : example
          ? item.kind === 'service'
            ? 74
            : item.kind === 'folder'
              ? 33
              : 0
          : Math.min(
              b.h * (isService ? 0.49 : 0.38),
              isService
                ? Math.min(b.w * 0.27, Math.max(units * 68, Math.min(b.w * 0.22, b.h * 0.44)))
                : units * 35,
            )
    const tile: Tile = { id: item.id, box: b, header, gap: inset, children: [], depth }
    tiles.set(item.id, tile)
    if (item.kind === 'file' || !item.children.length) return tile
    const children = item.children.map((k) => model.items.get(k)!)
    const area = { x: b.x + inset, y: b.y + header, w: b.w - 2 * inset, h: b.h - header - inset }
    const pad = item.kind === 'system' ? Math.min(76, 280 / Math.sqrt(children.length)) : units * 9
    const slots = item.kind === 'system' && !special ? serviceSlots(children, area) : undefined
    const stack =
      isService &&
      children.length < 10 &&
      area.w / area.h < 2.2 &&
      (children.length <= 4 || area.w / area.h < 1)
    const rects = slots?.size
      ? slots
      : stack
        ? stackFiles(children, area, Math.min(pad, (area.h * 0.11) / children.length))
        : partition(children, area, pad)
    tile.children = children.map((child, i) => {
      const rect = (example ? partBox(item, child, b, i) : undefined) || rects.get(child.id)!
      return layout(child, rect, depth + 1)
    })
    return tile
  }
  const root = layout(
    model.items.get(model.root)!,
    special && portrait
      ? { x: 0, y: 0, w: 622, h: 1040 }
      : { x: 0, y: 0, w: 1120, h: special ? 570 : 620 },
    0,
  )
  return { root, tiles, model }
}

// A line always belongs to one block, even if the file has no parsed symbols.
export type CodeBlock = {
  start: number
  end: number
  name: string
  symbol?: string
  width: number
  index: number
}
export type CodeSheet = {
  blocks: CodeBlock[]
  columns: number
  rows: number
  lines: string[]
  maxLines: number
  maxChars: number
}
const cache = new WeakMap<Item, CodeSheet>()
// Fix the geometry from line metadata before any source page arrives. A
// streamed file uses one bounded excerpt so huge line counts never allocate
// a correspondingly huge array or alter the camera during a guided zoom.
export function paged(model: Model, file: Item) {
  const row = model.index?.get(file.id)
  return !!row && (row.bytes > 256 * 1024 || (row.lines ?? 0) > 6000)
}
export function sheet(model: Model, file: Item, box: Rect) {
  let old = cache.get(file)
  if (old) return old
  const record = model.index?.get(file.id)
  const streamed = paged(model, file)
  const lines: string[] = record
    ? Array(streamed ? 20 : Math.max(1, record.lines ?? 1)).fill('')
    : (model.files.get(file.file!) || '').split('\n')
  if (!record && lines.at(-1) === '' && lines.length > 1) lines.pop()
  const symbols = streamed ? [] : file.children.map((i) => model.items.get(i)!)
  const parts: CodeBlock[] = []
  const breaks = new Map(
    symbols.filter((s) => s.span && s.span.start <= lines.length).map((s) => [s.span!.start, s]),
  )
  const aim = streamed ? 20 : clamp(Math.round(Math.sqrt((lines.length * 32 * box.h) / box.w)), 10, 42)
  let start = file.span?.start ?? 1
  const limit = Math.min(file.span?.end ?? lines.length, lines.length)
  if (start > limit) start = 1
  while (start <= limit) {
    let end = Math.min(start + aim - 1, limit)
    const current = breaks.get(start)
    if (current && current.span!.end - start < aim * 1.35) end = Math.min(current.span!.end, limit)
    if (!current || end < limit) {
      for (let s = start + 2; s <= end; s++) {
        if (
          breaks.has(s) &&
          (s - start >= aim * 0.32 ||
            (!current && start === 1) ||
            breaks.get(s)?.symbolType === 'function')
        ) {
          end = s - 1
          break
        }
      }
    }
    while (!record && end < limit && end < start + aim * 1.5 && !lines[end].trim()) end++
    if (limit - end < 3 && !breaks.has(end + 1)) end = limit
    const owner = current || symbols.findLast((s) => s.span!.start <= start && s.span!.end >= start)
    const width = record
      ? 84
      : lines.slice(start - 1, end).reduce((n, l) => Math.max(n, Math.min(145, l.length)), 24)
    parts.push({
      start,
      end,
      name: owner?.name || (start === 1 ? 'Source' : 'Line ' + start),
      symbol: owner?.id,
      width,
      index: parts.length,
    })
    start = end + 1
  }
  const maxLines = parts.reduce((n, p) => Math.max(n, p.end - p.start + 1), 1)
  const maxChars = parts.reduce((n, p) => Math.max(n, p.width), 32)
  const idealAspect = (maxChars * 0.57 + 7) / (maxLines * 1.55 + 3.5)
  const columns = clamp(
    Math.round(Math.sqrt((parts.length * box.w) / (box.h * idealAspect))),
    1,
    parts.length,
  )
  old = { blocks: parts, rows: Math.ceil(parts.length / columns), columns, lines, maxLines, maxChars }
  cache.set(file, old)
  return old
}
export function blockRect(box: Rect, content: CodeSheet, index: number): Rect {
  const h = (box.h * 0.85) / content.rows,
    w = (box.w * 0.974) / content.columns
  return {
    x: box.x + box.w * 0.013 + (index % content.columns) * w,
    y: box.y + box.h * 0.128 + Math.floor(index / content.columns) * h,
    w,
    h,
  }
}
export function bounds(scene: Scene, id: string, line?: number) {
  const it = scene.model.items.get(id)
  if (!it) return scene.root.box
  if ((it.kind === 'symbol' || line) && it.file) {
    const file = it.kind === 'file' ? it : scene.model.items.get(fileID(it.file))
    const tile = file && scene.tiles.get(file.id)
    if (tile && file) {
      const s = sheet(scene.model, file, tile.box)
      const ln = line ?? it.span?.start ?? 1
      const part = s.blocks.find((b) => b.start <= ln && b.end >= ln) ?? s.blocks[0]
      return blockRect(tile.box, s, part.index)
    }
  }
  return scene.tiles.get(id)?.box || scene.root.box
}
export function readingScale(block: CodeBlock, box: Rect, s: Size) {
  const n = block.end - block.start + 1
  const font = clamp(
    Math.min((s.h * 0.65 - 36) / n / 1.53, (s.w * 0.88 - 24) / (block.width * 0.61 + 5)),
    10.5,
    17,
  )
  return Math.max((n * font * 1.53 + 44) / box.h, (font * (block.width * 0.61 + 6) + 32) / box.w)
}

export function focus(scene: Scene, id: string, s: Size, line?: number) {
  if (id === scene.root.id) return home(scene, s)
  const item = scene.model.items.get(id)!
  const box = bounds(scene, id, line)
  if ((item.kind === 'file' || item.kind === 'symbol' || line) && item.file) {
    const file = item.kind === 'file' ? item : scene.model.items.get(fileID(item.file))!
    const rect = scene.tiles.get(file.id)!.box
    const content = sheet(scene.model, file, rect)
    const n = paged(scene.model, file) ? 1 : (line ?? item.span?.start ?? 1)
    const target = content.blocks.find((b) => b.start <= n && b.end >= n) ?? content.blocks[0]
    const part = blockRect(rect, content, target.index)
    const nominal = fit(box, s, Math.min(90, s.w * 0.085), Math.min(105, s.h * 0.13)).z
    const z = Math.max(nominal, readingScale(target, part, s), 132 / rect.h, 385 / rect.w)
    if (item.kind === 'file' && !line && z <= nominal * 1.04) return centerView(middle(rect), nominal, s)
    const p = middle(part)
    if (part.h * z > s.h * 0.78)
      p.y = part.y + ((n - target.start + 0.5) / (target.end - target.start + 1)) * part.h
    return centerView(p, z, s)
  }
  return fit(box, s, clamp(s.w * 0.085, 24, 120), clamp(s.h * 0.137, 76, 142))
}
