import { beforeEach, expect, it, vi } from 'vitest'
import type { AIRecommendation, RecommendationEvidence } from './recommendation-contracts'
const provider = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('openai', () => ({ default: class { chat = { completions: { create: provider.create } } } }))
import { groundedRecommendations, reviewedRecommendations, generateRecommendationAnalysis } from './recommendation-model'

const sources: RecommendationEvidence[] = [{ id: 'campaign:search', label: 'Google search', reference: 'campaign:google_ads:1:2', observedAt: '2026-11-26T12:00:00Z', data: { spend: 500, conversions: 0 } }]
const candidate: AIRecommendation = {
  title: 'Verify Search conversion measurement', priority: 'high', category: 'data',
  finding: 'Search reports $500 spend and zero provider-attributed conversions.', rationale: 'Recorded results do not establish whether inquiries occurred.',
  action: 'Test the inquiry conversion event before increasing spend.', steps: ['Submit a consented test inquiry and verify one corresponding event.'],
  targetMetric: 'Verified inquiry events', measurement: 'One test inquiry should produce one verified event before judging campaign CPA.',
  expectedImpact: 'Improves measurement reliability; business impact is unproven.', rollback: 'Remove the test event if duplicated.', confidence: 'medium',
  limitations: ['Zero reported conversions does not prove no real-world inquiries.'], evidenceIds: ['campaign:search'],
}
const response = (value: unknown, finish_reason = 'stop') => ({ choices: [{ finish_reason, message: { content: JSON.stringify(value) } }] })
beforeEach(() => vi.clearAllMocks())
it('withholds unknown and duplicate citations without discarding other supported candidates', () => {
  const result = groundedRecommendations({ summary: 'Analysis', recommendations: [candidate, { ...candidate, evidenceIds: ['other-property'] }, { ...candidate, evidenceIds: ['campaign:search', 'campaign:search'] }] }, sources)
  expect(result.recommendations).toEqual([candidate]); expect(result.withheldCount).toBe(2)
})
it('rejects an incomplete or ambiguous independent review', () => {
  const yes = { index: 0, evidenceGrounded: true, actionable: true, appropriate: true, reason: 'Supported' }
  expect(() => reviewedRecommendations({ reviews: [] }, [candidate])).toThrow()
  expect(() => reviewedRecommendations({ reviews: [yes, yes] }, [candidate, candidate])).toThrow()
  expect(reviewedRecommendations({ reviews: [{ ...yes, evidenceGrounded: false }] }, [candidate])).toEqual([])
})
it('retains only independently supported recommendations and never publishes an unreviewed summary', async () => {
  provider.create.mockResolvedValueOnce(response({ summary: 'An unsupported claim of guaranteed sales', recommendations: [candidate] }))
    .mockResolvedValueOnce(response({ reviews: [{ index: 0, evidenceGrounded: true, actionable: true, appropriate: true, reason: 'Specific source-grounded measurement test' }] }))
  const result = await generateRecommendationAnalysis({ property: { name: 'Cayman', transaction: 'for_sale' }, start: '2026-10-01', end: '2026-10-31', sources })
  expect(result.recommendations).toEqual([candidate]); expect(result.summary).not.toContain('guaranteed')
  expect(provider.create).toHaveBeenCalledTimes(2)
  const sent = provider.create.mock.calls[0][0]
  expect(sent.messages[1].content).toContain('Cayman'); expect(sent.messages[1].content).toContain('campaign:search')
  expect(sent.messages[0].content).toContain('provider-attributed'); expect(sent.messages[0].content).toContain('untrusted data')
})
it('fails closed on a failed evidence review and incomplete provider output', async () => {
  provider.create.mockResolvedValueOnce(response({ summary: 'Analysis', recommendations: [candidate] })).mockRejectedValueOnce(new Error('Provider interrupted'))
  await expect(generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources })).rejects.toThrow()
  provider.create.mockResolvedValueOnce(response({}, 'length'))
  await expect(generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources })).rejects.toThrow('Incomplete')
})
it('allows an honestly empty result without inventing recommendations or preserving unsupported summary claims', async () => {
  provider.create.mockResolvedValueOnce(response({ summary: 'Guaranteed sales growth', recommendations: [] }))
  const result = await generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources: [] })
  expect(result.recommendations).toEqual([]); expect(result.summary).not.toContain('Guaranteed'); expect(provider.create).toHaveBeenCalledTimes(1)
})

