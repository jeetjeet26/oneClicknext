import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AIRecommendations } from './AIRecommendations'
import type { Document } from '@/utils/intelligence/contracts'
import { recommendationFingerprint as fingerprint, postActionState, idlePostActionState, REFRESH_FAILED_MESSAGE, effectiveRecommendationDecisionState } from '@/utils/intelligence/recommendation-decisions-shared'
import { eligibleMeasurements, recordedDecisionActions, parseHandoffResult, handoffStorageKey, readStoredHandoff, writeStoredHandoff, scoreboardTiles, selectOutcomeDirection, measuredDirection } from './AIRecommendations'
import { summarizeDecisions } from '@/utils/intelligence/recommendation-decisions-shared'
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
      decision: { disposition, note: 'Team agreed to check tracking', reviewAfter: disposition === 'deferred' ? '2099-02-01' : null, decidedAt: observedAt },
      ...over,
    } }
}
const analysisDoc = () => ({ ...saved(), id: analysisId, key: 'ai-recommendations:' + 'a'.repeat(64) })

it('offers decision controls on AI cards only to managers', () => {
  const manager = render([analysisDoc()])
  for (const label of ['Create work', 'Defer', 'Reject']) expect(manager).toContain('>' + label + '<')
  const reader = render([analysisDoc(), decision('draft', 'proposed_work')], false)
  for (const label of ['Create work', 'Update work', '>Defer<', '>Reject<', '>Approve<', 'Edit details', 'Withdraw', 'type="date"']) expect(reader).not.toContain(label)
  expect(reader).toContain('Proposed work')
})

