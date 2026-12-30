import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({
  actor: vi.fn(), rpc: vi.fn(), profile: vi.fn(), models: vi.fn(), visible: vi.fn(), brain: vi.fn(), scope: vi.fn(), current: vi.fn(),
  facts: vi.fn(), delivery: vi.fn(), docs: vi.fn(),
}))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/client-portal/server', () => ({ portalActor: m.actor }))
vi.mock('@/utils/community-brain/server', () => ({ brainRpc: m.brain, resolvePortfolioScope: m.scope, requireCurrentScope: m.current }))
vi.mock('@/utils/community-brain/contracts', () => ({ BrainError: class BrainError extends Error { constructor(message: string, readonly status = 503) { super(message) } } }))
vi.mock('@/utils/analytics/read-marketing-facts', () => ({ readMarketingFacts: m.facts }))
vi.mock('@/utils/delivery/server', () => ({ deliveryRpc: m.delivery }))
vi.mock('./store', () => ({ readDocuments: m.docs,
  IntelligenceError: class extends Error { constructor(message: string, readonly status = 503) { super(message) } } }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({
  rpc: m.rpc,
  from: (table: string) => {
    const state: { org?: unknown; columns?: string } = {}
    const builder = {
      select: (columns: string) => { state.columns = columns; return builder },
      in: () => table === 'properties' && state.columns?.includes('settings') ? m.models(state.org) : builder,
      eq: (k: string, v: unknown) => { if (k === 'org_id') state.org = v; return builder },
      single: async () => m.profile(),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve(m.visible(state.org)).then(resolve),
    }
    return builder
  },
}) }))
import { buildCommunityAttentionItems, sortAndSummarizeAttention } from './portfolio-attention-shared'
import { readPortfolioAttention } from './portfolio-attention'
import { BrainError } from '@/utils/community-brain/contracts'
import type { PropertyScore } from './analysis'

const pid = '11111111-1111-4111-8111-111111111111'
const score = (over: Partial<PropertyScore> = {}): PropertyScore => ({
  id: pid, name: 'Cayman', outcome: 'for_sale', comparisonReason: null, complete: true, market: null, days: 30, observedDays: 30, previousObservedDays: 30,
  spend: 100, clicks: 100, inquiries: 10, tours: 4, applications: 0, leases: 0, previous: { spend: 90, clicks: 90, inquiries: 9, tours: 4 }, latest: '2026-11-30', ...over,
})
const doc = (id: string, status: string, payload: Record<string, unknown>) => ({
  id, key: 'rec-decision:' + id.padEnd(24, '0'), kind: 'recommendation' as const, property_id: pid, org_id: 'org-1', status: status as never,
  payload: { title: `Decision ${id}`, owner: 'owner-secret@example.com', basecampUrl: 'https://3.basecamp.com/secret', ...payload,
    decision: { disposition: 'proposed_work', note: 'PRIVATE NOTE', reviewAfter: null, ...(payload.decision as object ?? {}) } },
})
const base = { propertyId: pid, propertyName: 'Cayman', start: '2026-11-01', end: '2026-11-30', incompleteCurrentRows: 0, incompletePreviousRows: 0,
  coverageComplete: true, comparisonReason: null as string | null, todayUtc: '2026-12-15' }