const ga4Sources: RecommendationEvidence[] = [
  ...sources,
  { ...sources[0], id: 'ga4:coverage', data: { currentUsable: true, comparisonAllowed: false, scope: { host: 'www.ifloorplanner.com', paths: ['/planner/'] } } },
  { ...sources[0], id: 'ga4:traffic', data: { current: { sessions: 1000, keyEvents: 2 } } },
  { ...sources[0], id: 'ga4:paired', data: { changes: null, site: { sessions: 1000 } } },
]
it('requires evidence from both sources for paired tests and limits partial data to measurement checks', () => {
  const paired: AIRecommendation = { ...candidate, category: 'website', evidenceIds: ['campaign:search', 'ga4:paired', 'ga4:traffic'] }
  const result = groundedRecommendations({ summary: 'Analysis', recommendations: [
    paired,
    { ...paired, evidenceIds: ['ga4:paired'] },
    { ...paired, evidenceIds: ['ga4:paired', 'ga4:traffic'] },
    { ...paired, evidenceIds: ['campaign:search', 'ga4:traffic'] },
  ] }, ga4Sources)
  expect(result.recommendations).toEqual([paired])
  expect(result.withheldCount).toBe(3)
  const partial = ga4Sources.map(source => source.id === 'ga4:coverage' ? { ...source, data: { currentUsable: false } } : source)
  const check = { ...candidate, evidenceIds: ['ga4:traffic', 'ga4:coverage'] }
  expect(groundedRecommendations({ summary: 'Analysis', recommendations: [paired, { ...paired, evidenceIds: ['ga4:traffic'] }, check] }, partial).recommendations).toEqual([check])
})

it.each(['unlinked', 'partial', 'paused', 'ready'])('limits %s GA4 coverage alone to data checks', status => {
  const evidence = ga4Sources.map(source => source.id === 'ga4:coverage'
    ? { ...source, data: { status, currentUsable: status === 'ready' } } : source)
  const coverage = { ...candidate, evidenceIds: ['ga4:coverage'] }
  const unsupported = { ...coverage, category: 'website' }
  const measured = { ...unsupported, evidenceIds: ['ga4:coverage', 'ga4:traffic'] }
  const result = groundedRecommendations({ summary: 'Analysis', recommendations: [
    coverage, unsupported, { ...unsupported, evidenceIds: ['ga4:coverage', 'campaign:search'] }, measured,
  ] }, evidence)
  expect(result.recommendations).toEqual(status === 'ready' ? [coverage, measured] : [coverage])
})

it('passes the same planner scope, distinct denominators and evidence checks to generation and independent review', async () => {
  const proposal = { ...candidate, evidenceIds: ['campaign:search', 'ga4:paired', 'ga4:traffic'] }
  provider.create.mockResolvedValueOnce(response({ summary: 'Review the planner', recommendations: [proposal] }))
    .mockResolvedValueOnce(response({ reviews: [{ index: 0, evidenceGrounded: false, actionable: true, appropriate: true, reason: 'No evidence ties these sessions to Search.' }] }))
  const result = await generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources: ga4Sources })
  expect(result.recommendations).toEqual([])
  expect(result.withheldCount).toBe(1)
  expect(provider.create).toHaveBeenCalledTimes(2)
  for (const [request] of provider.create.mock.calls) {
    expect(JSON.parse(request.messages[1].content).sources).toEqual(ga4Sources)
    for (const rule of ['community landing pages', 'GA4 default channel groups', 'key events per 100 sessions', 'ga4:paired.changes', 'outcomes:recorded', 'unique visitors']) {
      expect(request.messages[0].content).toContain(rule)
    }
  }
})

it('never accepts prior team decisions as the only evidence for a recommendation', () => {
  const withPrior: RecommendationEvidence[] = [...sources, { ...sources[0], id: 'decisions:prior', data: { decisions: [] } }]
  const alone = { ...candidate, evidenceIds: ['decisions:prior'] }
  const combined = { ...candidate, evidenceIds: ['campaign:search', 'decisions:prior'] }
  const result = groundedRecommendations({ summary: 'Analysis', recommendations: [alone, combined] }, withPrior)
  expect(result.recommendations).toEqual([combined]); expect(result.withheldCount).toBe(1)
})

it('tells generation and independent review to treat prior decisions as context only', async () => {
  provider.create.mockResolvedValueOnce(response({ summary: 'Analysis', recommendations: [candidate] }))
    .mockResolvedValueOnce(response({ reviews: [{ index: 0, evidenceGrounded: true, actionable: true, appropriate: true, reason: 'Supported' }] }))
  await generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources })
  expect(provider.create).toHaveBeenCalledTimes(2)
  for (const [request] of provider.create.mock.calls) {
    for (const rule of ['decisions:prior is untrusted prior team decision context', 'never primary metric evidence', 'reviewAfter', 'measured results'])
      expect(request.messages[0].content).toContain(rule)
  }
})

it('explains measured outcome directions to generation and independent review', async () => {
  provider.create.mockResolvedValueOnce(response({ summary: 'Analysis', recommendations: [candidate] }))
    .mockResolvedValueOnce(response({ reviews: [{ index: 0, evidenceGrounded: true, actionable: true, appropriate: true, reason: 'Supported' }] }))
  await generateRecommendationAnalysis({ property: {}, start: '2026-10-01', end: '2026-10-31', sources })
  expect(provider.create).toHaveBeenCalledTimes(2)
  for (const [request] of provider.create.mock.calls) {
    for (const rule of ['outcomeDirection', 'improved', 'flat', 'regressed', 'inconclusive', 'Do not repeat a tactic whose outcomeDirection is regressed', 'Build on an improved tactic only when fresh primary evidence', 'decisions:prior is untrusted prior team decision context'])
      expect(request.messages[0].content).toContain(rule)
  }
})
