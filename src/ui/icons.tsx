import type { CSSProperties } from 'react'
import {
  Box,
  Braces,
  File,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  FunctionSquare,
  Globe2,
  ListTree,
  Network,
  Server,
  Settings2,
  Table2,
  Waypoints,
  ShoppingCart,
  Search,
  UserRound,
  CircleDashed,
  CodeXml,
  Database,
  MessagesSquare,
  Workflow,
  BookOpen,
  SquareTerminal,
  Layers,
} from 'lucide-react'
import {
  siNginx,
  siReact,
  siPostgresql,
  siFastapi,
  siRedis,
  siPython,
  siTypescript,
  siJavascript,
  siDocker,
  siRust,
  siGo,
  siHtml5,
  siCss,
  siVuedotjs,
} from 'simple-icons'
import { type Item, type Role, type Pathway } from '../model'
import { isColor, roles } from './appearance'

export const colors = Object.fromEntries(
  roles.map((role) => [role, 'var(--role-' + role + ')']),
) as Record<Role, string>
export const accent = (role: Role) => ({ '--accent': colors[role] }) as CSSProperties
function Mark({ data, size, color }: { data: { path: string }; size: number; color: string }) {
  return (
    <svg
      className="brand-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={color}
    >
      <path d={data.path} />
    </svg>
  )
}
function Python({ size }: { size: number }) {
  const [a, b] = siPython.path.split(/(?=M)/)
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24">
      <path fill="var(--icon-sky, #62aaf4)" d={a} />
      <path fill="var(--icon-yellow, #f6cb57)" d={b} />
    </svg>
  )
}
export function NodeIcon({
  item,
  size = 16,
  open = false,
  example = false,
}: {
  item: Item
  size?: number
  open?: boolean
  example?: boolean
}) {
  const color = colors[item.role]
  const props = { size, strokeWidth: 1.7, 'aria-hidden': true } as const
  if (item.kind === 'system' || item.kind === 'group') return <Layers {...props} />
  if (item.kind === 'service') {
    const mark = (
      { gateway: siNginx, web: siReact, api: siFastapi, postgres: siPostgresql, redis: siRedis } as const
    )[item.role as 'gateway']
    if (mark && (example || /nginx|redis|postgres|react|fastapi/i.test(item.name + ' ' + item.info)))
      return <Mark data={mark} color={color} size={size} />
    const Icon = {
      web: Globe2,
      api: Server,
      gateway: Network,
      postgres: Database,
      redis: Database,
      queue: MessagesSquare,
      worker: Workflow,
      config: Settings2,
      normal: Box,
    }[item.role]
    return <Icon {...props} color={color} />
  }
  if (item.kind === 'folder') {
    const Icon = open ? FolderOpen : Folder
    return (
      <Icon
        {...props}
        color={item.role === 'normal' ? 'var(--hop-normal, #9cb6d5)' : color}
        fill="currentColor"
        fillOpacity={0.08}
      />
    )
  }
  if (item.kind === 'symbol') {
    const Icon =
      item.symbolType === 'table' || item.symbolType === 'view'
        ? Table2
        : item.symbolType === 'section'
          ? ListTree
          : item.symbolType === 'class'
            ? Box
            : item.symbolType === 'route'
              ? Waypoints
              : FunctionSquare
    return (
      <Icon
        {...props}
        color={item.symbolType === 'table' ? colors.postgres : 'var(--syntax-keyword, #bba2fb)'}
      />
    )
  }
  const lang = item.lang
  if (lang === 'Python') return <Python size={size} />
  if (lang === 'TSX' || lang === 'JSX')
    return <Mark data={siReact} color="var(--hop-web, #62c8ed)" size={size} />
  if (lang === 'TypeScript')
    return <Mark data={siTypescript} color="var(--icon-sky, #6ca9f9)" size={size} />
  if (lang === 'JavaScript')
    return <Mark data={siJavascript} color="var(--icon-yellow, #f4d467)" size={size} />
  if (lang === 'Go') return <Mark data={siGo} color="var(--icon-sky, #63cbf5)" size={size} />
  if (lang === 'Rust') return <Mark data={siRust} color="var(--icon-orange, #dfa883)" size={size} />
  if (lang === 'HTML') return <Mark data={siHtml5} color="var(--icon-orange, #fd9a77)" size={size} />
  if (lang === 'CSS') return <Mark data={siCss} color="var(--icon-indigo, #96a5fc)" size={size} />
  if (lang === 'Vue') return <Mark data={siVuedotjs} color="var(--icon-green, #78dcba)" size={size} />
  if (/Dockerfile|compose/i.test(item.name))
    return <Mark data={siDocker} color="var(--icon-sky, #61abe9)" size={size} />
  if (lang === 'SQL') return <Database {...props} color={colors.postgres} />
  if (lang === 'Markdown') return <BookOpen {...props} color="var(--icon-sky, #96b7fa)" />
  if (lang === 'JSON' || lang === 'TOML' || lang === 'YAML')
    return <Braces {...props} color="var(--icon-yellow, #f2bf60)" />
  if (lang === 'Shell' || lang === 'systemd')
    return <SquareTerminal {...props} color="var(--detail, #9eabc0)" />
  if (lang === 'Config' || lang === 'Nginx') return <Settings2 {...props} color={color} />
  if (lang === 'Text') return <FileText {...props} />
  if (lang === 'XML') return <CodeXml {...props} />
  if (!lang) return <File {...props} />
  return <FileCode2 {...props} color="var(--detail, #9fb1cc)" />
}
export function PathIcon({ path, size = 16 }: { path: Pathway; size?: number }) {
  const Icon =
    path.icon === 'cart'
      ? ShoppingCart
      : path.icon === 'search'
        ? Search
        : path.icon === 'user'
          ? UserRound
          : path.icon === 'none'
            ? CircleDashed
            : Waypoints
  const fallback = isColor(path.color) ? path.color : '#65e2bb'
  const ink = path.icon === 'search' ? 'info' : path.icon === 'user' ? 'syntax-keyword' : 'path-icon'
  return <Icon size={size} color={'var(--' + ink + ', ' + fallback + ')'} strokeWidth={1.8} />
}
