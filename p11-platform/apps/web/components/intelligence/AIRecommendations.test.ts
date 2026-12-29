import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AIRecommendations } from './AIRecommendations'
import type { Document } from '@/utils/intelligence/contracts'
import { recommendationFingerprint as fingerprint, postActionState, idlePostActionState, REFRESH_FAILED_MESSAGE, effectiveRecommendationDecisionState } from '@/utils/intelligence/recommendation-decisions-shared'
import { eligibleMeasurements, recordedDecisionActions } from './AIRecommendations'
const render = (documents: Document[] = [], canManage = true) => renderToStaticMarkup(React.createElement(AIRecommendations, { propertyId: 'cayman', propertyName: 'Cayman', documents, canManage, onChanged: async () => {} }))
it('replaces the manual recommendation form with community-scoped AI generation', () => {
  const html = render()
  expect(html).toContain('Recommendations for Cayman'); expect(html).toContain('Generate AI recommendations')
  expect(html).not.toContain('Add a recommendation'); expect(html).toContain('Last 180 days')
})
it('keeps generation controls out of a read-only view', () => {
  const html = render([], false)
  expect(html).not.toContain('Generate AI recommendations'); expect(html).not.toContain('type="date"')
})
it('does not label a legacy team-authored recommendation as AI output', () => {
  const html = render([{ id: 'legacy', kind: 'recommendation', status: 'draft', payload: { title: 'Team-authored advice', rationale: 'Team opinion' } } as Document])
  expect(html).not.toContain('Team-authored advice'); expect(html).not.toContain('Team opinion')
})

const observedAt = '2026-10-09T19:00:00.000Z'
const identity = {
  start: '2026-10-01', end: '2026-10-07', accountId: '375923196:' + 'b'.repeat(32),
  scope: { host: 'www.dividendhomes.com', paths: ['/cayman/'] },
}
const metrics = { sessions: 2000, engaged: 700, engagementRatePct: 35, keyEvents: 25, keyEventsPer100Sessions: 1.25 }
const coverage = {
  ...identity, status: 'ready', days: 7, requestedDays: 7, name: 'Cayman',
  timeZone: 'America/Los_Angeles', lastSyncedAt: observedAt, currentUsable: true, comparisonAllowed: true, limitations: [],
}
const traffic = { ...identity, current: metrics, previous: { ...metrics, sessions: 1700 } }
function saved(info: unknown = coverage, snapshot: unknown = traffic): Document {
  const sources = [
    { id: 'ga4:coverage', label: 'Analytics coverage', data: info, reference: 'ga4:coverage', observedAt },
    { id: 'ga4:traffic', label: 'Website engagement', data: snapshot, reference: 'ga4:traffic', observedAt },
    { id: 'campaign:test', label: 'Campaign report', data: { current: { channel: 'google_ads', source_account_id: '123', campaign_id: '29' } }, reference: 'campaign:test', observedAt },
  ]
  const generation = {
    version: 1, model: 'test', sourceHash: 'a'.repeat(64), start: identity.start, end: identity.end, generatedAt: observedAt,
    segment: { channel: 'google_ads', account: '123' }, summary: 'A suggested measurement check.', sources, withheldCount: 0,
    recommendations: [{
      title: 'Review event measurement', priority: 'medium', category: 'data', finding: 'Check the recorded activity.',
      rationale: 'Verify tracking.', action: 'Check event setup.', steps: ['Open the report.'], targetMetric: 'Event count',
      measurement: 'Compare with test events.', expectedImpact: 'Fewer duplicates.', rollback: 'Restore previous settings.',
      confidence: 'medium', limitations: ['Events can repeat.'], evidenceIds: sources.map(source => source.id),
    }],
  }
  return { id: 'analysis', property_id: 'cayman', status: 'draft', kind: 'recommendation', key: 'saved', revision: 1,
    locked: false, updated_at: observedAt, actor_id: 'analyst', payload: { generation } }
}

