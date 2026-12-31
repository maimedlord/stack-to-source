import { type Proof } from '../model'

export type Start = {
  command: string
  cwd?: string
  port?: string
  app?: string
  refs: [Proof, ...Proof[]]
}

// Follow unit-file continuations only. Shell expressions and environment
// substitutions remain opaque. No executable is opened or started.
export function starts(file: string, text: string): Start[] {
  const lines = text.split('\n')
  const commands: Start[] = []
  let section = '',
    cwd: string | undefined,
    work = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (line.startsWith('[')) section = line
    if (section && section !== '[Service]') continue
    const dir = line.match(/^WorkingDirectory\s*=\s*-?["']?([^"']+?)["']?\s*$/)
    if (dir) {
      cwd = dir[1]
      work = i + 1
      continue
    }
    const exec = line.match(/^ExecStart\s*=\s*(.*)$/)
    if (!exec) continue
    if (!exec[1]) {
      commands.length = 0
      continue
    }
    let command = exec[1]
    const refs: Start['refs'] = [{ file, line: i + 1, label: 'Startup command' }]
    while (command.endsWith('\\') && i + 1 < lines.length) {
      const fragment = lines[++i].trim()
      if (!fragment || /^[;#]/.test(fragment)) continue
      refs.push({ file, line: i + 1, label: 'Startup arguments' })
      command = command.slice(0, -1) + ' ' + fragment
    }
    const app = command.match(/(?:^|\s|["'])(?:[\w.]+):([a-z_]\w*)\b/i)?.[1]
    const port = command.match(
      /(?:^|\s)(?:--port|--bind|-b)(?:=|\s+)["']?(?:(?:[\w.-]+|\[::1\])?:)?(\d{1,5})(?=["'\s]|$)/,
    )?.[1]
    commands.push({ command, app, port, refs })
  }
  for (const start of commands) {
    start.cwd = cwd
    if (work) start.refs.push({ file, line: work, label: 'Working directory' })
  }
  return commands
}
