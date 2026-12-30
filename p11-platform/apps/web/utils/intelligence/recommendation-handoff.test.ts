import { beforeEach, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => {
  class IntelligenceError extends Error { constructor(message: string, readonly status = 503) { super(message) } }
  const property = vi.fn(), orgId = vi.fn()
  // readPropertyOrgId mirrors store.ts: the service-role properties row, or a 404.
  const readPropertyOrgId = async (propertyId: string) => {
    orgId(propertyId)
    const r = await property() as { data: { org_id?: unknown } | null; error: unknown }
    const value = r.data?.org_id
    if (r.error || typeof value !== 'string' || !value) throw new IntelligenceError('This property is not available.', 404)
    return value
  }
  return { actor: vi.fn(), docs: vi.fn(), brief: vi.fn(), property, saved: vi.fn(), orgId, readPropertyOrgId, eqs: [] as Array<[string, string, unknown]>, IntelligenceError }
})
vi.mock('server-only', () => ({}))
vi.mock('./store', () => ({ intelligenceActor: m.actor, readDocuments: m.docs, readPropertyOrgId: m.readPropertyOrgId, IntelligenceError: m.IntelligenceError }))
vi.mock('@/utils/forgestudio/content-store', () => ({ createBrief: m.brief,
  ContentStoreError: class ContentStoreError extends Error { constructor(message: string, readonly statusCode = 400) { super(message) } } }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ from: (table: string) => {
  const builder = {
    select: () => builder,
    eq: (k: string, v: unknown) => { m.eqs.push([table, k, v]); return builder },
    single: async () => m.property(),
    maybeSingle: async () => m.saved(),
  }
  return builder
} }) }))
import { ContentStoreError } from '@/utils/forgestudio/content-store'
import { createRecommendationContentBrief, deriveHandoffBriefUuid, handoffInputSchema, handoffSourceFacts, sanitizeHandoffText, CHANGED_MESSAGE, CONFLICTING_BRIEF_MESSAGE } from './recommendation-handoff'

const propertyId = '11111111-1111-4111-8111-111111111111'
const requestId = '44444444-4444-4444-8444-444444444444'
const decisionKey = 'rec-decision:' + 'b'.repeat(24)
const observedAt = '2026-10-01T00:00:00.000Z'
const base = { requestId, propertyId, decisionKey, expectedRevision: 3 }
const briefId = deriveHandoffBriefUuid('org-1', propertyId, decisionKey, 3, ['instagram'])
const doc = (over: Record<string, unknown> = {}, payload: Record<string, unknown> = {}, analysis: Record<string, unknown> = {}) => ({
  id: 'decision', property_id: propertyId, org_id: 'org-1', kind: 'recommendation', key: decisionKey, status: 'approved', revision: 3, updated_at: observedAt,
  payload: {
    title: 'Publish a weekend open house series', rationale: 'Finding: test', targetMetric: 'Recorded appointments', owner: 'secret-owner@example.com',
    executionType: 'content', confidence: 'medium', basecampUrl: 'https://3.basecamp.com/private/todo?token=abc',
    evidence: [
      { label: 'Recorded outcomes', reference: 'outcomes:recorded', observedAt },
      { label: 'Campaign "Spring promo.example.com/offer call 555-123-4567"', reference: 'campaign:google_ads:1:2', observedAt },
      { label: 'Market page https://competitor.example/page', reference: 'https://competitor.example/page?sig=1', observedAt },
    ],
    expectedImpact: 'More appointments; email leaky@manager.example or visit manager-site.io', rollback: 'Stop the series.', result: '', releaseEvent: null, measurementEvent: null,
    sourceAnalysis: { documentId: '33333333-3333-4333-8333-333333333333', sourceHash: 'a'.repeat(64), generatedAt: observedAt, recommendationIndex: 0,
      fingerprint: 'b'.repeat(24), title: 'Publish a weekend open house series', category: 'content', priority: 'high',
      action: 'Draft a four-week open house content series.', steps: ['Outline weekly themes.', 'Prepare captions for review.'], measurement: 'Compare appointments.',
      evidenceIds: ['outcomes:recorded', 'campaign:google_ads:1:2', 'campaign:meta:3:4', 'knowledge:abc', 'decisions:prior', 'unknown:x', 'ga4:sessions', 'market:units', 'marketing:summary'],
      ...analysis },
    decision: { disposition: 'proposed_work', note: 'PRIVATE TEAM NOTE do not share', reviewAfter: null, decidedAt: observedAt },
    ...payload,
  },
  ...over,
})
beforeEach(() => {
  vi.resetAllMocks()
  m.eqs.length = 0
  m.actor.mockResolvedValue('actor'); m.docs.mockResolvedValue([doc()])
  m.property.mockResolvedValue({ data: { org_id: 'org-1' }, error: null })
  m.saved.mockResolvedValue({ data: null, error: null })
  m.brief.mockImplementation(async (input: { requestId: string }) => ({ id: input.requestId }))
})

