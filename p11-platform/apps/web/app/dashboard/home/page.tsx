'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, RefreshCw, Search } from 'lucide-react'
import { useAccountActor } from '@/components/layout/AccountPreferences'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { completedPeriod, reportHref } from '@/utils/analytics/reporting-period'
import {
  change,
  costPerLead,
  coverageLabel,
  goalLabel,
  money,
  portfolioDate,
  rankTasks,
  recentPortfolio,
  type CommunityRow as Row,
  type PortfolioSummary as Summary,
} from '@/utils/portfolio/attention'
import { portfolioLink, SourceList, WorkQueue } from './queue'
import { usePortfolioSession } from './portfolio-session'

type SortKey = 'name' | 'leads' | 'change' | 'spend' | 'cpl' | 'ai'
type Filter = 'all' | 'no-leads' | 'falling' | 'no-data'
type View = 'queue' | 'table' | 'usage'
type Preferences = {
  view: View
  filter: Filter
  query: string
  taskKind: string
  selected: string
  sort: SortKey
  descending: boolean
  later: string[]
  deferred: boolean
}
const initial: Preferences = {
  view: 'queue',
  filter: 'all',
  query: '',
  taskKind: 'all',
  selected: '',
  sort: 'name',
  descending: false,
  later: [],
  deferred: false,
}
const matches: Record<Filter, (row: Row) => boolean> = {
  all: () => true,
  'no-leads': (row) => row.leads === 0,
  falling: (row) => (change(row) ?? 0) < 0,
  'no-data': (row) => row.coverage !== 'observed',
}
const labels: Record<Filter, string> = {
  all: 'All',
  'no-leads': 'No leads',
  falling: 'Leads down',
  'no-data': 'Check coverage',
}
const number = (v: number | null) => (v == null ? '—' : v.toLocaleString())
const dollars = (v: number | null) => (v === null ? '—' : money.format(v))
const fields = {
  name: 'Community',
  leads: 'New leads',
  change: 'vs prior 30 days',
  spend: 'Ad spend',
  cpl: 'Spend / lead',
  ai: 'Tokens',
}
function stored(key: string): Preferences {
  try {
    const prefs = JSON.parse(sessionStorage.getItem(key) || 'null')
    if (
      prefs &&
      Object.hasOwn(matches, prefs.filter) &&
      Object.hasOwn(fields, prefs.sort) &&
      ['queue', 'table', 'usage'].includes(prefs.view) &&
      Array.isArray(prefs.later) &&
      typeof prefs.query === 'string'
    )
      return { ...initial, ...prefs }
  } catch {
    /* Local storage is optional */
  }
  return initial
}

