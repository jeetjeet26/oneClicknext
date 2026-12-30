'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import type { AttentionCategory, AttentionItem, AttentionPriority, AttentionSummary } from '@/utils/intelligence/portfolio-attention-shared'

export type AttentionResponse = {
  start: string; end: string; generatedAt: string; totalCommunities: number; evaluatedCommunities: number
  truncated: boolean; summary: AttentionSummary; items: AttentionItem[]; limitations: string[]
}
export type AttentionFilter = 'all' | 'high' | 'due' | 'data' | 'decisions' | 'performance'
export const ATTENTION_FILTERS: Array<[AttentionFilter, string]> = [
  ['all', 'All'], ['high', 'High priority'], ['due', 'Due for review'], ['data', 'Data gaps'], ['decisions', 'Decisions'], ['performance', 'Performance'],
]
const CATEGORY_FOR: Partial<Record<AttentionFilter, AttentionCategory>> = {
  due: 'due_deferred', data: 'coverage_gap', decisions: 'pending_decision', performance: 'performance_divergence',
}
const CATEGORY_LABELS: Record<AttentionCategory, string> = {
  due_deferred: 'Due for review', pending_decision: 'Decision', coverage_gap: 'Data gap', performance_divergence: 'Performance',
}
const PRIORITY_TONE: Record<AttentionPriority, string> = {
  high: 'bg-orange-100 text-orange-900', medium: 'bg-amber-50 text-amber-900', low: 'bg-stone-100 text-stone-700',
}
const button = 'rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-stone-50 disabled:opacity-50'

export function filterAttention(items: AttentionItem[], filter: AttentionFilter) {
  if (filter === 'all') return items
  if (filter === 'high') return items.filter(item => item.priority === 'high')
  return items.filter(item => item.category === CATEGORY_FOR[filter])
}
// Only console-relative links are rendered.
const internalHref = (href: string) => href.startsWith('/dashboard/') ? href : null

export function AttentionQueueView({ data, filter, onFilter, loading, error, onRefresh }: {
  data: AttentionResponse | null; filter: AttentionFilter; onFilter: (filter: AttentionFilter) => void
  loading: boolean; error: string; onRefresh: () => void
}) {
  const items = data ? filterAttention(data.items, filter) : []
  return <section aria-label="Portfolio attention queue" className="console-panel space-y-4 p-6">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h2 className="text-lg font-semibold">Portfolio attention queue</h2>
        <p className="mt-1 text-sm text-muted-foreground">Decisions due, data gaps and performance changes across your communities{data ? ` · ${data.start} to ${data.end}` : ''}.</p>
      </div>
      <button type="button" className={button} disabled={loading} onClick={onRefresh}>{loading ? 'Refreshing…' : 'Refresh'}</button>
    </div>
    {error && <p role="alert" className="console-error">{error}</p>}
    {!data && loading && <p role="status" className="text-sm text-muted-foreground">Checking communities…</p>}
    {data && <>
      <ul aria-label="Attention summary" className="flex flex-wrap gap-2 text-xs font-medium">
        <li className="rounded-full bg-stone-100 px-3 py-1">{data.summary.totalItems} items</li>
        <li className="rounded-full bg-orange-100 px-3 py-1 text-orange-900">{data.summary.highCount} high priority</li>
        <li className="rounded-full bg-stone-100 px-3 py-1">{data.summary.dueDeferredCount} due for review</li>
        <li className="rounded-full bg-stone-100 px-3 py-1">{data.summary.pendingDecisionCount} decisions</li>
        <li className="rounded-full bg-stone-100 px-3 py-1">{data.summary.coverageGapCount} data gaps</li>
        <li className="rounded-full bg-stone-100 px-3 py-1">{data.summary.divergenceCount} performance</li>
      </ul>
      <div role="group" aria-label="Filter attention items" className="flex flex-wrap gap-2">
        {ATTENTION_FILTERS.map(([value, label]) => <button key={value} type="button" className={button} aria-pressed={filter === value} onClick={() => onFilter(value)}>{label}</button>)}
      </div>
      {items.length ? <ul className="space-y-2">{items.map(item => {
        const href = internalHref(item.href)
        return <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-gray-200 p-3 text-sm">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
              <span className={`rounded-full px-2 py-0.5 capitalize ${PRIORITY_TONE[item.priority]}`}>{item.priority}</span>
              <span className="rounded-full bg-stone-100 px-2 py-0.5">{CATEGORY_LABELS[item.category]}</span>
              <span className="text-muted-foreground">{item.propertyName}</span>
            </div>
            <p className="mt-1 font-medium break-words">{item.title}</p>
            {item.detail && <p className="mt-1 text-xs text-muted-foreground break-words">{item.detail}</p>}
          </div>
          {href && <Link className="shrink-0 underline" href={href}>{item.actionLabel}</Link>}
        </li>
      })}</ul> : <p className="text-sm text-muted-foreground">{data.items.length ? 'No items match this filter.' : 'Nothing needs attention in the evaluated communities for this period.'}</p>}
      <div className="space-y-1 text-xs text-muted-foreground">
        {data.truncated && <p role="status" className="text-amber-900">Showing the first {data.evaluatedCommunities} of {data.totalCommunities} communities. Open a community to review the rest.</p>}
        {data.limitations.map((limit, i) => <p key={i}>{limit}</p>)}
      </div>
    </>}
  </section>
}

export class AttentionLoadError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}
async function fetchAttention(): Promise<AttentionResponse> {
  const response = await fetch('/api/intelligence/portfolio-attention', { cache: 'no-store' })
  const body = await response.json().catch(() => ({}))
  if (!response.ok || !Array.isArray(body.items) || !body.summary)
    throw new AttentionLoadError(typeof body.error === 'string' && body.error ? body.error : 'The attention queue could not be loaded.', response.ok ? 502 : response.status)
  return body as AttentionResponse
}
const failureMessage = (failure: unknown) => failure instanceof Error ? failure.message : 'The attention queue could not be loaded.'

/** Revoked or changed access clears previously loaded data; other failures keep it visible beside the error. */
export function attentionFailureState(previous: AttentionResponse | null, failure: unknown): { data: AttentionResponse | null; error: string } {
  const status = failure instanceof AttentionLoadError ? failure.status : 0
  return { data: [401, 403, 409].includes(status) ? null : previous, error: failureMessage(failure) }
}

export function PortfolioAttentionQueue() {
  const [data, setData] = useState<AttentionResponse | null>(null)
  const [filter, setFilter] = useState<AttentionFilter>('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const request = useRef(0)
  // Only the latest request of a mounted view may update it; state changes happen in async callbacks.
  const run = useCallback((isCurrent: () => boolean) => fetchAttention().then(
    body => { if (isCurrent()) { setData(body); setError('') } },
    failure => {
      if (!isCurrent()) return
      const next = attentionFailureState(null, failure)
      setError(next.error)
      setData(previous => attentionFailureState(previous, failure).data)
    },
  ).finally(() => { if (isCurrent()) setLoading(false) }), [])
  useEffect(() => {
    let active = true
    const version = ++request.current
    void run(() => active && version === request.current)
    return () => { active = false }
  }, [run])
  const refresh = () => {
    const version = ++request.current
    setLoading(true); setError('')
    void run(() => version === request.current)
  }
  return <AttentionQueueView data={data} filter={filter} onFilter={setFilter} loading={loading} error={error} onRefresh={refresh} />
}
