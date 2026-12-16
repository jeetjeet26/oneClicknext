import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AIRecommendations } from './AIRecommendations'
import type { Document } from '@/utils/intelligence/contracts'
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
