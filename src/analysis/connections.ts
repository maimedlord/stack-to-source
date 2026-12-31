import { type Link, type Model, type Proof, type Site } from '../model'

type BoundClient = { refs: Proof[]; line: number }
export type Bindings = Map<string, BoundClient | null>
const assigned = (line: string) =>
  line.match(/^\s*(?:(?:const|let|var)\s+)?([\w$]+)\s*=(?!=)/)?.[1] ||
  line.match(/^\s*(?:async\s+)?with\b.*\bas\s+(\w+)\s*:/)?.[1]

// A handler may open both a primary and an audit database. Only attach a
// connection to the SQL receiver we can follow through assignments and calls.
export class Connections {
  private addresses = new Map<string, Proof[][]>()
  private files = new Map<string, string[]>()
  constructor(private model: Model) {}
  private source({ file, line }: Site) {
    if (!this.files.has(file)) this.files.set(file, this.model.files.get(file)!.split('\n'))
    return this.files.get(file)![line - 1] || ''
  }
  record(owner: string, site: Site, config: Proof[]) {
    const line = this.source(site)
    if (
      !/\b(?:connect|create_pool|create_engine|createConnection|createPool|Pool|Client|Connection)\s*\(/i.test(
        line,
      )
    )
      return
    if (!this.addresses.has(owner)) this.addresses.set(owner, [])
    this.addresses.get(owner)!.push([{ ...site, label: 'Database address' }, ...config])
  }
  local(id: string, links: Link[], incoming: Bindings) {
    const scope = new Map(incoming)
    const add = (site: Site, refs: Proof[]) => {
      const name = assigned(this.source(site))
      if (name) scope.set(name, scope.has(name) ? null : { refs, line: site.line })
    }
    for (const refs of this.addresses.get(id) || []) add(refs[0], refs)
    for (const via of links) {
      const sources = this.addresses.get(via.to)
      if (sources?.length !== 1 || !via.evidence) continue
      const refs = sources[0]
      if (!/^\s*return\b/.test(this.source(refs[0]))) continue
      add(via.evidence, [
        { ...via.evidence, label: 'Connection helper call' },
        ...(via.supporting || []).map((p) => ({ ...p, label: 'Connection helper import' })),
        ...refs,
      ])
    }
    return scope
  }
  forQuery(bindings: Bindings, executor: string, line: number) {
    const client = bindings.get(executor.split('.')[0])
    return client && client.line <= line ? client.refs : []
  }
  forward(bindings: Bindings, link: Link): Bindings {
    const passed: Bindings = new Map()
    const target = this.model.items.get(link.to)
    const call = link.evidence
    if (!bindings.size || !target?.file || !target.span || !call) return passed
    const declaration = this.source({ file: target.file, line: target.span.start })
    const params = declaration.match(/\(([^()]*)\)/)?.[1].split(',')
    const args = this.source(call)
      .match(/\(([^()]*)\)/)?.[1]
      .split(',')
    if (!params || !args) return passed
    for (const [i, arg] of args.entries()) {
      const client = bindings.get(arg.trim())
      const name = params[i]?.match(/^\s*([\w$]+)(?:\s*:|\s*$)/)?.[1]
      if (name && client && client.line <= call.line) passed.set(name, { line: 0, refs: client.refs })
    }
    return passed
  }
}
