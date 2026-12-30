import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AttentionQueueView, PortfolioAttentionQueue, filterAttention, attentionFailureState, AttentionLoadError, ATTENTION_FILTERS, type AttentionResponse } from './PortfolioAttentionQueue'
import type { AttentionItem } from '@/utils/intelligence/portfolio-attention-shared'

const item = (id: string, category: AttentionItem['category'], priority: AttentionItem['priority'], href = '/dashboard/intelligence?propertyId=p&section=decisions#recorded-decisions'): AttentionItem =>
  ({ id, propertyId: 'p', propertyName: 'Cayman', category, priority, title: `Item ${id}`, detail: `Detail ${id}`, href, actionLabel: `Open ${id}` })
const data = (over: Partial<AttentionResponse> = {}): AttentionResponse => ({
  start: '2026-11-01', end: '2026-11-30', generatedAt: '2026-12-01T00:00:00.000Z', totalCommunities: 2, evaluatedCommunities: 2, truncated: false,
  summary: { totalItems: 4, highCount: 2, mediumCount: 2, lowCount: 0, dueDeferredCount: 1, pendingDecisionCount: 1, coverageGapCount: 1, divergenceCount: 1 },
  items: [item('a', 'due_deferred', 'high'), item('b', 'coverage_gap', 'high', '/dashboard/intelligence?section=sources'), item('c', 'pending_decision', 'medium'), item('d', 'performance_divergence', 'medium', 'https://evil.example/')],
  limitations: ['Missing records are unknown activity, not zero.'], ...over,
})
const view = (props: Partial<React.ComponentProps<typeof AttentionQueueView>> = {}) => renderToStaticMarkup(React.createElement(AttentionQueueView,
  { data: data(), filter: 'all', onFilter: () => {}, loading: false, error: '', onRefresh: () => {}, ...props }))

it('renders summary chips, every filter, items with internal links and limitations', () => {
  const html = view()
  expect(html).toContain('Portfolio attention queue'); expect(html).toContain('2026-11-01 to 2026-11-30')
  for (const chip of ['4 items', '2 high priority', '1 due for review', '1 decisions', '1 data gaps', '1 performance']) expect(html).toContain(chip)
  for (const [, label] of ATTENTION_FILTERS) expect(html).toContain('>' + label + '</button>')
  expect(html).toContain('aria-pressed="true"'); expect(html).toContain('>Refresh</button>')
  expect(html).toContain('href="/dashboard/intelligence?propertyId=p&amp;section=decisions#recorded-decisions"')
  expect(html).not.toContain('evil.example'); expect(html).toContain('Item d')
  expect(html).toContain('Missing records are unknown activity, not zero.')
  expect(html).not.toContain('Showing the first')
})
it('filters by priority and category', () => {
  const items = data().items
  expect(filterAttention(items, 'all')).toHaveLength(4)
  expect(filterAttention(items, 'high').map(i => i.id)).toEqual(['a', 'b'])
  expect(filterAttention(items, 'due').map(i => i.id)).toEqual(['a'])
  expect(filterAttention(items, 'data').map(i => i.id)).toEqual(['b'])
  expect(filterAttention(items, 'decisions').map(i => i.id)).toEqual(['c'])
  expect(filterAttention(items, 'performance').map(i => i.id)).toEqual(['d'])
  const html = view({ filter: 'due' })
  expect(html).toContain('Item a'); expect(html).not.toContain('Item b')
})
it('explains truncation, empty, loading and error states honestly', () => {
  expect(view({ data: data({ truncated: true, totalCommunities: 40, evaluatedCommunities: 25 }) })).toContain('Showing the first 25 of 40 communities')
  expect(view({ data: data({ items: [], summary: { ...data().summary, totalItems: 0 } }) })).toContain('Nothing needs attention')
  expect(view({ filter: 'due', data: data({ items: [item('b', 'coverage_gap', 'high')] }) })).toContain('No items match this filter.')
  const loading = view({ data: null, loading: true })
  expect(loading).toContain('Checking communities'); expect(loading).toContain('Refreshing…')
  expect(view({ error: 'The attention queue could not be loaded.' })).toContain('role="alert"')
  expect(renderToStaticMarkup(React.createElement(PortfolioAttentionQueue))).toContain('Checking communities')
})
it('clears previously loaded queue data when access is revoked or changed', () => {
  const loaded = data()
  for (const status of [401, 403, 409])
    expect(attentionFailureState(loaded, new AttentionLoadError('Workspace access changed. Refresh this view.', status))).toEqual({ data: null, error: 'Workspace access changed. Refresh this view.' })
  for (const status of [500, 502, 503])
    expect(attentionFailureState(loaded, new AttentionLoadError('Unavailable', status)).data).toBe(loaded)
  expect(attentionFailureState(loaded, new TypeError('Failed to fetch'))).toEqual({ data: loaded, error: 'Failed to fetch' })
})