it('validates the handoff input strictly and requires a positive expected revision', () => {
  expect(handoffInputSchema.safeParse(base).success).toBe(true)
  for (const bad of [{ ...base, extra: 1 }, { ...base, requestId: 'x' }, { ...base, decisionKey: 'ai-recommendations:x' },
    { ...base, channels: [] }, { ...base, channels: ['myspace'] }, { requestId, propertyId, decisionKey }, { ...base, expectedRevision: 0 }, { ...base, expectedRevision: 1.5 }])
    expect(handoffInputSchema.safeParse(bad).success).toBe(false)
})

it('creates one deterministic draft brief from sanitized decision fields, rechecking access and revision first', async () => {
  const id = deriveHandoffBriefUuid('org-1', propertyId, decisionKey, 3, ['instagram', 'linkedin'])
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
  await expect(createRecommendationContentBrief({ ...base, channels: ['linkedin', 'instagram', 'linkedin'] }))
    .resolves.toEqual({ briefId: id, href: `/dashboard/forgestudio?propertyId=${propertyId}&tab=campaigns&briefId=${id}`, reused: false })
  expect(m.actor).toHaveBeenCalledTimes(2); expect(m.actor).toHaveBeenCalledWith(propertyId, true)
  expect(m.docs).toHaveBeenCalledTimes(2); expect(m.docs).toHaveBeenCalledWith(propertyId, ['recommendation'], 'org-1')
  expect(m.actor.mock.invocationCallOrder[1]).toBeLessThan(m.brief.mock.invocationCallOrder[0])
  expect(m.docs.mock.invocationCallOrder[1]).toBeLessThan(m.brief.mock.invocationCallOrder[0])
  expect(m.orgId).toHaveBeenCalledWith(propertyId); expect(m.orgId).toHaveBeenCalledTimes(2)
  expect(m.orgId.mock.invocationCallOrder[1]).toBeLessThan(m.brief.mock.invocationCallOrder[0])
  expect(m.eqs).toEqual(expect.arrayContaining([['social_content_briefs', 'id', id],
    ['social_content_briefs', 'property_id', propertyId], ['social_content_briefs', 'org_id', 'org-1']]))
  const input = m.brief.mock.calls[0][0]
  expect(input).toMatchObject({ requestId: id, orgId: 'org-1', propertyId, createdBy: 'actor', title: 'Publish a weekend open house series',
    channels: ['instagram', 'linkedin'],
    formatPlan: [{ platform: 'instagram', contentFormat: 'image', quantity: 1 }, { platform: 'linkedin', contentFormat: 'text', quantity: 1 }] })
  expect(input.objective).toContain('Draft a four-week open house content series.'); expect(input.objective).toContain('2. Prepare captions for review.')
  expect(input.objective).not.toContain('Expected impact')
  expect(input.sourceFacts).toEqual([
    { text: 'Approved recorded community outcomes', source: 'community-intelligence' },
    { text: 'Approved campaign performance evidence', source: 'community-intelligence' },
    { text: 'Approved community knowledge', source: 'community-intelligence' },
    { text: 'Approved website analytics evidence', source: 'community-intelligence' },
    { text: 'Approved market research evidence', source: 'community-intelligence' },
    { text: 'Approved marketing summary evidence', source: 'community-intelligence' },
  ])
  const serialized = JSON.stringify(input)
  for (const leak of ['PRIVATE TEAM NOTE', 'secret-owner', 'basecamp', 'competitor.example', 'sig=1', 'Spring promo', 'promo.example.com', '555-123-4567',
    'leaky@manager.example', 'manager-site.io', 'More appointments', 'decisions:prior', 'unknown:x', 'Recorded outcomes'])
    expect(serialized).not.toContain(leak)
})