it('shows saved website metrics and links to the original account and dates independently of the ad filter', () => {
  const html = render([saved()], false)
  expect(html).toContain('Community landing pages')
  expect(html).toContain('www.dividendhomes.com')
  expect(html).toContain('/cayman/')
  expect(html).not.toMatch(/planner/i)
  expect(html).toContain('7 of 7 days with records')
  expect(html).toContain('America/Los_Angeles')
  expect(html).toContain('2,000')
  expect(html).toContain('700 (35%)')
  expect(html).toContain('1.25')
  expect(html).toContain('Preceding period · 1,700 sessions')
  expect(html).toContain('Key events can repeat')
  const prefix = '/dashboard/intelligence?section=campaigns&amp;propertyId=cayman&amp;start=2026-10-01&amp;end=2026-10-07'
  const target = prefix + '&amp;channel=ga4&amp;account=' + encodeURIComponent(identity.accountId)
  expect(html.split(target).length - 1).toBe(3)
  expect(html).toContain(prefix + '&amp;channel=google_ads&amp;account=123&amp;campaignId=29')
  expect(html).not.toContain('Generate AI recommendations')
})

it('identifies planner-only sessions and suppresses rates and prior comparisons for partial coverage', () => {
  const scope = { host: 'www.ifloorplanner.com', paths: ['/homes/a/', '/homes/b/'] }
  const html = render([saved({ ...coverage, scope, days: 3, status: 'partial', currentUsable: false }, { ...traffic, scope })])
  expect(html).toContain('Planner landing sessions')
  expect(html).toContain('/homes/a/, /homes/b/')
  expect(html).toContain('3 of 7 days with records')
  expect(html).toContain('Missing dates have unknown activity.')
  expect(html).toContain('2,000')
  expect(html).not.toContain('35%')
  expect(html).not.toContain('Key events per 100 sessions')
  expect(html).not.toContain('Preceding period')
})

it('explains small samples and hides metrics with inconsistent scope or missing results', () => {
  const limited = render([saved({ ...coverage, currentUsable: false, limitations: ['The sample is small.'] })])
  expect(limited).toContain('The sample is small.')
  expect(limited).not.toContain('35%')
  expect(limited).not.toContain('Preceding period')
  const mismatched = render([saved(coverage, { ...traffic, accountId: 'another' })])
  expect(mismatched).not.toContain('2,000')
  const missing = render([saved({ ...coverage, name: null, scope: null, status: 'unlinked', days: null, accountId: null }, null)])
  expect(missing).toContain('Google Analytics was not linked')
  expect(missing).not.toContain('View website traffic')
  expect(missing).not.toContain('0 of 7 days')
  expect(render([{ ...saved(), property_id: 'andalusia' }])).not.toContain('Review event measurement')
})

const analysisId = '33333333-3333-4333-8333-333333333333'
function decision(status: Document['status'], disposition: 'proposed_work' | 'deferred' | 'rejected', over: Record<string, unknown> = {}): Document {
  const item = (saved().payload as { generation: { recommendations: Array<{ title: string; category: string; targetMetric: string }> } }).generation.recommendations[0]
  return { id: 'decision-' + status, property_id: 'cayman', kind: 'recommendation', key: 'rec-decision:' + fingerprint(item as never), status, revision: 2,
    locked: false, updated_at: observedAt, actor_id: 'manager', payload: {
      title: item.title, rationale: 'Finding: check', targetMetric: item.targetMetric, owner: 'Web team', executionType: 'data', confidence: 'medium',
      evidence: [{ label: 'Campaign report', reference: 'campaign:test', observedAt }], basecampUrl: 'https://3.basecamp.com/1/todos/2',
      expectedImpact: 'Fewer duplicates.', rollback: 'Restore.', result: status === 'measured' ? 'Duplicates fell to zero.' : '', releaseEvent: null, measurementEvent: null,
      sourceAnalysis: { documentId: analysisId, sourceHash: 'abcdef12' + 'a'.repeat(56), generatedAt: observedAt, recommendationIndex: 0, fingerprint: fingerprint(item as never),
        title: item.title, category: 'data', priority: 'medium', action: 'Check event setup.', steps: ['Open the report.'], measurement: 'Compare.', evidenceIds: ['campaign:test'] },
      decision: { disposition, note: 'Team agreed to check tracking', reviewAfter: disposition === 'deferred' ? '2027-02-01' : null, decidedAt: observedAt },
      ...over,
    } }
}
const analysisDoc = () => ({ ...saved(), id: analysisId, key: 'ai-recommendations:' + 'a'.repeat(64) })

