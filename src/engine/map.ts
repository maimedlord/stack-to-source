import {
  basename,
  fileID,
  folderID,
  rootID,
  symbolID,
  type Item,
  type Link,
  type Model,
  type Role,
} from '../model'
import type { MapData, ViewOptions } from './types'

// A map is a projection over one bounded page. It deliberately contains no
// source text. Only visible readers and upcoming journey steps request pages.
export function projectMap(title: string, page: MapData, options: ViewOptions): Model {
  const items = new Map<string, Item>()
  const entries = new Map<number, Item>()
  const definitions = new Map<string, string>()
  const links: Link[] = []
  const model: Model = {
    title,
    items,
    links,
    index: new Map(),
    root: rootID,
    files: new Map(),
    sample: false,
    paths: [],
    journeys: page.journey ? [page.journey] : [],
    warnings: [],
  }
  const root: Item = {
    id: rootID,
    parent: null,
    count: 0,
    name: title,
    info: 'Repository index',
    kind: 'system',
    role: 'normal',
    children: [],
  }
  items.set(rootID, root)
  function add(parent: Item, item: Item) {
    const previous = items.get(item.id)
    if (previous) return previous
    items.set(item.id, item)
    parent.children.push(item.id)
    return item
  }
  const grouped = !!(page.journey || options.file || options.service || options.anchors)
  for (const entry of [...page.rows, ...(page.previews || [])]) {
    let parent = entries.get(entry.parent) ?? root
    const member = entry.member
    const role: Role = member?.role || parent.role
    if (grouped) {
      const folders = entry.path.split('/').slice(0, -1)
      if (member) {
        parent = add(root, {
          id: member.service,
          parent: rootID,
          name: member.name,
          role,
          kind: 'service',
          count: 0,
          port: member.port,
          info: member.name,
          children: [],
        })
      }
      let prefix = ''
      for (const name of folders) {
        prefix = prefix ? prefix + '/' + name : name
        if (parent.kind === 'service' && parent.name === name) continue
        parent = add(parent, {
          id: folderID((member?.service || '') + '/' + prefix),
          name,
          parent: parent.id,
          count: 0,
          role,
          kind: 'folder',
          info: prefix,
          children: [],
        })
      }
    }
    const dir = entry.kind === 'dir'
    const item = add(parent, {
      id: dir ? folderID(entry.path) : fileID(entry.path),
      parent: parent.id,
      name: basename(entry.path),
      children: [],
      kind: dir ? (member ? 'service' : 'folder') : 'file',
      count: dir ? entry.total : 1,
      role,
      port: dir ? member?.port : undefined,
      info: dir ? entry.path : entry.included ? entry.lang || entry.state : entry.state,
      file: dir ? undefined : entry.path,
      lang: dir ? undefined : entry.lang || 'Text',
    })
    if (grouped || parent === root)
      for (
        let group: Item | undefined = parent;
        group;
        group = group.parent ? items.get(group.parent) : undefined
      )
        group.count += item.count
    model.index!.set(item.id, entry)
    entries.set(entry.id, item)
  }
  for (const d of page.symbols) {
    const parent = entries.get(d.file)
    if (!parent?.file) continue
    const id = symbolID(parent.file, d.name) + ':' + d.line
    add(parent, {
      id,
      name: d.name,
      kind: 'symbol',
      role: parent.role,
      info: d.kind,
      lang: parent.lang,
      parent: parent.id,
      children: [],
      count: 0,
      symbolType: d.kind,
      file: parent.file,
      span: { start: d.line, end: d.stop },
    })
    definitions.set([d.file, d.line].join('/'), id)
  }
  for (const edge of page.edges) {
    const a = entries.get(edge.src),
      b = entries.get(edge.dst)
    if (!a || !b) continue
    const from = definitions.get(edge.src + '/' + edge.srcLine) || a.id
    const to = definitions.get(edge.dst + '/' + edge.dstLine) || b.id
    if (from === to) continue
    const evidence = entries.get(edge.proof ?? edge.src)?.file
    links.push({
      from,
      to,
      kind: edge.kind,
      label: edge.name || edge.kind,
      weight: edge.weight,
      evidence: edge.line && evidence ? { file: evidence, line: edge.line } : undefined,
    })
  }
  return model
}
