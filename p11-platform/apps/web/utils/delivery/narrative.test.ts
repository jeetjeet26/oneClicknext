import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ actor: vi.fn(), docs: vi.fn(), rpc: vi.fn(), property: vi.fn() }))
vi.mock('server-only', () => ({}))
vi.mock('@/utils/intelligence/store', () => ({ intelligenceActor: m.actor, readDocuments: m.docs,
  IntelligenceError: class extends Error { constructor(message: string, readonly status = 503) { super(message) } } }))
vi.mock('./server', () => ({ deliveryRpc: m.rpc }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ from: () => {
  const builder = { select: () => builder, eq: () => builder, single: async () => m.property() }
  return builder
} }) }))
import { composeExecutiveNarrative, type NarrativeInput } from './narrative-compose'
import { draftDeliveryReportNarrative, narrativeInputSchema } from './narrative'
import { draftRequestAction, invalidateDraft, isDraftCurrent, startDraft } from './narrative-draft-state'

const forSale = { transaction: 'for_sale', source: 'onboarding' } as never
const rental = { transaction: 'rental', source: 'onboarding' } as never
const funnel = { inquiries: 40, booked: 12, leases: 3 }
const bi = (over: Partial<NarrativeInput['biReport'] & object> = {}) => ({
  totals: { spend: 1234.5, clicks: 900 },
  coverage: { records: 60, observedDays: 31, requestedDays: 31, comparable: true, comparisonReason: null, currencyKnown: true },
  comparison: { changes: { spend: 10.4, clicks: -5.2 } }, ...over,
})
const input = (over: Partial<NarrativeInput> = {}): NarrativeInput => ({
  propertyName: 'Cayman', month: '2026-11-01', model: forSale, biReport: bi(), funnel, previousFunnel: { inquiries: 30, booked: 10, leases: 2 },
  completedWork: [{ title: 'Landing page refresh' }], goals: [{ metric: 'inquiries', target: 50, type: 'monthly' }], approvedDecisions: [], ...over,
})