it('offers decision controls on AI cards only to managers', () => {
  const manager = render([analysisDoc()])
  for (const label of ['Create work', 'Defer', 'Reject']) expect(manager).toContain('>' + label + '<')
  const reader = render([analysisDoc(), decision('draft', 'proposed_work')], false)
  for (const label of ['Create work', 'Update work', '>Defer<', '>Reject<', 'Approve', 'Edit details', 'Withdraw', 'type="date"']) expect(reader).not.toContain(label)
  expect(reader).toContain('Proposed work')
})

it('shows saved decisions on matching cards and in the recorded decisions list', () => {
  const html = render([analysisDoc(), decision('draft', 'deferred')])
  expect(html).toContain('Deferred · revisit 2027-02-01')
  expect(html.split('Deferred · revisit 2027-02-01').length - 1).toBe(2)
  expect(html).toContain('Recorded decisions &amp; proposed work')
  expect(html).toContain('Team agreed to check tracking'); expect(html).toContain('Web team')
  expect(html).toContain('rel="noopener noreferrer"'); expect(html).toContain('abcdef12')
  // Deferred decisions are reconsidered or closed; they cannot be approved or edited directly.
  for (const label of ['>Adopt as work<', '>Reject<', '>Withdraw<']) expect(html).toContain(label)
  for (const label of ['>Approve<', '>Edit details<']) expect(html).not.toContain(label)
  const pending = render([analysisDoc(), decision('draft', 'rejected')])
  expect(pending).toContain('Complete rejection'); expect(pending).toContain('Rejection not finished')
  expect(pending).toContain('>Adopt as work<')
  for (const label of ['>Approve<', '>Edit details<', '>Withdraw<']) expect(pending).not.toContain(label)
  const proposed = render([analysisDoc(), decision('draft', 'proposed_work')])
  for (const label of ['>Edit details<', '>Approve<', '>Withdraw<']) expect(proposed).toContain(label)
})

it('freezes implemented and measured work and explains a missing product action', () => {
  const measured = render([analysisDoc(), decision('measured', 'proposed_work')])
  expect(measured).toContain('Result measured'); expect(measured).toContain('Duplicates fell to zero.')
  expect(measured).not.toContain('Create work'); expect(measured).not.toContain('Update work')
  const approved = render([analysisDoc(), decision('approved', 'proposed_work')])
  expect(approved).toContain('Edit to attach action (returns to draft)'); expect(approved).not.toContain('Record implementation')
  expect(render([analysisDoc(), decision('approved', 'proposed_work', { releaseEvent: '77777777-7777-4777-8777-777777777777' })])).toContain('Record implementation')
  expect(render([analysisDoc(), decision('implemented', 'proposed_work')])).toContain('Record measured result')
})

it('keeps legacy manual drafts without AI provenance out of recorded decisions', () => {
  const legacy = { ...decision('draft', 'proposed_work'), key: 'legacy-key', payload: { title: 'Legacy manual work', rationale: 'Opinion' } } as Document
  const html = render([analysisDoc(), legacy])
  expect(html).not.toContain('Recorded decisions'); expect(html).not.toContain('Legacy manual work')
})

