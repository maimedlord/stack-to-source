import { siGithub } from 'simple-icons'
import { ArrowUpRight } from 'lucide-react'
import { useEngine } from '../engine/context'
import { githubLink } from './shared'

export function GitHubMark({ size = 19 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d={siGithub.path} />
    </svg>
  )
}
export function EvidenceLink({ path, line }: { path?: string; line?: number }) {
  const snapshot = useEngine()?.client.config.snapshot?.saved
  if (!snapshot) return null
  const link = githubLink(snapshot, path, line)
  if (!link) return null
  const target = path ? path + (line ? ' at line ' + line : '') : snapshot.repo
  return (
    <a
      className="gh-evidence"
      target="_blank"
      rel="noopener noreferrer"
      href={link}
      title={target + ' · ' + snapshot.sha}
      aria-label={'View on GitHub · ' + target}
    >
      <GitHubMark size={13} />
      {path ? 'View on GitHub' : snapshot.repo + ' · ' + snapshot.sha.slice(0, 8)}
      <ArrowUpRight size={12} />
    </a>
  )
}