describe('composeExecutiveNarrative', () => {
  it('grounds a for-sale summary in captured totals, coverage, comparison, outcomes and completed work', () => {
    const { summary, nextSteps, caveats } = composeExecutiveNarrative(input())
    expect(summary).toContain('Cayman · November 2026'); expect(summary).toContain('$1,234.50 USD'); expect(summary).toContain('900 recorded clicks')
    expect(summary).toContain('31 of 31 days'); expect(summary).toContain('clicks were down 5%'); expect(summary).toContain('spend was up 10%')
    expect(summary).toContain('not proof of cause'); expect(summary).toContain('12 appointments booked'); expect(summary).toContain('40 recorded inquiries')
    expect(summary).toContain('1 piece of work'); expect(summary).toContain('Landing page refresh')
    expect(summary).not.toMatch(/lease|tour|apartment|renter/i)
    expect(nextSteps).toContain('captured goals: inquiries')
    expect(caveats.join(' ')).toContain('Recorded outcomes can be incomplete')
  })
  it('uses rental labels including leases only for rental communities and neutral labels otherwise', () => {
    const rentalText = composeExecutiveNarrative(input({ model: rental })).summary
    expect(rentalText).toContain('12 tours booked'); expect(rentalText).toContain('3 recorded leases')
    const other = composeExecutiveNarrative(input({ model: undefined })).summary
    expect(other).toContain('12 bookings'); expect(other).not.toMatch(/lease|tour|appointment/i)
  })
  it('states missing and partial coverage honestly without claiming zero activity', () => {
    const none = composeExecutiveNarrative(input({ biReport: bi({ coverage: { records: 0, observedDays: 0, requestedDays: 30 }, comparison: null, totals: { spend: null, clicks: 0 } }) }))
    expect(none.summary).toContain('no advertising records were captured'); expect(none.summary).toContain('does not mean there was no activity')
    expect(none.summary).not.toContain('0 recorded clicks'); expect(none.caveats.join(' ')).toContain('not zero')
    expect(none.nextSteps).toContain('Confirm connected advertising accounts')
    const partial = composeExecutiveNarrative(input({ biReport: bi({ coverage: { records: 20, observedDays: 12, requestedDays: 30, comparable: false, comparisonReason: 'Comparison paused.' }, comparison: { changes: { spend: 50, clicks: 50 } } }) }))
    expect(partial.summary).toContain('12 of 30 days'); expect(partial.summary).not.toContain('Compared with the previous period')
    expect(partial.caveats).toEqual(expect.arrayContaining(['Marketing records cover 12 of 30 days. Totals reflect recorded dates only.', 'Comparison paused.']))
    const noSpend = composeExecutiveNarrative(input({ biReport: bi({ totals: { spend: null, clicks: 5 } }) }))
    expect(noSpend.summary).not.toContain('USD'); expect(noSpend.caveats.join(' ')).toContain('currency could not be confirmed')
  })
  it('grounds next steps only in approved, implemented and measured decisions', () => {
    const { nextSteps } = composeExecutiveNarrative(input({ approvedDecisions: [
      { title: 'Launch open house series', targetMetric: 'Appointments', status: 'approved' },
      { title: 'Fix inquiry tracking', targetMetric: 'Verified inquiries', status: 'implemented' },
      { title: 'Refresh search ads', targetMetric: 'Clicks', status: 'measured', outcomeDirection: 'regressed', result: 'Clicks fell after the change.' },
      { title: 'Secret draft idea', targetMetric: 'X', status: 'draft' as never },
    ] }))
    expect(nextSteps).toContain('Carry out approved work: Launch open house series'); expect(nextSteps).toContain('Measure recently implemented work: Fix inquiry tracking')
    expect(nextSteps).toContain('The measured outcome regressed.'); expect(nextSteps).toContain('Clicks fell after the change.')
    expect(nextSteps).not.toContain('Secret draft idea')
  })
  it('enforces the report field length limits', () => {
    const long = 'x'.repeat(5000)
    const result = composeExecutiveNarrative(input({ propertyName: long, completedWork: Array.from({ length: 50 }, () => ({ title: long })),
      approvedDecisions: Array.from({ length: 20 }, () => ({ title: long, targetMetric: long, status: 'measured' as const, result: long })) }))
    expect(result.summary.length).toBeGreaterThanOrEqual(10); expect(result.summary.length).toBeLessThanOrEqual(4000)
    expect(result.nextSteps.length).toBeGreaterThanOrEqual(3); expect(result.nextSteps.length).toBeLessThanOrEqual(2000)
    const minimal = composeExecutiveNarrative(input({ biReport: null, funnel: null, previousFunnel: null, completedWork: [], goals: [], approvedDecisions: [] }))
    expect(minimal.summary.length).toBeGreaterThanOrEqual(10); expect(minimal.nextSteps.length).toBeGreaterThanOrEqual(3)
  })
})

const propertyId = '11111111-1111-4111-8111-111111111111'
const reportId = '55555555-5555-4555-8555-555555555555'
const observedAt = '2026-10-01T00:00:00.000Z'
const source = { version: 'bi-v1', propertyId, propertyName: 'Cayman', filters: { startDate: '2026-11-01', endDate: '2026-11-30', compare: true, channel: null, account: null }, currentRows: [], previousRows: [], previousPeriod: { start: '2026-10-02', end: '2026-10-31' } }
const report = { id: reportId, month: '2026-11-01', state: 'draft', summary: '', next_steps: '', revision: 1, published_at: null,
  evidence: { funnel: { ...funnel, definition: 'inquiry-cohort-v2' }, previousFunnel: { ...funnel }, goals: [], completedWork: [{ id: 'w', title: 'Landing page refresh', summary: 'PRIVATE work summary', completedAt: observedAt }], capturedAt: observedAt } }
