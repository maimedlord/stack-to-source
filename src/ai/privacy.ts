import { protectedPath } from '../engine/options'

export function sensitive(path: string) {
  path = path.replaceAll('\\', '/')
  return (
    protectedPath(path) ||
    /(?:^|\/)(?:\.git[^/]*|\.env[^/]*|\.npmrc|\.yarnrc.*|\.netrc|kubeconfig|[^/]*(?:password|auth[-_.]?token|keyring|service[-_]?account|api[-_.]?key|access[-_.]?key)[^/]*|[^/]*(?:\.p8|\.ppk|\.asc|\.gpg|\.sqlite3?|\.db|\.log|\.crt|\.der|\.ovpn|\.kdbx|\.mobileprovision))$/i.test(
      path,
    )
  )
}
const hidden = '[redacted]'
export function redact(value: string): string {
  return value
    .replace(/[A-Za-z0-9_+/=-]{64,}/g, hidden)
    .replace(
      /-----BEGIN [^-\n]{0,90}(?:PRIVATE KEY|CERTIFICATE)-----[\s\S]*?(?:-----END [^-\n]{1,90}-----|$)/gi,
      hidden,
    )
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/(?:[a-z][\w+.-]*:\/\/)[^/\s"'<>]+@/gi, hidden + '@')
    .replace(/\b(?:bearer|basic)\s+[^\s"'\x60,;)}]+/gi, hidden)
    .replace(
      /\b(?:sk-(?:proj-|ant-)?[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{10,}|github_pat_[a-z0-9_]{8,}|AKIA[A-Z0-9]{16}|AIza[\w-]{24,}|xox[a-z]-[\w-]{10,}|eyJ[\w-]{8,}\.[\w-]{6,}\.[\w-]{5,})\b/gi,
      hidden,
    )
    .replace(
      /["']?[\w.-]{0,100}(?:api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|passwd|password|secret|token|credential|authorization|cookie|connection[-_ ]?string|database[-_ ]?url|dsn)[\w.-]{0,100}["']?\s*(?:[=:]|=>)\s*.*/gi,
      hidden,
    )
    .replace(/(?:[a-z]:[\\/]users[\\/]|\/(?:home|users)\/)[^\/\\\s]+/gi, hidden)
    .replace(/\b[A-Za-z0-9_+/=-]{48,}\b/g, hidden)
}
export function clean(value: string, limit = 200) {
  return redact(value).replace(/\s+/g, ' ').trim().slice(0, limit)
}
export function snippet(text: string, line: number, start = 1) {
  if (text.includes('-----END ') || text.includes('-----BEGIN ')) return ''
  const lines = text.split('\n'),
    offset = line - start
  if (offset < 0 || offset >= lines.length) return ''
  const first = Math.max(offset - 2, 0)
  return lines
    .slice(first, offset + 3)
    .map((l, i) => first + start + i + ' ' + redact(l.slice(0, 1024)).trimEnd().slice(0, 135))
    .join('\n')
    .slice(0, 580)
}