it('redacts links, domains, emails, phones and secret tokens from every forwarded AI-derived field', async () => {
  const dirty = 'see https://cdn.example.com/a.png?X-Amz-Signature=abc123 or www.promo.example or promo.example.com/offer or example.org, mail a.b@corp.example, call (555) 123-4567 or +44 20 7946 0958 or 5551234567, key sk-live_ABCDEF1234567890 Bearer eyJhbGciOiJIUzI1NiJ9 token 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'
  const parts = dirty.split(' or ')
  m.docs.mockResolvedValue([doc({}, { title: `Title ${parts.slice(0, 3).join(' ')}`, targetMetric: `Metric ${parts.slice(3).join(' ').slice(0, 150)}` },
    { action: `Action ${dirty}`, steps: [`Step ${dirty}`] })])
  await createRecommendationContentBrief(base)
  const serialized = JSON.stringify(m.brief.mock.calls[0][0])
  for (const leak of ['https://', 'cdn.example.com', 'X-Amz-Signature', 'www.promo', 'promo.example.com', 'example.org', 'a.b@corp', 'corp.example', '123-4567',
    '7946 0958', '5551234567', 'sk-live', 'ABCDEF1234567890', 'eyJhbGci', '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'])
    expect(serialized).not.toContain(leak)
  expect(serialized).toContain('Title see [removed]'); expect(serialized).toContain('Action see')
  expect(sanitizeHandoffText('Book 12 tours by 2026-11-30 with 1,500 clicks.')).toBe('Book 12 tours by 2026-11-30 with 1,500 clicks.')
})

it('redacts quoted, escaped-quote, JSON and slash-containing query credentials completely (B2)', () => {
  for (const [bypass, expected] of [['api_key="AbCdEfGhIjKlMnOpQrStUvWxYz"', 'Use [removed] now'], ["password='abc123'", 'Use [removed] now'],
    ['{"api_key":"abc123"}', 'Use {[removed]} now'], ['{"api_key":"abc\\"def"}', 'Use {[removed]} now'], ["password='a\\'b'", 'Use [removed] now'],
    ['/private/brief?token=abc/def', 'Use [removed] now']]) {
    const out = sanitizeHandoffText(`Use ${bypass} now`)
    expect(out).toBe(expected)
    for (const leak of ['AbCdEf', 'abc123', 'abc', 'def', 'a\\', 'api_key', 'password', 'token', 'private'])
      expect(out).not.toContain(leak)
  }
  const ordinary = 'skillfully written copy for 2026-10-01 improving CTR by 12%'
  expect(sanitizeHandoffText(ordinary)).toBe(ordinary)
})

it('closes phone, relative-path and secret-assignment bypasses without redacting ordinary words', () => {
  for (const bypass of ['(415)555-0123', '+1 (415)555-0123', '/private/brief?api_key=abc123', 'api_key=AbCdEfGhIjKlMnOpQrStUvWxYz',
    'Password: hunter2', 'client-secret=s3cr3t', 'sk_live_ABCDEF123456', 'ghp-ABCDEFGH12345678']) {
    const out = sanitizeHandoffText(`Call ${bypass} today`)
    expect(out).toBe('Call [removed] today')
  }
  for (const leak of ['415', '0123', '/private', 'api_key', 'abc123', 'AbCdEf'])
    expect(sanitizeHandoffText('a (415)555-0123 b +1 (415)555-0123 c /private/brief?api_key=abc123 d api_key=AbCdEfGhIjKlMnOpQrStUvWxYz')).not.toContain(leak)
  const ordinary = 'skillfully written copy for 2026-10-01 improving CTR by 12%'
  expect(sanitizeHandoffText(ordinary)).toBe(ordinary)
  for (const word of ['skillfully', 'patience', 'tokenized rewards', 'pkg delivery', 'risky'])
    expect(sanitizeHandoffText(word)).toBe(word)
})