const args = { propertyId, reportId, expectedRevision: 1 }
const fact = (date: string, over: Record<string, unknown> = {}) => ({ id: `${date}-${String(over.source_account_id ?? 'acct-1')}`, date, channel_id: 'google_ads', source_account_id: 'acct-1',
  currency_code: 'USD', campaign_id: 'c1', campaign_name: 'Spring', impressions: 100, clicks: 10, spend: 5, conversions: 1, ...over })
const days = (start: number, end: number, month = '11', over: Record<string, unknown> = {}) =>
  Array.from({ length: end - start + 1 }, (_, i) => fact(`2026-${month}-${String(start + i).padStart(2, '0')}`, over))
const decisionDoc = (status: string, over: Record<string, unknown> = {}) => ({
  id: status, property_id: propertyId, org_id: 'org-1', kind: 'recommendation', key: 'rec-decision:' + status.padEnd(24, 'a').slice(0, 24).replace(/[^a-f0-9]/g, 'a'), status, updated_at: observedAt,
  payload: { title: `Decision ${status}`, rationale: 'Finding', targetMetric: 'Appointments', owner: 'owner-secret@example.com', executionType: 'content', confidence: 'medium',
    evidence: [{ label: 'x', reference: 'y', observedAt }], basecampUrl: 'https://3.basecamp.com/secret', expectedImpact: 'e', rollback: 'r',
    result: status === 'measured' ? 'Appointments rose.' : '', releaseEvent: null, measurementEvent: null,
    outcomeDirection: status === 'measured' ? 'improved' : undefined,
    sourceAnalysis: { documentId: '33333333-3333-4333-8333-333333333333', sourceHash: 'a'.repeat(64), generatedAt: observedAt, recommendationIndex: 0, fingerprint: 'a'.repeat(24),
      title: 't', category: 'content', priority: 'high', action: 'a', steps: ['s'], measurement: 'm', evidenceIds: ['x'] },
    decision: { disposition: 'proposed_work', note: 'PRIVATE TEAM NOTE', reviewAfter: null, decidedAt: observedAt }, ...over },
})

