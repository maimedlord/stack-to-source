import { useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Search as SearchIcon,
  Star,
  ArrowUpRight,
  BookOpen,
  Boxes,
  Layers,
} from 'lucide-react'
import { github } from './client'
import type { Repo, Results, Search } from './shared'
import { describeError } from '../engine/client'

export const emptySearch: Search = {
  keywords: '',
  topic: '',
  language: '',
  sort: 'stars',
  stars: 0,
  page: 1,
}
export type Browsing = { query: Search; submitted?: Search; result?: Results }
const picks = [
  { label: 'Web apps', topic: 'full-stack', Icon: Layers },
  { label: 'Developer tools', topic: 'developer-tools', Icon: Boxes },
  { label: 'Learning projects', topic: 'tutorial', Icon: BookOpen },
]
const languages = [
  'TypeScript',
  'JavaScript',
  'Python',
  'Go',
  'Java',
  'Rust',
  'Ruby',
  'C#',
  'C++',
  'PHP',
  'Kotlin',
  'Swift',
  'C',
  'HTML',
  'Vue',
]
export function About({ project: p }: { project: Repo }) {
  return (
    <div className="gh-about">
      <div>
        <strong>{p.repo}</strong>
        {p.archived && <small>Archived</small>}
        <span className="grow" />
        <span className="gh-stars">
          <Star size={13} />
          {p.stars.toLocaleString()}
        </span>
      </div>
      <p>{p.description || 'No description provided.'}</p>
      <div className="gh-meta">
        {p.language && <span className="gh-language">{p.language}</span>}
        {p.updated && <span>Updated {p.updated.slice(0, 10)}</span>}
        {p.topics.slice(0, 2).map((t) => (
          <span className="gh-tag" key={t}>
            {t}
          </span>
        ))}
      </div>
    </div>
  )
}
export function Browse({
  view,
  set,
  choose,
  signal,
}: {
  view: Browsing
  set: (v: Browsing) => void
  choose: (repo: string) => void
  signal: AbortSignal
}) {
  const { query: q, submitted, result } = view
  const [loading, busy] = useState(false)
  const [error, report] = useState('')
  function patch(values: Partial<Search>) {
    set({ ...view, query: { ...q, ...values, page: 1 } })
  }
  async function search(query: Search) {
    busy(true)
    report('')
    try {
      const next = await github<Results>('search', query, signal)
      if (!signal.aborted) set({ query, submitted: query, result: next })
    } catch (e) {
      if (!signal.aborted) report(describeError(e))
    } finally {
      busy(false)
    }
  }
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void search({ ...q, page: 1 })
        }}
      >
        <fieldset disabled={loading} className="gh-query">
          <div className="gh-entry">
            <div className="gh-input">
              <SearchIcon size={17} />
              <input
                type="search"
                value={q.keywords}
                maxLength={180}
                placeholder="Search public repositories"
                aria-label="Keywords"
                onChange={(e) => patch({ keywords: e.target.value })}
              />
            </div>
            <button className="btn primary" type="submit">
              {loading ? 'Searching…' : 'Search'}
            </button>
          </div>
          <div className="gh-filters">
            <label>
              Language
              <input
                list="gh-languages"
                placeholder="Any"
                maxLength={60}
                value={q.language}
                onChange={(e) => patch({ language: e.target.value })}
              />
            </label>
            <datalist id="gh-languages">
              {languages.map((v) => (
                <option value={v} key={v} />
              ))}
            </datalist>
            <label>
              Topic
              <input
                placeholder="e.g. fastapi"
                maxLength={50}
                value={q.topic}
                onChange={(e) => patch({ topic: e.target.value.trim().replace(/^#/, '') })}
              />
            </label>
            <label>
              Minimum stars
              <input
                type="number"
                min="0"
                max="10000000"
                placeholder="Any"
                value={q.stars || ''}
                onChange={(e) => patch({ stars: Number(e.target.value) })}
              />
            </label>
            <label>
              Sort by
              <select value={q.sort} onChange={(e) => patch({ sort: e.target.value as Search['sort'] })}>
                <option value="stars">Most stars</option>
                <option value="match">Best match</option>
                <option value="updated">Recently updated</option>
              </select>
            </label>
          </div>
        </fieldset>
      </form>
      {error && (
        <div className="gh-alert" role="alert">
          {error}
        </div>
      )}
      {result && submitted ? (
        <div className="gh-results" aria-busy={loading}>
          <div className="gh-row">
            <span role="status">
              {result.total.toLocaleString()} {result.total === 1 ? 'repository' : 'repositories'}
              {result.incomplete ? ' · Partial results' : ''}
            </span>
            <span className="grow" />
            <button
              className="text-btn"
              disabled={loading}
              onClick={() => {
                report('')
                set({ query: emptySearch })
              }}
            >
              Clear search
            </button>
          </div>
          {!result.rows.length && (
            <div className="gh-empty">
              No matching repositories. Try fewer filters or a broader keyword.
            </div>
          )}
          {result.rows.map((row) => (
            <button
              className="gh-result"
              key={row.repo}
              disabled={loading}
              onClick={() => choose(row.repo)}
              aria-label={'Preview ' + row.repo}
            >
              <About project={row} />
              <ChevronRight size={17} />
            </button>
          ))}
          {(submitted.page > 1 || result.more) && (
            <div className="gh-row gh-pages">
              <button
                className="btn"
                disabled={loading || submitted.page === 1}
                onClick={() => void search({ ...submitted, page: submitted.page - 1 })}
              >
                <ChevronLeft size={14} />
                Previous
              </button>
              <span>Page {submitted.page}</span>
              <button
                className="btn"
                disabled={loading || !result.more}
                onClick={() => void search({ ...submitted, page: submitted.page + 1 })}
              >
                Next
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="gh-explore">
          <div className="section-label">Explore by topic</div>
          {picks.map(({ label, Icon, topic }) => (
            <button
              disabled={loading}
              key={topic}
              onClick={() => void search({ ...emptySearch, topic })}
            >
              <Icon size={17} />
              {label}
              <ArrowUpRight size={14} />
            </button>
          ))}
          <p>
            Search with no filters to see popular repositories. Only submitted terms and filters go to
            GitHub.
          </p>
        </div>
      )}
    </>
  )
}