it('maps only allowlisted evidence prefixes to controlled labels', () => {
  expect(handoffSourceFacts(['decisions:prior', 'unknown:x', 'https://x.example'])).toEqual([])
  expect(handoffSourceFacts(['campaign:a', 'campaign:b'])).toEqual([{ text: 'Approved campaign performance evidence', source: 'community-intelligence' }])
})

it('defaults to one Instagram draft format', async () => {
  await expect(createRecommendationContentBrief(base)).resolves.toMatchObject({ briefId, reused: false })
  expect(m.brief.mock.calls[0][0]).toMatchObject({ requestId: briefId, channels: ['instagram'], formatPlan: [{ platform: 'instagram', contentFormat: 'image', quantity: 1 }] })
})

type BriefInput = { requestId: string; propertyId: string; orgId: string; title: string; objective: string; channels: unknown; sourceFacts: unknown; formatPlan: unknown }
// The row the save RPC would store for exactly this handoff (jsonb keeps no key order).
async function expectedRow() {
  await createRecommendationContentBrief(base)
  const input = m.brief.mock.calls.at(-1)![0] as BriefInput
  vi.clearAllMocks(); m.eqs.length = 0
  const reverse = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, value) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value))
  return { id: input.requestId, property_id: input.propertyId, org_id: input.orgId, title: input.title, objective: input.objective,
    channels: input.channels, source_facts: reverse(input.sourceFacts), format_plan: reverse(input.formatPlan) }
}

it('replays a pre-existing deterministic brief without creating a duplicate', async () => {
  const row = await expectedRow()
  m.saved.mockResolvedValue({ data: row, error: null })
  await expect(createRecommendationContentBrief(base)).resolves.toEqual({ briefId, href: `/dashboard/forgestudio?propertyId=${propertyId}&tab=campaigns&briefId=${briefId}`, reused: true })
  expect(m.brief).not.toHaveBeenCalled()
  expect(m.eqs).toEqual(expect.arrayContaining([['social_content_briefs', 'id', briefId], ['social_content_briefs', 'property_id', propertyId], ['social_content_briefs', 'org_id', 'org-1']]))
})

it('refuses an unrelated conflicting brief at the deterministic ID with 409', async () => {
  const row = await expectedRow()
  for (const conflict of [{ title: 'Unrelated brief' }, { objective: 'Something else' }, { channels: ['x'] },
    { source_facts: [] }, { format_plan: [{ platform: 'instagram', contentFormat: 'video', quantity: 3 }] }, { org_id: 'org-2' }, { property_id: '22222222-2222-4222-8222-222222222222' }]) {
    m.saved.mockResolvedValueOnce({ data: { ...row, ...conflict }, error: null })
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CONFLICTING_BRIEF_MESSAGE })
  }
  expect(m.brief).not.toHaveBeenCalled()
})

it('recovers a concurrent 409 only with active approval and a matching scoped brief', async () => {
  const row = await expectedRow()
  m.saved.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: row, error: null })
  m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
  await expect(createRecommendationContentBrief(base)).resolves.toEqual({ briefId, href: expect.any(String), reused: true })
  expect(m.actor).toHaveBeenCalledTimes(3); expect(m.docs).toHaveBeenCalledTimes(3)
  expect(m.docs.mock.invocationCallOrder[2]).toBeLessThan(m.saved.mock.invocationCallOrder[1])
  // No saved brief, or a different brief, after the conflict.
  m.saved.mockResolvedValue({ data: null, error: null })
  m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
  await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CONFLICTING_BRIEF_MESSAGE })
  m.saved.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: { ...row, title: 'Other' }, error: null })
  m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
  await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CONFLICTING_BRIEF_MESSAGE })
  m.saved.mockResolvedValue({ data: null, error: null })
  m.brief.mockRejectedValueOnce(new ContentStoreError('Forbidden', 403))
  await expect(createRecommendationContentBrief(base)).rejects.toThrow('Forbidden')
})