describe('buildCommunityAttentionItems', () => {
  it('flags due deferrals, unfinished decisions and missing measurement without free text', () => {
    const items = buildCommunityAttentionItems({ ...base, score: score(), decisionDocs: [
      doc('a', 'draft', { decision: { disposition: 'deferred', reviewAfter: '2026-12-01' } }),
      doc('b', 'draft', { decision: { disposition: 'deferred', reviewAfter: '2027-01-01' } }),
      doc('c', 'draft', { decision: { disposition: 'rejected' } }),
      doc('d', 'approved', { releaseEvent: null }),
      doc('e', 'approved', { releaseEvent: '77777777-7777-4777-8777-777777777777' }),
      doc('f', 'implemented', {}), doc('g', 'measured', {}),
      { ...doc('h', 'implemented', {}), property_id: '22222222-2222-4222-8222-222222222222' },
      { ...doc('i', 'implemented', {}), key: 'ai-recommendations:x' },
    ] })
    expect(items.map(i => [i.category, i.priority, i.id])).toEqual([
      ['due_deferred', 'high', 'due:a'], ['pending_decision', 'high', 'pending:c'], ['pending_decision', 'medium', 'pending:d'], ['pending_decision', 'medium', 'pending:f'],
    ])
    for (const item of items) expect(item.href).toBe(`/dashboard/intelligence?propertyId=${pid}&section=decisions#recorded-decisions`)
    const serialized = JSON.stringify(items)
    for (const leak of ['PRIVATE NOTE', 'owner-secret', 'basecamp']) expect(serialized).not.toContain(leak)
  })
  it('reports coverage gaps by severity and links to sources', () => {
    const none = buildCommunityAttentionItems({ ...base, score: score({ observedDays: 0 }), decisionDocs: [] })
    expect(none.find(i => i.category === 'coverage_gap')).toMatchObject({ priority: 'high', href: `/dashboard/intelligence?propertyId=${pid}&section=sources&start=2026-11-01&end=2026-11-30` })
    expect(buildCommunityAttentionItems({ ...base, score: score({ observedDays: 20 }), decisionDocs: [] }).find(i => i.category === 'coverage_gap')?.priority).toBe('medium')
    expect(buildCommunityAttentionItems({ ...base, incompleteCurrentRows: 2, score: score(), decisionDocs: [] }).find(i => i.category === 'coverage_gap'))
      .toMatchObject({ title: 'Marketing records need review', detail: '2 records in this period were excluded and need review.' })
    expect(buildCommunityAttentionItems({ ...base, score: score(), decisionDocs: [] })).toEqual([])
  })
  it('adds performance divergence from score insights without duplicating the coverage insight', () => {
    const items = buildCommunityAttentionItems({ ...base, score: score({ clicks: 200, tours: 1, observedDays: 20 }), decisionDocs: [] })
    expect(items.some(i => i.title === 'Reporting coverage is incomplete')).toBe(false)
    expect(buildCommunityAttentionItems({ ...base, score: score({ clicks: 200, tours: 1, observedDays: 20 }), decisionDocs: [] })
      .some(i => i.category === 'performance_divergence')).toBe(false)
    const divergent = buildCommunityAttentionItems({ ...base, score: score({ clicks: 200, previous: { spend: 90, clicks: 100, inquiries: 9, tours: 10 }, tours: 2 }), decisionDocs: [] })
    expect(divergent.find(i => i.category === 'performance_divergence')).toMatchObject({ title: 'More clicks, fewer recorded appointments', priority: 'high',
      href: `/dashboard/intelligence?propertyId=${pid}&section=insights&start=2026-11-01&end=2026-11-30` })
    const zero = buildCommunityAttentionItems({ ...base, score: score({ tours: 0, outcome: 'other' }), decisionDocs: [] })
    expect(zero.find(i => i.title === 'Inquiries have no recorded bookings')).toMatchObject({ category: 'performance_divergence', priority: 'medium' })
  })
  it('distinguishes absent records, unusable rows and account-level gaps', () => {
    const gap = (over: Partial<typeof base>, scoreOver: Partial<PropertyScore> = {}) =>
      buildCommunityAttentionItems({ ...base, ...over, score: score(scoreOver), decisionDocs: [] }).find(i => i.category === 'coverage_gap')
    expect(gap({}, { observedDays: 0 })).toMatchObject({ title: 'No marketing records for this period', priority: 'high' })
    expect(gap({ incompleteCurrentRows: 3 }, { observedDays: 0 })).toMatchObject({ title: 'Marketing records could not be used', priority: 'high' })
    const accounts = gap({ coverageComplete: false, comparisonReason: 'Comparison paused. Each account needs records on every date in both periods.' })
    expect(accounts).toMatchObject({ title: 'Marketing coverage is incomplete', priority: 'medium' })
    expect(accounts?.detail).toContain('Some connected accounts lack records on every requested date.')
    expect(accounts?.detail).toContain('Comparison unavailable')
    expect(accounts?.detail).not.toContain('of 30 days')
    expect(gap({ incompletePreviousRows: 1 })?.detail).toBe('1 record in the previous period were excluded and need review.')
  })
  it('suppresses divergence whenever coverage is partial, account-level, excluded in either period or not comparable', () => {
    const divergentScore = { clicks: 200, previous: { spend: 90, clicks: 100, inquiries: 9, tours: 10 }, tours: 2 }
    const divergence = (over: Partial<typeof base>) =>
      buildCommunityAttentionItems({ ...base, ...over, score: score(divergentScore), decisionDocs: [] }).filter(i => i.category === 'performance_divergence')
    expect(divergence({}).length).toBeGreaterThan(0)
    for (const over of [{ incompleteCurrentRows: 1 }, { incompletePreviousRows: 1 }, { coverageComplete: false }, { comparisonReason: 'No matching baseline for the previous period.' }])
      expect(divergence(over)).toEqual([])
  })
  it('words due-today and overdue deferrals distinctly', () => {
    const items = buildCommunityAttentionItems({ ...base, score: score(), decisionDocs: [
      doc('a', 'draft', { decision: { disposition: 'deferred', reviewAfter: '2026-12-15' } }),
      doc('b', 'draft', { decision: { disposition: 'deferred', reviewAfter: '2026-12-01' } }),
    ] })
    expect(items.find(i => i.id === 'due:a')?.detail).toBe('Revisit date is today.')
    expect(items.find(i => i.id === 'due:b')?.detail).toBe('Revisit date passed on 2026-12-01.')
  })
  it('sorts by priority, community and title and summarizes counts', () => {
    const item = (propertyName: string, priority: 'high' | 'medium' | 'low', title: string, category = 'coverage_gap' as const) =>
      ({ id: propertyName + title, propertyId: pid, propertyName, priority, title, category, detail: '', href: '/dashboard/x', actionLabel: 'Open' })
    const { items, summary } = sortAndSummarizeAttention([item('B', 'medium', 'z'), item('A', 'low', 'a'), item('B', 'high', 'b'), item('A', 'high', 'c'), item('A', 'high', 'a')])
    expect(items.map(i => [i.priority, i.propertyName, i.title])).toEqual([['high', 'A', 'a'], ['high', 'A', 'c'], ['high', 'B', 'b'], ['medium', 'B', 'z'], ['low', 'A', 'a']])
    expect(summary).toEqual({ totalItems: 5, highCount: 3, mediumCount: 1, lowCount: 1, dueDeferredCount: 0, pendingDecisionCount: 0, coverageGapCount: 5, divergenceCount: 0 })
  })
})