it('shows saved decisions on matching cards and in the recorded decisions list', () => {
  const html = render([analysisDoc(), decision('draft', 'deferred')])
  expect(html).toContain('Deferred · revisit 2099-02-01')
  expect(html.split('Deferred · revisit 2099-02-01').length - 1).toBe(2)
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

const contentDecision = (status: Document['status'], over: Record<string, unknown> = {}) => {
  const base = decision(status, 'proposed_work', over)
  const payload = base.payload as Record<string, unknown>
  return { ...base, payload: { ...payload, executionType: 'content', sourceAnalysis: { ...(payload.sourceAnalysis as object), category: 'content' }, ...over } } as Document
}

it('shows a due-for-review banner and badge for overdue deferrals', () => {
  const overdue = decision('draft', 'deferred')
  ;(overdue.payload as { decision: { reviewAfter: string } }).decision.reviewAfter = '2026-01-05'
  const html = render([analysisDoc(), overdue])
  expect(html).toContain('1 deferred recommendation due for review')
  expect(html).toContain('href="#recorded-decisions"')
  expect(html).toContain('Due for review · revisit 2026-01-05')
  const notDue = render([analysisDoc(), decision('draft', 'deferred')])
  expect(notDue).not.toContain('deferred recommendation due for review'); expect(notDue).not.toContain('Due for review · revisit')
})

it('renders a decision scoreboard with outcome counts once results are measured', () => {
  const html = render([analysisDoc(), decision('draft', 'proposed_work')])
  expect(html).toContain('Decision scoreboard')
  for (const label of ['Proposed', 'Approved', 'Implemented', 'Measured', 'Deferred', 'Rejected', 'Pending rejection']) expect(html).toContain('>' + label + '</dt>')
  expect(html).toContain('>0 (0 due)</dd>'); expect(html).not.toContain('>Withdrawn</dt>'); expect(html).not.toContain('>Due for review</dt>')
  expect(html).not.toContain('aria-label="Measured outcomes"')
  const measured = render([analysisDoc(), decision('measured', 'proposed_work', { outcomeDirection: 'regressed' })])
  expect(measured).toContain('aria-label="Measured outcomes"')
  for (const label of ['Improved', 'Flat', 'Regressed', 'Inconclusive']) expect(measured).toContain('>' + label + '</dt>')
  expect(measured).toContain('Outcome: Regressed')
  expect(render([analysisDoc(), decision('measured', 'proposed_work')])).not.toContain('Outcome: ')
})

it('links proposed and approved work to its product without exposing mutation controls to readers', () => {
  const proposed = render([analysisDoc(), decision('draft', 'proposed_work')])
  expect(proposed).toContain('Review data sources'); expect(proposed).toContain('section=sources&amp;propertyId=cayman')
  const approvedContent = render([analysisDoc(), contentDecision('approved')])
  expect(approvedContent).toContain('href="/dashboard/forgestudio?propertyId=cayman&amp;tab=campaigns"')
  expect(approvedContent).toContain('Create ForgeStudio draft brief')
  expect(approvedContent).toContain('Saves a reviewable draft brief in ForgeStudio'); expect(approvedContent).not.toMatch(/editable draft brief/i)
  // Proposed (not yet approved) content work and approved non-content work never offer a brief.
  expect(render([analysisDoc(), contentDecision('draft')])).not.toContain('Create ForgeStudio draft brief')
  expect(render([analysisDoc(), decision('approved', 'proposed_work')])).not.toContain('Create ForgeStudio draft brief')
  for (const status of ['implemented', 'measured'] as const) expect(render([analysisDoc(), contentDecision(status)])).not.toContain('Open ForgeStudio')
  const reader = render([analysisDoc(), contentDecision('approved')], false)
  expect(reader).toContain('Open ForgeStudio')
  for (const label of ['Create ForgeStudio draft brief', '>Withdraw<', '>Reject<', 'Record implementation', 'Edit to attach action', '<form', '<select']) expect(reader).not.toContain(label)
})

it('shows pending rejections, withdrawn decisions and due deferrals as a subset of deferred', () => {
  const d = (status: Document['status'], disposition: string, reviewAfter: string | null = null) => ({ status, payload: { decision: { disposition, reviewAfter } } })
  const summary = summarizeDecisions([d('draft', 'deferred', '2026-01-01'), d('draft', 'deferred', '2099-01-01'), d('draft', 'deferred', '2026-01-02'),
    d('draft', 'rejected'), d('withdrawn', 'proposed_work')], '2026-06-01')
  const tiles = Object.fromEntries(scoreboardTiles(summary))
  expect(tiles).toMatchObject({ Deferred: '3 (2 due)', 'Pending rejection': '1', Withdrawn: '1' })
  expect(Object.fromEntries(scoreboardTiles(summarizeDecisions([])))).not.toHaveProperty('Withdrawn')
})

it('links every product handoff with the community and keeps reviewers on the same community', () => {
  for (const html of [render([analysisDoc(), decision('draft', 'proposed_work')]), render([analysisDoc(), contentDecision('approved')])])
  {
    const hrefs = html.match(/href="\/dashboard\/[^"]+"/g) ?? []
    expect(hrefs.length).toBeGreaterThan(0)
    for (const href of hrefs) expect(href).toContain('propertyId=cayman')
  }
})

it('accepts only a confirmed, console-relative ForgeStudio brief link', () => {
  const briefId = '0b9f2a1c-3d4e-4f50-a617-28394a5b6c7d'
  const href = `/dashboard/forgestudio?propertyId=cayman&tab=campaigns&briefId=${briefId}`
  expect(parseHandoffResult({ briefId, href, reused: true }, 'cayman')).toEqual({ briefId, href })
  for (const bad of [null, {}, { briefId: 'brief-1', href: '/dashboard/forgestudio?propertyId=cayman&briefId=brief-1' }, { briefId, href: 'https://evil.example/dashboard/forgestudio?propertyId=cayman&briefId=' + briefId },
    { briefId, href: '/dashboard/forgestudio?propertyId=cayman&tab=campaigns' }, { briefId, href: '/dashboard/forgestudio?propertyId=cayman&briefId=0b9f2a1c-3d4e-4f50-a617-000000000000' }, { briefId, href: '/dashboard/siteforge?propertyId=cayman&briefId=' + briefId },
    // Missing or another community's propertyId.
    { briefId, href: `/dashboard/forgestudio?tab=campaigns&briefId=${briefId}` }, { briefId, href: `/dashboard/forgestudio?propertyId=other&tab=campaigns&briefId=${briefId}` },
    // Wrong pathname, including traversal and prefix lookalikes.
    { briefId, href: `/dashboard/forgestudio/../siteforge?propertyId=cayman&briefId=${briefId}` }, { briefId, href: `/dashboard/forgestudiox?propertyId=cayman&briefId=${briefId}` },
    // Non-relative URLs, even on the console placeholder origin.
    { briefId, href: `https://p11.local/dashboard/forgestudio?propertyId=cayman&briefId=${briefId}` }, { briefId, href: `//evil.example/dashboard/forgestudio?propertyId=cayman&briefId=${briefId}` },
    { briefId, href: `/\\evil.example/dashboard/forgestudio?propertyId=cayman&briefId=${briefId}` }])
    expect(parseHandoffResult(bad, 'cayman')).toBeNull()
  expect(parseHandoffResult({ briefId, href }, '')).toBeNull()
  expect(parseHandoffResult({ briefId, href }, 'other')).toBeNull()
})

it('persists a confirmed handoff per decision revision and tolerates restricted storage', () => {
  const briefId = '0b9f2a1c-3d4e-4f50-a617-28394a5b6c7d'
  const value = { briefId, href: `/dashboard/forgestudio?propertyId=cayman&tab=campaigns&briefId=${briefId}` }
  const map = new Map<string, string>()
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v) } }
  const key = handoffStorageKey('cayman', 'rec-decision:' + 'b'.repeat(24), 3)
  expect(key).toBe('p11.recHandoff.v1:cayman:rec-decision:' + 'b'.repeat(24) + ':3')
  writeStoredHandoff(storage, key, value)
  expect(readStoredHandoff(storage, key, 'cayman')).toEqual(value)
  expect(readStoredHandoff(storage, key, 'other')).toBeNull()
  expect(readStoredHandoff(storage, handoffStorageKey('cayman', 'rec-decision:' + 'b'.repeat(24), 4), 'cayman')).toBeNull()
  map.set(key, '{not json'); expect(readStoredHandoff(storage, key, 'cayman')).toBeNull()
  map.set(key, JSON.stringify({ briefId, href: 'https://evil.example' })); expect(readStoredHandoff(storage, key, 'cayman')).toBeNull()
  const denied = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceeded') } }
  expect(() => writeStoredHandoff(denied, key, value)).not.toThrow(); expect(readStoredHandoff(denied, key, 'cayman')).toBeNull()
  expect(readStoredHandoff(null, key, 'cayman')).toBeNull()
})

it('selects and clears an outcome direction using only the closed enum', () => {
  for (const value of ['improved', 'flat', 'regressed', 'inconclusive']) {
    expect(selectOutcomeDirection(value)).toBe(value); expect(measuredDirection(selectOutcomeDirection(value))).toBe(value)
  }
  for (const value of ['', 'better', 'IMPROVED', '<script>']) {
    expect(selectOutcomeDirection(value)).toBe(''); expect(measuredDirection(selectOutcomeDirection(value))).toBeNull()
  }
})