describe('draftDeliveryReportNarrative', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    m.actor.mockResolvedValue('actor')
    m.rpc.mockResolvedValue({ state: 'ready', propertyId, report, source })
    m.property.mockResolvedValue({ data: { name: 'Cayman', org_id: 'org-1', property_type: 'single_family', settings: { onboarding: { transaction: 'for_sale' } } }, error: null })
    m.docs.mockResolvedValue(['draft', 'approved', 'implemented', 'measured', 'dismissed', 'withdrawn'].map(s => decisionDoc(s)))
  })
  it('validates input strictly and requires manager access before reading the report', async () => {
    expect(narrativeInputSchema.safeParse(args).success).toBe(true)
    for (const bad of [{ ...args, summary: 'x' }, { propertyId, reportId }, { ...args, expectedRevision: 0 }])
      expect(narrativeInputSchema.safeParse(bad).success).toBe(false)
    m.actor.mockRejectedValueOnce(new Error('Manager access is required.'))
    await expect(draftDeliveryReportNarrative(args)).rejects.toThrow('Manager access')
    expect(m.rpc).not.toHaveBeenCalled()
  })
  it('drafts from the exact saved report and public-safe decisions only', async () => {
    const result = await draftDeliveryReportNarrative(args)
    expect(m.actor).toHaveBeenCalledWith(propertyId, true)
    expect(m.docs).toHaveBeenCalledWith(propertyId, ['recommendation'], 'org-1')
    expect(m.property.mock.invocationCallOrder[0]).toBeLessThan(m.docs.mock.invocationCallOrder[0])
    expect(m.rpc).toHaveBeenCalledWith('read_delivery_report', { p_actor_id: 'actor', p_property_id: propertyId, p_report_id: reportId })
    expect(result.summary).toContain('Cayman · November 2026'); expect(result.summary).toContain('appointments booked')
    expect(result.summary).toContain('no advertising records were captured')
    expect(result.nextSteps).toContain('Decision approved'); expect(result.nextSteps).toContain('Decision implemented'); expect(result.nextSteps).toContain('Decision measured')
    expect(result.nextSteps).toContain('The measured outcome improved.')
    const serialized = JSON.stringify(result)
    for (const leak of ['Decision draft', 'Decision dismissed', 'Decision withdrawn', 'PRIVATE TEAM NOTE', 'owner-secret', 'basecamp', 'PRIVATE work summary']) expect(serialized).not.toContain(leak)
  })
  it('rejects a report or source from another property', async () => {
    for (const value of [{ state: 'ready', propertyId, report: { ...report, id: '66666666-6666-4666-8666-666666666666' }, source },
      { state: 'ready', propertyId, report, source: { ...source, propertyId: '22222222-2222-4222-8222-222222222222' } }, { state: 'ready', propertyId, source }]) {
      m.rpc.mockResolvedValueOnce(value)
      await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 404 })
    }
    m.property.mockResolvedValueOnce({ data: null, error: null })
    await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 404 })
  })
  it('rejects a same-property decision from another organization and a missing organization', async () => {
    m.docs.mockResolvedValueOnce([decisionDoc('approved', {}), { ...decisionDoc('implemented'), org_id: 'org-2' }])
    const result = await draftDeliveryReportNarrative(args)
    expect(result.nextSteps).toContain('Decision approved'); expect(result.nextSteps).not.toContain('Decision implemented')
    m.property.mockResolvedValueOnce({ data: { name: 'Cayman', org_id: null }, error: null })
    await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 404 })
    expect(m.rpc).toHaveBeenCalledTimes(1)
  })
  it('refuses a stale revision or a published report', async () => {
    await expect(draftDeliveryReportNarrative({ ...args, expectedRevision: 2 })).rejects.toMatchObject({ status: 409 })
    m.rpc.mockResolvedValueOnce({ state: 'ready', propertyId, report: { ...report, state: 'published' }, source })
    await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 409 })
    expect(m.docs).not.toHaveBeenCalled()
  })
  it('drafts from a populated saved source and puts account-level gaps inside the summary', async () => {
    const currentRows = [...days(1, 30), ...days(1, 12, '11', { source_account_id: 'acct-2' })]
    const previousRows = [...days(2, 31, '10'), ...days(2, 31, '10', { source_account_id: 'acct-2' })]
    m.rpc.mockResolvedValueOnce({ state: 'ready', propertyId, report, source: { ...source, currentRows, previousRows } })
    const result = await draftDeliveryReportNarrative(args)
    expect(result.summary).toContain('30 of 30 days'); expect(result.summary).toContain('420 recorded clicks')
    expect(result.summary).toContain('1 of 2 advertising accounts has records for only part of the period')
    expect(result.summary).toContain('No previous-period comparison is shown')
    expect(result.summary).not.toContain('no advertising records')
  })
  it('returns 422 for malformed saved evidence instead of claiming no advertising records', async () => {
    for (const bad of [{ ...source, currentRows: 'x' }, { ...source, currentRows: undefined }, { ...source, version: 'bi-v0', currentRows: days(1, 2) },
      { ...source, currentRows: days(1, 2), previousRows: null },
      // Empty current rows still require a complete, current-version saved source.
      { ...source, currentRows: [], version: 'bi-v99' }, { ...source, currentRows: [], previousRows: 'bad' },
      { ...source, currentRows: [], filters: null }, { ...source, currentRows: [], previousPeriod: null }, { ...source, currentRows: [], previousPeriod: 'x' }]) {
      m.rpc.mockResolvedValueOnce({ state: 'ready', propertyId, report, source: bad })
      await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 422, message: 'Saved report evidence could not be processed. Refresh the report before drafting.' })
    }
    expect(m.docs).not.toHaveBeenCalled()
  })
  it('returns 422 for incomplete or reversed saved filters and comparison periods (I5)', async () => {
    for (const bad of [
      { ...source, filters: {} }, { ...source, previousPeriod: {} },
      { ...source, filters: { ...source.filters, startDate: '2026-11-30', endDate: '2026-11-01' } },
      { ...source, previousPeriod: { start: '2026-10-31', end: '2026-10-02' } },
      { ...source, filters: { ...source.filters, startDate: '2026-02-30' } }, { ...source, previousPeriod: { start: '2026-10-02', end: 'October' } },
    ]) {
      m.rpc.mockResolvedValueOnce({ state: 'ready', propertyId, report, source: bad })
      await expect(draftDeliveryReportNarrative(args)).rejects.toMatchObject({ status: 422, message: 'Saved report evidence could not be processed. Refresh the report before drafting.' })
    }
    expect(m.docs).not.toHaveBeenCalled()
  })
  it('drafts a valid empty saved source as no captured advertising records', async () => {
    m.rpc.mockResolvedValueOnce({ state: 'ready', propertyId, report, source: { ...source, currentRows: [], previousRows: [] } })
    const result = await draftDeliveryReportNarrative(args)
    expect(result.summary).toContain('no advertising records were captured for this month')
    expect(result.summary).toContain('This does not mean there was no activity.')
  })
})