describe('readPortfolioAttention', () => {
  const communities = Array.from({ length: 27 }, (_, i) => ({ id: `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`, name: `Community ${i}` }))
  beforeEach(() => {
    vi.resetAllMocks()
    m.actor.mockResolvedValue({ id: 'actor' })
    m.rpc.mockResolvedValue({ data: { accessBlocked: false }, error: null })
    m.profile.mockResolvedValue({ data: { org_id: 'org-1' }, error: null })
    m.brain.mockResolvedValue(communities.slice(0, 2))
    m.scope.mockResolvedValue({ id: 'scope', property_ids: communities.map(c => c.id) })
    m.current.mockResolvedValue(undefined)
    m.models.mockImplementation(async (org: unknown) => ({ data: org === 'org-1' ? communities.map((c, i) => ({ id: c.id, property_type: 'apartment', settings: i === 0 ? { onboarding: { transaction: 'rental' } } : {} })) : [], error: null }))
    m.visible.mockImplementation((org: unknown) => ({ data: org === 'org-1' ? communities.slice(0, 2).map(c => ({ id: c.id })) : [], error: null }))
    m.facts.mockResolvedValue([])
    m.delivery.mockResolvedValue({ funnel: { inquiries: 0, booked: 0, applications: 0, leases: 0 }, previousFunnel: { inquiries: 0, booked: 0 } })
    m.docs.mockResolvedValue([])
  })
  it('uses the portfolio capability and returns sorted, summarized items with limitations', async () => {
    const result = await readPortfolioAttention('2026-11-01', '2026-11-30')
    expect(m.brain).toHaveBeenCalledWith('brain_list_communities', { p_actor_id: 'actor', p_capability: 'portfolio' })
    expect(result).toMatchObject({ start: '2026-11-01', end: '2026-11-30', totalCommunities: 2, evaluatedCommunities: 2, truncated: false })
    expect(result.summary.coverageGapCount).toBe(2); expect(result.items.every(i => i.priority === 'high')).toBe(true)
    expect(m.docs).toHaveBeenCalledWith(communities[0].id, ['recommendation'], 'org-1')
    expect(m.models).toHaveBeenCalledWith('org-1')
    expect(m.current).toHaveBeenCalledWith(expect.objectContaining({ id: 'scope' }), communities[0].id)
    expect(result.limitations.length).toBeGreaterThan(0)
  })
  it('evaluates at most 25 communities and reports truncation', async () => {
    m.brain.mockResolvedValue(communities)
    m.visible.mockImplementation(() => ({ data: communities.slice(0, 25).map(c => ({ id: c.id })), error: null }))
    const result = await readPortfolioAttention('2026-11-01', '2026-11-30')
    expect(result).toMatchObject({ totalCommunities: 27, evaluatedCommunities: 25, truncated: true })
    expect(m.delivery).toHaveBeenCalledTimes(25)
    expect(result.limitations.join(' ')).toContain('first 25 of 27')
  })
  it('blocks team access that is unavailable and detects access changes after reads', async () => {
    m.rpc.mockResolvedValueOnce({ data: { accessBlocked: true }, error: null })
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 403 })
    expect(m.brain).not.toHaveBeenCalled()
    m.rpc.mockResolvedValueOnce({ data: { accessBlocked: false }, error: null }).mockResolvedValueOnce({ data: { accessBlocked: true }, error: null })
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 409, message: 'Workspace access changed. Refresh this view.' })
    m.visible.mockImplementation(() => ({ data: [{ id: communities[0].id }], error: null }))
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 409 })
    m.visible.mockImplementation(() => ({ data: communities.slice(0, 2).map(c => ({ id: c.id })), error: null }))
    m.current.mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new BrainError('Community permissions changed. Start a new request.', 403))
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 409, message: 'Workspace access changed. Refresh this view.' })
  })
  it('preserves an initial BrainError status', async () => {
    m.brain.mockResolvedValue(communities.slice(0, 1))
    m.current.mockRejectedValueOnce(new BrainError('Community permissions changed. Start a new request.', 403))
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 403 })
    expect(m.docs).not.toHaveBeenCalled()
  })
  it('never reads intelligence for a same-id community outside the organization, and drops wrong-org decisions', async () => {
    m.models.mockResolvedValueOnce({ data: [{ id: communities[0].id, property_type: 'apartment', settings: {} }], error: null })
    await expect(readPortfolioAttention('2026-11-01', '2026-11-30')).rejects.toMatchObject({ status: 409 })
    expect(m.docs).not.toHaveBeenCalledWith(communities[1].id, expect.anything(), expect.anything())
    m.docs.mockReset()
    m.docs.mockImplementation(async (id: string) => [{ ...doc('z', 'implemented', {}), property_id: id, org_id: 'org-2' }])
    const result = await readPortfolioAttention('2026-11-01', '2026-11-30')
    expect(result.summary.pendingDecisionCount).toBe(0)
  })
  it('reports partial multi-account coverage even when the aggregate covers every day, and suppresses divergence for excluded previous rows', async () => {
    const day = (d: number, account: string, month = '11') => ({ id: `${month}-${d}-${account}`, date: `2026-${month}-${String(d).padStart(2, '0')}`, channel_id: 'google_ads',
      source_account_id: account, currency_code: 'USD', campaign_id: 'c', campaign_name: 'C', impressions: 100, clicks: 10, spend: 5, conversions: 0 })
    const range = (from: number, to: number, account: string, month = '11') => Array.from({ length: to - from + 1 }, (_, i) => day(from + i, account, month))
    m.brain.mockResolvedValue(communities.slice(0, 1))
    m.visible.mockImplementation(() => ({ data: [{ id: communities[0].id }], error: null }))
    m.facts.mockImplementation(async (_db: unknown, q: { startDate: string }) => q.startDate === '2026-11-01'
      ? [...range(1, 30, 'a'), ...range(1, 10, 'b')] : [...range(2, 31, 'a', '10'), ...range(2, 31, 'b', '10')])
    const result = await readPortfolioAttention('2026-11-01', '2026-11-30')
    const gap = result.items.find(i => i.category === 'coverage_gap')
    expect(gap?.title).toBe('Marketing coverage is incomplete'); expect(gap?.detail).toContain('Some connected accounts lack records on every requested date.')
    expect(result.items.some(i => i.category === 'performance_divergence')).toBe(false)
    m.facts.mockImplementation(async (_db: unknown, q: { startDate: string }) => q.startDate === '2026-11-01'
      ? range(1, 30, 'a') : [...range(2, 31, 'a', '10'), { ...day(5, 'a', '10'), clicks: Number.NaN, date: 'bad' }])
    const excluded = await readPortfolioAttention('2026-11-01', '2026-11-30')
    expect(excluded.items.some(i => i.category === 'performance_divergence')).toBe(false)
  })
})