export default function PortfolioHomePage() {
  const { currentProperty, properties, hasLoadedProperties, loadError } = usePropertyContext()
  const [recent, remember] = usePortfolioSession()
  const actor = useAccountActor()
  const [key] = useState(() => 'p11.portfolio.v2.' + actor + '.' + new Date().toISOString().slice(0, 10))
  const [prefs, setPrefs] = useState(() => stored(key))
  const update = (patch: Partial<Preferences>) =>
    setPrefs((previous) => {
      return { ...previous, ...patch }
    })
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(prefs))
    } catch {
      /* Retain in memory only. */
    }
  }, [prefs, key])
  const { query, filter, view, sort, descending } = prefs
  const [data, setData] = useState<Summary | null>(() =>
    actor && hasLoadedProperties && !loadError ? recentPortfolio(recent, properties) : null,
  )
  const [refreshing, setRefreshing] = useState(true)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const response = await fetch('/api/dashboard/portfolio', { cache: 'no-store', signal: controller.signal })
      const result = await response.json()
      if (!response.ok || !Array.isArray(result.communities)) throw Error(result.error || 'Portfolio unavailable.')
      if (!controller.signal.aborted) {
        const summary: Summary = {
          ...result,
          period: result.period ?? completedPeriod(),
          checkedAt: result.checkedAt ?? new Date().toISOString(),
        }
        setData(summary)
        remember(summary)
      }
    } catch (problem) {
      if (!controller.signal.aborted) {
        remember(null)
        setData(null)
        setError(problem instanceof Error ? problem.message : 'Portfolio unavailable.')
      }
    } finally {
      if (!controller.signal.aborted) setRefreshing(false)
    }
  }, [remember])
  useEffect(() => {
    let mounted = true
    // Cancel a discarded mount before starting a second portfolio read.
    queueMicrotask(() => { if (mounted) void load() })
    return () => { mounted = false; request.current?.abort() }
  }, [load])
  function retry() {
    setRefreshing(true)
    setError('')
    void load()
  }
  const { visible, searched, tasks } = useMemo(() => {
    const term = query.trim().toLowerCase()
    const searched = (data?.communities ?? []).filter((row) =>
      (row.name + ' ' + (row.city ?? '')).toLowerCase().includes(term),
    )
    const value = (row: Row) =>
      sort === 'name'
        ? row.name.toLowerCase()
        : sort === 'change'
          ? change(row)
          : sort === 'ai'
            ? row.aiTokens
            : sort === 'cpl'
              ? costPerLead(row)
              : row[sort]
    const visible = searched.filter(matches[filter]).sort((a, b) => {
      const left = value(a),
        right = value(b)
      if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1
      return (descending ? -1 : 1) * (left < right ? -1 : left > right ? 1 : 0)
    })
    return { visible, searched, tasks: data ? rankTasks(searched, data.period) : [] }
  }, [query, data, filter, sort, descending])
  const period = data?.period
  const periodLabel = period
    ? portfolioDate(period.start, period.start.slice(0, 4) !== period.end.slice(0, 4)) + ' – ' + portfolioDate(period.end) + ' UTC'
    : 'Last 30 completed days'
  function go(next: View) {
    update({
      view: next,
      ...((sort === 'ai' && next !== 'usage') || (next === 'usage' && !['name', 'ai'].includes(sort))
        ? { sort: 'name', descending: false }
        : {}),
    })
  }
  function heading(name: SortKey) {
    const active = sort === name
    return (
      <th key={name} scope="col" aria-sort={active ? (descending ? 'descending' : 'ascending') : undefined}>
        <button
          className="inline-flex items-center gap-1"
          type="button"
          onClick={() => update({ sort: name, descending: active ? !descending : name !== 'name' })}
        >
          {fields[name]}
          {active && (descending ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}
        </button>
      </th>
    )
  }
  const withSpend = visible.filter((row) => row.spend !== null)
  const leads = visible.some((row) => row.leads === null)
    ? null
    : visible.reduce((n, row) => n + (row.leads ?? 0), 0)
  const totalSpend = withSpend.length ? withSpend.reduce((n, row) => n + (row.spend ?? 0), 0) : null
  const comparable = visible.filter(
    (row) => row.coverage === 'observed' && row.spend !== null && row.leads !== null,
  )
  const counted = comparable.reduce((n, row) => n + (row.leads ?? 0), 0)
  const blended = counted ? comparable.reduce((n, row) => n + (row.spend ?? 0), 0) / counted : null
  const missing = searched.filter((row) => row.newLeads === null || row.replies === null).length
  return (
    <div className="pf-home">
      <header className="pf-header">
        <div>
          <h1 className="text-3xl">Portfolio</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span>{periodLabel}</span>
            {data && (
              <span role="status" className={refreshing ? '' : 'pf-time'}>
                · {refreshing ? 'Updating…' : 'Checked ' + new Date(data.checkedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </span>
            )}
          </div>
        </div>
        <div className="pf-head-actions">
          <button
            className="console-action"
            aria-label="Refresh portfolio"
            title="Refresh portfolio"
            onClick={retry}
            disabled={refreshing}
          >
            <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
          </button>
          <Link className="console-action pf-manage" href="/dashboard/properties">
            Manage communities
          </Link>
          <Link className="console-action pf-add" href="/dashboard/properties/new" aria-label="Add community">
            <Plus size={16} />
            <span>Add community</span>
          </Link>
        </div>
      </header>
      {error && (
        <div className="console-error" role="alert">
          {error}{' '}
          <button className="underline" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      {!data && refreshing && (
        <div role="status" className="console-empty">
          Checking leads, ad accounts and reply drafts…
        </div>
      )}
      {data && data.communities.length === 0 && (
        <section className="console-empty">
          <strong>Add your first community</strong>
          <p>Start with a name and website. You can fill in the details later.</p>
          <Link className="console-action console-action-primary" href="/dashboard/properties/new">
            Start setup
          </Link>
        </section>
      )}
      {data && period && data.communities.length > 0 && (
        <>
          {data.communities.length === 1 && (
            <Link className="console-link block py-2" href={'/dashboard?propertyId=' + data.communities[0].id}>
              Open {data.communities[0].name} overview →
            </Link>
          )}
          <div className="pf-tabs">
            <div className="pf-options" role="group" aria-label="Portfolio view">
              {(['queue', 'table', 'usage'] as View[]).map((v) => (
                <button key={v} type="button" aria-pressed={view === v} onClick={() => go(v)}>
                  {v === 'queue' ? 'Needs attention' : v === 'table' ? 'Communities' : 'AI usage'}
                </button>
              ))}
            </div>
            <label className="pf-search">
              <Search size={16} aria-hidden="true" />
              <input
                type="search"
                placeholder="Community or city"
                aria-label="Search communities"
                value={query}
                onChange={(e) => update({ query: e.target.value, selected: '', taskKind: 'all' })}
              />
            </label>
          </div>
          {view === 'queue' ? (
            <WorkQueue
              tasks={tasks}
              taskKind={prefs.taskKind}
              onKind={(taskKind) => update({ taskKind, selected: '' })}
              period={period}
              selected={prefs.selected}
              onSelect={(id) => update({ selected: id })}
              later={prefs.later}
              onLater={(later) => update({ later })}
              showLater={prefs.deferred}
              onShowLater={(deferred) => update({ deferred })}
              hasFilter={!!query}
              unavailable={missing}
              onShowAll={() => update({ ...initial, view: 'table', later: prefs.later })}
            />
          ) : (
            <>
              <div className="pf-filter" role="group" aria-label="Filter communities">
                {(Object.keys(matches) as Filter[]).map((f) => (
                  <button key={f} type="button" aria-pressed={filter === f} onClick={() => update({ filter: f })}>
                    {labels[f]} <span>{searched.filter(matches[f]).length}</span>
                  </button>
                ))}
              </div>
              <label className="pf-sort">
                Sort by
                <select
                  value={sort}
                  onChange={(e) =>
                    update({ sort: e.target.value as SortKey, descending: e.target.value !== 'name' })
                  }
                >
                  {(view === 'usage'
                    ? (['name', 'ai'] as const)
                    : (['name', 'leads', 'change', 'spend', 'cpl'] as const)
                  ).map((k) => (
                    <option value={k} key={k}>
                      {fields[k]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-label={descending ? 'Sort ascending' : 'Sort descending'}
                  onClick={() => update({ descending: !descending })}
                >
                  {descending ? <ArrowDown size={16} /> : <ArrowUp size={16} />}
                </button>
              </label>
              {view === 'table' && visible.length > 0 && (
                <div className="pf-totals" aria-live="polite">
                  <strong>{visible.length} shown</strong>
                  <span>{number(leads)} leads</span>
                  <span>
                    {dollars(totalSpend)} spend · {withSpend.length} reporting
                  </span>
                  <span>
                    {dollars(blended)} per lead · {comparable.length} with all dates
                  </span>
                </div>
              )}
              {visible.length === 0 ? (
                <div className="console-empty">
                  No communities match.{' '}
                  <button className="console-action" onClick={() => update({ filter: 'all', query: '' })}>
                    Clear filters
                  </button>
                </div>
              ) : (
                <div className="console-panel pf-table-wrap">
                  <table className="console-table pf-table">
                    <caption className="sr-only">
                      {view === 'table' ? 'Community performance' : 'AI usage'} · {periodLabel}
                    </caption>
                    <thead>
                      <tr>
                        {heading('name')}
                        {view === 'usage' ? (
                          <>
                            <th>Replies</th>
                            {heading('ai')}
                            <th>Estimated cost</th>
                          </>
                        ) : (
                          <>
                            {heading('leads')}
                            {heading('change')}
                            {heading('spend')}
                            {heading('cpl')}
                            <th>Coverage</th>
                            <th>Next step</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {visible.map((row) => {
                        const delta = change(row),
                          id = encodeURIComponent(row.id),
                          inspect = row.coverage !== 'observed' || (row.leads === 0 && !!row.spend)
                        const path = inspect
                          ? '/dashboard/pipelines?propertyId=' + id + '#connections'
                          : reportHref('campaigns', { ...period, propertyId: row.id })
                        return (
                          <tr key={row.id}>
                            <td>
                              <Link
                                className="font-semibold text-foreground hover:underline"
                                href={portfolioLink('/dashboard?propertyId=' + id)}
                              >
                                {row.name}
                              </Link>
                              <span className="block text-xs text-muted-foreground">
                                {[row.city, goalLabel[row.goal], row.id === currentProperty.id ? 'Open' : null]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </span>
                            </td>
                            {view === 'usage' ? (
                              <>
                                <td data-label="Replies">{number(row.aiReplies)}</td>
                                <td data-label="Tokens">{number(row.aiTokens)}</td>
                                <td data-label="Est. cost">
                                  {dollars(
                                    data.costPerMillionTokens && row.aiTokens !== null
                                      ? (row.aiTokens * data.costPerMillionTokens) / 1e6
                                      : null,
                                  )}
                                </td>
                              </>
                            ) : (
                              <>
                                <td data-label="New leads">{number(row.leads)}</td>
                                <td
                                  data-label="vs prior 30 days"
                                  className={delta !== null && delta < 0 ? '!text-destructive' : ''}
                                >
                                  {delta === null
                                    ? '—'
                                    : delta === 0
                                      ? 'No change'
                                      : (delta > 0 ? '+' : '−') + number(Math.abs(delta))}
                                </td>
                                <td data-label="Ad spend">{dollars(row.spend)}</td>
                                <td data-label="Spend / lead">{dollars(costPerLead(row))}</td>
                                <td>
                                  <details>
                                    <summary>{coverageLabel[row.coverage] ?? 'Unverified'}</summary>
                                    <SourceList row={row} />
                                  </details>
                                </td>
                                <td>
                                  <Link
                                    href={portfolioLink(path)}
                                    className="font-semibold text-primary hover:underline"
                                  >
                                    {inspect
                                      ? 'Check sources'
                                      : delta !== null && delta < 0
                                        ? 'Investigate decline'
                                        : 'View campaigns'}
                                  </Link>
                                </td>
                              </>
                            )}
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="mt-3 text-sm text-muted-foreground">
                {view === 'usage'
                  ? 'Usage counts completed model calls. Cost is estimated only when the agency sets a token rate.'
                  : 'Recorded spend divided by all new leads is a blended measure. It does not attribute leads to ads. Ratios require all 30 dates per observed account. A dash indicates unavailable or undefined values.'}
              </p>
            </>
          )}
          <Link className="console-link pf-mobile-manage" href="/dashboard/properties">
            Manage communities
          </Link>
        </>
      )}
    </div>
  )
}