describe('narrative coverage qualifications', () => {
  it('states partial-date, account-level and comparison gaps inside the editable summary', () => {
    const partial = composeExecutiveNarrative(input({ biReport: bi({ coverage: { records: 20, observedDays: 12, requestedDays: 30, complete: false, sources: [{ complete: false }], comparisonReason: 'Comparison paused.' } }) }))
    expect(partial.summary).toContain('Records exist for only 12 of 30 days'); expect(partial.summary).toContain('No previous-period comparison is shown: Comparison paused.')
    const accounts = composeExecutiveNarrative(input({ biReport: bi({ coverage: { records: 40, observedDays: 31, requestedDays: 31, complete: false, sources: [{ complete: true }, { complete: false }, { complete: false }] } }) }))
    expect(accounts.summary).toContain('2 of 3 advertising accounts have records for only part of the period')
    expect(accounts.nextSteps).toContain('Confirm connected advertising accounts')
    const full = composeExecutiveNarrative(input({ biReport: bi({ coverage: { records: 60, observedDays: 31, requestedDays: 31, complete: true, sources: [{ complete: true }] } }) }))
    expect(full.summary).not.toContain('Coverage note')
  })
})

describe('narrative draft race guard', () => {
  const ctx = (over: Partial<{ gen: number; reportId: string; revision: number; editing: string | null }> = {}) => ({ gen: 1, reportId: 'r1', revision: 2, editing: null, ...over })
  it('accepts only the current request for the same report revision', () => {
    const ticket = startDraft(0, 'r1', 2)
    expect(isDraftCurrent(ticket, ctx())).toBe(true)
    expect(isDraftCurrent(ticket, ctx({ editing: 'r1' }))).toBe(true)
  })
  it('rejects a late response after a newer request or a revision change', () => {
    const first = startDraft(0, 'r1', 2), second = startDraft(first.gen, 'r1', 2)
    expect(isDraftCurrent(first, ctx({ gen: second.gen }))).toBe(false)
    expect(isDraftCurrent(second, ctx({ gen: second.gen, revision: 3 }))).toBe(false)
  })
  it('rejects a response after discard and while another report is being edited', () => {
    const ticket = startDraft(0, 'r1', 2)
    expect(isDraftCurrent(ticket, ctx({ gen: invalidateDraft(ticket.gen) }))).toBe(false)
    expect(isDraftCurrent(ticket, ctx({ editing: 'r2' }))).toBe(false)
  })
  it('requires confirmation before replacing unsaved edits', () => {
    expect(draftRequestAction(true, false)).toBe('confirm')
    expect(draftRequestAction(true, true)).toBe('fetch')
    expect(draftRequestAction(false, false)).toBe('fetch')
  })
})