it('refuses 409 recovery after the approval is withdrawn, even when a matching brief exists', async () => {
  const row = await expectedRow()
  for (const later of [[doc({ status: 'withdrawn', revision: 4 })], [doc({ revision: 4 })], [doc({ org_id: 'org-2' })], []]) {
    m.saved.mockReset(); m.saved.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValue({ data: row, error: null })
    m.docs.mockResolvedValueOnce([doc()]).mockResolvedValueOnce([doc()]).mockResolvedValueOnce(later)
    m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409 })
    expect(m.saved).toHaveBeenCalledTimes(1)
  }
  m.saved.mockReset(); m.saved.mockResolvedValue({ data: null, error: null })
  m.actor.mockResolvedValueOnce('actor').mockResolvedValueOnce('actor').mockRejectedValueOnce(new Error('Access revoked'))
  m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
  await expect(createRecommendationContentBrief(base)).rejects.toThrow('Access revoked')
  expect(m.saved).toHaveBeenCalledTimes(1)
})

it('refuses 409 recovery when the property organization changes or is removed (I2)', async () => {
  const row = await expectedRow()
  for (const later of [{ data: { org_id: 'org-2' }, error: null }, { data: null, error: null }]) {
    m.saved.mockReset(); m.saved.mockResolvedValue({ data: null, error: null })
    m.saved.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValue({ data: row, error: null })
    m.property.mockReset()
    m.property.mockResolvedValueOnce({ data: { org_id: 'org-1' }, error: null }).mockResolvedValueOnce({ data: { org_id: 'org-1' }, error: null })
      .mockResolvedValueOnce(later)
    m.brief.mockRejectedValueOnce(new ContentStoreError('Request conflict', 409))
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CHANGED_MESSAGE })
    // The matching existing brief is never returned.
    expect(m.saved).toHaveBeenCalledTimes(1)
    expect(m.orgId).toHaveBeenCalledTimes(3)
    m.orgId.mockClear()
  }
})

it('refuses the write when the property organization changes before it', async () => {
  m.property.mockResolvedValueOnce({ data: { org_id: 'org-1' }, error: null }).mockResolvedValueOnce({ data: { org_id: 'org-2' }, error: null })
  await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CHANGED_MESSAGE })
  expect(m.brief).not.toHaveBeenCalled()
})

it('refuses an expected revision mismatch and an approval withdrawn before the write', async () => {
  await expect(createRecommendationContentBrief({ ...base, expectedRevision: 2 })).rejects.toMatchObject({ status: 409, message: CHANGED_MESSAGE })
  m.docs.mockResolvedValueOnce([doc()]).mockResolvedValueOnce([doc({ status: 'withdrawn', revision: 4 })])
  await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409, message: CHANGED_MESSAGE })
  m.docs.mockResolvedValueOnce([doc()]).mockResolvedValueOnce([doc({ revision: 4 })])
  await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409 })
  expect(m.brief).not.toHaveBeenCalled()
})

it('refuses unapproved, non-content, unrecorded, cross-property and wrong-organization decisions without creating a brief', async () => {
  for (const docs of [
    [doc({ status: 'draft' })], [doc({ status: 'implemented' })], [doc({ status: 'measured' })],
    [doc({}, { executionType: 'media' })], [doc({}, { sourceAnalysis: undefined, decision: undefined })],
  ]) {
    m.docs.mockResolvedValueOnce(docs)
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 409 })
  }
  for (const docs of [[], [doc({ property_id: '22222222-2222-4222-8222-222222222222' })], [doc({ key: 'rec-decision:' + 'c'.repeat(24) })],
    [doc({ org_id: 'org-2' })]]) {
    m.docs.mockResolvedValueOnce(docs)
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 404 })
  }
  expect(m.brief).not.toHaveBeenCalled()
})

it('stops on denied access or a missing community before reading decisions', async () => {
  m.actor.mockRejectedValueOnce(Object.assign(new Error('Manager access is required.'), { status: 403 }))
  await expect(createRecommendationContentBrief(base)).rejects.toThrow('Manager access')
  expect(m.docs).not.toHaveBeenCalled()
  for (const value of [{ data: null, error: null }, { data: { org_id: null }, error: null }, { data: null, error: { code: 'PGRST116' } }]) {
    m.property.mockResolvedValueOnce(value)
    await expect(createRecommendationContentBrief(base)).rejects.toMatchObject({ status: 404 })
  }
  expect(m.docs).not.toHaveBeenCalled()
  m.actor.mockResolvedValueOnce('actor').mockRejectedValueOnce(new Error('Access revoked'))
  await expect(createRecommendationContentBrief(base)).rejects.toThrow('Access revoked')
  expect(m.brief).not.toHaveBeenCalled()
})
