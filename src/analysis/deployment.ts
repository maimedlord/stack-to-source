import { ancestors, fileID, type Hop, type Model, type Proof } from '../model'
import type { Endpoint } from './http'
import { describeTarget, loopback, type ProxyMatch } from './nginx'
import { starts } from './systemd'
import { serviceKey, composeID, type ComposeProjects } from './compose'

type Launch = {
  unit: string
  root?: string
  app?: string
  port?: string
  aliases: string[]
  refs: [Proof, ...Proof[]]
}
const top = (model: Model, id: string) =>
  ancestors(model, id)
    .find((x) => x.kind === 'service')
    ?.id.slice(4)
type Resolution = {
  hops: Hop[]
  notes?: string[]
  gaps: string[]
  endpoint?: Endpoint
  missingHandler?: boolean
  review?: Proof[]
}

// systemd is evidence about who starts the process, not a network intermediary.
export class Deployments {
  private units: Launch[] = []
  private services = new Map<string, string>()
  constructor(
    model: Model,
    private compose: ComposeProjects,
  ) {
    for (const item of model.items.values())
      if (item.kind === 'service' && item.port) this.services.set(item.id.slice(4), item.port)
    const entries = new Map<string, string>()
    for (const link of model.links) {
      if (link.label === 'ExecStart' && link.kind === 'configured' && link.evidence)
        entries.set(link.evidence.file + '\0' + link.evidence.line, link.to)
    }
    const seen = new Map<string, Set<string>>()
    for (const [file, text] of model.files) {
      if (!/\.service$/i.test(file)) continue
      const name = file
        .split('/')
        .at(-1)!
        .replace(/\.service$/i, '')
        .toLowerCase()
      // A CLI config can also be present inside the selected repository.
      if (!seen.has(name)) seen.set(name, new Set())
      if (seen.get(name)!.has(text)) continue
      seen.get(name)!.add(text)
      for (const { app, port, refs } of starts(file, text)) {
        const id = entries.get(file + '\0' + refs[0].line)
        const root = id ? model.items.get(id)?.file : undefined
        const aliases = [name, top(model, fileID(file)), id && top(model, id)].filter(
          (s): s is string => !!s,
        )
        this.units.push({ unit: file, root, app, port, aliases, refs })
      }
    }
  }
  resolve(model: Model, proxy: ProxyMatch, targets: Endpoint[], port?: string, scope = ''): Resolution {
    const hops: Hop[] = []
    const notes: string[] = []
    const gaps: string[] = proxy.gap ? [proxy.gap] : []
    const stop = (why?: string, review?: Proof[]) => {
      if (why) gaps.push(why)
      return { hops, gaps, review: review?.slice(0, 8) }
    }
    const commandRefs = (units: Launch[]) =>
      units
        .slice(0, 4)
        .flatMap((u) => u.refs.map((p) => ({ ...p, label: 'Candidate ' + p.label.toLowerCase() })))
    const routeRefs = (routes: Endpoint[]) =>
      routes.slice(0, 8).map((e) => ({ file: e.file, line: e.route.line, label: 'Candidate route' }))
    const chosen = proxy.target
    const host = chosen?.host
    const address = chosen && describeTarget(chosen)
    const [first, ...extra] = proxy.refs
    if (first)
      hops.push({
        kind: 'proxy',
        node: fileID(first.file),
        title: proxy.framework || 'Nginx',
        detail: proxy.framework
          ? proxy.blocked
            ? 'The rewrite destination is unresolved.'
            : 'Rewrites the request to ' + proxy.url + '. The deployed host is unverified.'
          : address
            ? 'Forwards ' + proxy.url + ' to ' + address + '.'
            : 'The location matches, but its destination is unresolved.',
        proof: [first, ...extra],
      })
    if (proxy.blocked) return stop(undefined, proxy.review)
    const named = host && !loopback(host) ? serviceKey(scope, host) : undefined
    const binding = chosen ? chosen.port : port
    const linked = (unit: Launch, route: Endpoint) =>
      unit.root === route.root && (!unit.app || !route.app || unit.app === route.app)
    const units = this.units.filter(
      (u) => this.compose.project(u.unit) === scope || u.unit.startsWith('attached/'),
    )
    const candidates = units.filter((unit) => {
      if (binding && unit.port && binding !== unit.port) return false
      if (named) return unit.aliases.includes(named)
      if (binding && unit.port) return unit.port === binding
      if (chosen) return false
      return targets.some((route) => linked(unit, route))
    })
    let matches = targets
    const services = this.compose.services.filter((s) => this.compose.project(s.first.path) === scope)
    const key = (service: (typeof services)[number]) => serviceKey(scope, service.first.name)
    const published =
      !chosen && port
        ? services.filter((s) => s.definitions.some((c) => c.ports.some((p) => p.published === port)))
        : []
    if (candidates.length > 1)
      return stop(
        'Several service units could start this backend. No unit was selected.',
        commandRefs(candidates),
      )
    const unit = candidates[0]
    if (unit) {
      if (!unit.root)
        return stop(
          'The systemd entry point could not be resolved to an imported file.',
          commandRefs([unit]),
        )
      if (binding && unit.port !== binding)
        notes.push('The startup command does not confirm the target port.')
      else if (chosen && !binding)
        notes.push('The upstream does not specify a port. Only the service name matches.')
      hops.push({
        kind: 'service',
        node: fileID(unit.unit),
        title: unit.unit.split('/').at(-1)!,
        detail:
          'Starts ' +
          unit.root +
          (unit.app ? ' (' + unit.app + ')' : '') +
          (unit.port ? ' on port ' + unit.port : '') +
          '.',
        proof: unit.refs,
      })
      matches = targets.filter((e) => linked(unit, e))
      if (targets.length && !matches.length)
        return stop(
          'The route is not registered by the application in this startup command.',
          routeRefs(targets),
        )
    } else {
      const conflict = units.filter(
        (u) =>
          binding &&
          u.port &&
          binding !== u.port &&
          (named ? u.aliases.includes(named) : targets.some((e) => linked(u, e))),
      )
      if (conflict.length)
        return stop('The target port conflicts with the service startup command.', commandRefs(conflict))
      if (named) {
        const configured = services.find((s) => key(s) === named)
        if (
          binding &&
          this.services.has(named) &&
          this.services.get(named) !== binding &&
          !configured?.definitions.some((c) => c.ports.some((p) => p.target === binding))
        )
          return stop('The target port conflicts with the configured service.')
        matches = targets.filter((e) => top(model, fileID(e.root)) === named)
        if (!matches.length && targets.length)
          return stop('The upstream name could not be tied to the route target application.')
      } else if (chosen) {
        const ports = [...this.services].filter(
          ([id, p]) =>
            p === binding && (id.slice(0, id.lastIndexOf('/') + 1) || '') === (scope ? scope + '/' : ''),
        )
        if (ports.length !== 1) return stop('No single local service matches the upstream port.')
        matches = matches.filter((e) => top(model, fileID(e.root)) === ports[0][0])
      } else if (published.length) {
        if (published.length !== 1) return stop('Several Compose services publish this port.')
        matches = targets.filter((e) => top(model, fileID(e.root)) === key(published[0]))
        if (targets.length && !matches.length)
          return stop('The published port belongs to a different Compose service.')
      }
      const selected =
        matches.length === 1
          ? services.find((s) => key(s) === top(model, fileID(matches[0].root)))
          : undefined
      if (selected && (chosen || published.length)) {
        const context = selected.definitions.find(
          (c) => c.dir && matches[0].root.startsWith(c.dir + '/'),
        )
        if (context) {
          const refs: [Proof, ...Proof[]] = [
            { file: context.path, line: context.line, label: 'Compose service' },
          ]
          if (context.contextLine && context.contextLine !== context.line)
            refs.push({ file: context.path, line: context.contextLine, label: 'Service build context' })
          const mapping = selected.definitions
            .flatMap((c) => c.ports.map((p) => ({ ...p, file: c.path })))
            .find((p) => (chosen ? binding && p.target === binding : p.published === port))
          if (mapping)
            refs.push({
              file: mapping.file,
              line: mapping.line,
              label: chosen ? 'Service port' : 'Published port',
            })
          hops.push({
            kind: 'service',
            node: composeID(context),
            title: context.name,
            proof: refs,
            detail:
              'Compose builds this service from ' +
              context.dir +
              '.' +
              (mapping?.published
                ? ' Port ' + mapping.published + ' maps to ' + mapping.target + '.'
                : ''),
          })
          notes.push(
            'The Compose service and build context are declared. The running deployment is unverified.',
          )
        }
      }
    }
    if (!matches.length)
      return {
        ...stop('No matching HTTP handler was found for the forwarded method and path.'),
        missingHandler: !targets.length,
      }
    if (matches.length !== 1)
      return stop('Several route declarations match. The handler is ambiguous.', routeRefs(matches))
    return { hops, notes, gaps, endpoint: matches[0] }
  }
}