it('links prior team decision evidence to the recorded decisions list, never the campaign report', () => {
  const doc = analysisDoc()
  const generation = (doc.payload as { generation: { sources: Array<Record<string, unknown>>; recommendations: Array<{ evidenceIds: string[] }> } }).generation
  const prior = { id: 'decisions:prior', label: 'Prior team decisions on community recommendations', reference: 'intelligence:recommendation-decisions', observedAt, data: { decisions: [] } }
  const withPrior = { ...doc, payload: { generation: { ...generation, sources: [...generation.sources, prior],
    recommendations: [{ ...generation.recommendations[0], evidenceIds: ['campaign:test', 'decisions:prior'] }] } } }
  const html = render([withPrior, decision('draft', 'proposed_work')])
  expect(html).toContain('id="recorded-decisions"')
  expect(html).toContain('<a href="#recorded-decisions" class="underline">Prior team decisions on community recommendations</a>')
  const withoutList = render([withPrior])
  expect(withoutList).not.toContain('#recorded-decisions')
  expect(withoutList).toContain('Prior team decisions on community recommendations (team decision context)')
  expect(withoutList.split('section=campaigns').length).toBe(html.split('section=campaigns').length)
})

it('offers lifecycle actions strictly by effective decision state', () => {
  const ops = (status: Document['status'], disposition: 'proposed_work' | 'deferred' | 'rejected', over = {}) => {
    const document = decision(status, disposition, over)
    return recordedDecisionActions({ state: effectiveRecommendationDecisionState(document), payload: document.payload as never }).map(a => a.label)
  }
  expect(ops('draft', 'deferred')).toEqual(['Adopt as work', 'Reject', 'Withdraw'])
  expect(ops('draft', 'rejected')).toEqual(['Complete rejection', 'Adopt as work'])
  expect(ops('draft', 'proposed_work')).toEqual(['Edit details', 'Approve', 'Reject', 'Withdraw'])
  expect(ops('approved', 'proposed_work')).toEqual(['Edit to attach action (returns to draft)', 'Withdraw', 'Reject'])
  expect(ops('approved', 'proposed_work', { releaseEvent: '77777777-7777-4777-8777-777777777777' })).toEqual(['Record implementation', 'Withdraw', 'Reject'])
  expect(ops('implemented', 'proposed_work')).toEqual(['Record measured result'])
  for (const status of ['measured', 'dismissed', 'withdrawn'] as const) expect(ops(status, 'proposed_work')).toEqual([])
})

it('only offers measurement events recorded since implementation', () => {
  const events = [
    { id: 'old', product: 'SiteForge', action: 'Measured', purpose: 'measurement' as const, created_at: '2026-10-09T18:59:59.000Z' },
    { id: 'same', product: 'SiteForge', action: 'Measured', purpose: 'measurement' as const, created_at: observedAt },
    { id: 'new', product: 'SiteForge', action: 'Measured', purpose: 'measurement' as const, created_at: '2026-10-10T00:00:00.000Z' },
    { id: 'release', product: 'SiteForge', action: 'Released', purpose: 'release' as const, created_at: '2026-10-10T00:00:00.000Z' },
  ]
  expect(eligibleMeasurements(events, { updated_at: observedAt }).map(e => e.id)).toEqual(['same', 'new'])
  expect(eligibleMeasurements(events.slice(0, 1), { updated_at: observedAt })).toEqual([])
})

it('keeps a recorded decision locked and retries only the refresh after a refresh failure', () => {
  let state = postActionState(idlePostActionState, { type: 'submit' })
  expect(state).toEqual({ busy: true, refreshPending: false, error: '' })
  expect(postActionState(state, { type: 'failed', message: 'Nope' })).toEqual({ busy: false, refreshPending: false, error: 'Nope' })
  state = postActionState(postActionState(state, { type: 'recorded' }), { type: 'refresh_failed' })
  expect(state).toEqual({ busy: false, refreshPending: true, error: REFRESH_FAILED_MESSAGE })
  // Neither a resubmission nor an edit can clear a pending refresh.
  expect(postActionState(state, { type: 'submit' })).toBe(state)
  expect(postActionState(state, { type: 'reset' })).toBe(state)
  state = postActionState(state, { type: 'retry_refresh' })
  expect(state).toMatchObject({ busy: true, refreshPending: true })
  expect(postActionState(state, { type: 'refresh_failed' })).toMatchObject({ refreshPending: true, busy: false })
  expect(postActionState(state, { type: 'refreshed' })).toEqual(idlePostActionState)
})
