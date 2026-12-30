import { beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown> & { id: string; property_id: string; kind: string; key: string; status: string; revision: number; payload: unknown; updated_at: string }
type Change = { id: string; property_id: string; org_id: string; actor_id: string; input: unknown; result: unknown }
const db = vi.hoisted(() => ({
  docs: [] as Row[], changes: new Map<string, Change>(), changeFilters: [] as Array<Array<[string, unknown]>>, calls: [] as Array<{ p_id: string; p_input: Record<string, unknown> }>,
  user: 'actor' as string | null, access: vi.fn(), seq: 0, orgId: 'org-1' as string | null, beforeRpc: null as null | ((args: { p_id: string; p_actor_id: string; p_property_id: string; p_input: Record<string, unknown> }) => void),
}))

// Canonical jsonb-style equality (key order independent), as in decide_property_intelligence.
const canon = (v: unknown): string => Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter(k => (v as Record<string, unknown>)[k] !== undefined).map(k => `${k}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v)

function query(table: string) {
  const filters: Array<[string, unknown]> = []
  const run = () => {
    if (table === 'property_intelligence_changes') {
      const id = filters.find(([k]) => k === 'id')?.[1] as string
      db.changeFilters.push([...filters])
      const row = db.changes.get(id)
      // Honor every PostgREST filter, so cross-actor and cross-property rows stay invisible.
      return { data: row && filters.every(([k, v]) => (row as Record<string, unknown>)[k] === v) ? row : null, error: null }
    }
    if (table === 'properties') {
      const id = filters.find(([k]) => k === 'id')?.[1]
      return { data: id && db.orgId ? { org_id: db.orgId } : null, error: null }
    }
    // Rows default to the property's organization; honor every equality filter (property and org).
    const rows = db.docs.map(d => ({ org_id: 'org-1', ...d }) as Row)
    return { data: rows.filter(d => filters.every(([k, v]) => (d as Record<string, unknown>)[k] === v)), error: null }
  }
  const builder = {
    select: () => builder, order: () => builder, limit: () => builder, in: () => builder,
    eq: (k: string, v: unknown) => { filters.push([k, v]); return builder },
    maybeSingle: async () => run(),
    then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(run()).then(resolve, reject),
  }
  return builder
}
async function rpc(name: string, args: { p_id: string; p_actor_id: string; p_property_id: string; p_input: Record<string, unknown> }) {
  if (name === 'team_member_view') return { data: { accessBlocked: false }, error: null }
  if (name !== 'decide_property_intelligence') throw new Error('unexpected rpc ' + name)
  const hook = db.beforeRpc; db.beforeRpc = null; hook?.(args)
  const input = JSON.parse(JSON.stringify(args.p_input))
  db.calls.push({ p_id: args.p_id, p_input: input })
  const old = db.changes.get(args.p_id)
  if (old) {
    if (old.property_id !== args.p_property_id || old.actor_id !== args.p_actor_id || canon(old.input) !== canon(input)) return { data: { state: 'request_conflict' }, error: null }
    return { data: { ...(old.result as object), state: 'replayed' }, error: null }
  }
  let doc = db.docs.find(d => d.property_id === args.p_property_id && d.kind === input.kind && d.key === input.key)
  if ((doc?.revision ?? 0) !== input.expectedRevision) return { data: { state: 'changed' }, error: null }
  if (input.operation === 'save') {
    if (doc && ['implemented', 'measured'].includes(doc.status)) return { data: { state: 'frozen' }, error: null }
    if (!doc) {
      doc = { id: `00000000-0000-4000-8000-${String(++db.seq).padStart(12, '0')}`, property_id: args.p_property_id, org_id: db.orgId ?? 'org-1', kind: input.kind, key: input.key, status: 'draft', revision: 1, payload: input.payload, updated_at: new Date().toISOString(), locked: false, actor_id: args.p_actor_id } as Row
      db.docs.push(doc)
    } else Object.assign(doc, { payload: input.payload, status: 'draft', revision: doc.revision + 1 })
  } else if (input.operation === 'dismiss') {
    if (!doc || !['draft', 'approved'].includes(doc.status)) return { data: { state: 'invalid_transition' }, error: null }
    Object.assign(doc, { status: 'dismissed', revision: doc.revision + 1 })
  } else if (input.operation === 'approve') {
    if (!doc || doc.status !== 'draft') return { data: { state: 'invalid_transition' }, error: null }
    Object.assign(doc, { status: 'approved', revision: doc.revision + 1 })
  } else if (input.operation === 'measure') {
    // Mirrors the SQL transition: only result, measurement action and the optional closed-enum direction change.
    if (!doc || doc.status !== 'implemented') return { data: { state: 'invalid_transition' }, error: null }
    const { outcomeDirection: _previous, ...kept } = doc.payload as Record<string, unknown>
    void _previous
    Object.assign(doc, { status: 'measured', revision: doc.revision + 1, payload: { ...kept, ...input.payload } })
  } else return { data: { state: 'invalid_transition' }, error: null }
  const result = { state: 'saved', document: JSON.parse(JSON.stringify(doc)) }
  db.changes.set(args.p_id, { id: args.p_id, property_id: args.p_property_id, org_id: db.orgId ?? 'org-1', actor_id: args.p_actor_id, input, result })
  return { data: result, error: null }
}
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: () => ({ rpc, from: query }) }))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: db.user ? { id: db.user } : null }, error: null }) } }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess: db.access, validatePropertyManagerAccess: db.access }))

import { recommendationSchema, type Document } from './contracts'
import {
  DECISION_STATE_LABELS, deriveDecisionRequestUuid, effectiveRecommendationDecisionState, recommendationDecisionKey,
  recommendationFingerprint, recordDecisionInputSchema,
} from './recommendation-decisions-shared'
import { recordRecommendationDecision } from './recommendation-decisions'
import { saveDocument } from './store'

const propertyId = '11111111-1111-4111-8111-111111111111'
const otherProperty = '22222222-2222-4222-8222-222222222222'
const sourceId = '33333333-3333-4333-8333-333333333333'
const observedAt = '2026-12-01T12:00:00.000Z'
const rec = {
  title: 'Verify Search conversion measurement', priority: 'high', category: 'data', finding: 'Search reports $500 spend and zero conversions.',
  rationale: 'Recorded results do not establish inquiries.', action: 'Test the inquiry event.', steps: ['Submit a consented test inquiry.'],
  targetMetric: 'Verified inquiry events', measurement: 'One test inquiry produces one event.', expectedImpact: 'Better measurement.',
  rollback: 'Remove the test event.', confidence: 'medium', limitations: ['Zero conversions is not zero inquiries.'], evidenceIds: ['campaign:search', 'campaign:search', 'outcomes:recorded'],
}
const generation = {
  version: 1, model: 'test', sourceHash: 'a'.repeat(64), start: '2026-11-01', end: '2026-11-30', generatedAt: observedAt,
  summary: 'One recommendation.', withheldCount: 0, recommendations: [rec],
  sources: [
    { id: 'campaign:search', label: 'Google search', reference: 'campaign:google_ads:1:2', observedAt, data: { spend: 500 } },
    { id: 'outcomes:recorded', label: 'Recorded outcomes', reference: 'outcomes:recorded', observedAt, data: {} },
  ],
}
const analysis = (over: Partial<Row> = {}): Row => ({ id: sourceId, property_id: propertyId, kind: 'recommendation', key: 'ai-recommendations:' + 'a'.repeat(64), status: 'draft', revision: 1, payload: { generation }, updated_at: observedAt, locked: false, actor_id: 'ai', ...over })
const fp = recommendationFingerprint(rec as never)
const key = recommendationDecisionKey(fp)
const requestId = '44444444-4444-4444-8444-444444444444'
const base = { requestId, propertyId, sourceDocumentId: sourceId, recommendationIndex: 0, disposition: 'proposed_work', reason: 'Worth testing first', expectedRevision: 0 }
const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10)

beforeEach(() => {
  db.docs = [analysis()]; db.changes = new Map(); db.changeFilters = []; db.calls = []; db.user = 'actor'; db.seq = 0; db.beforeRpc = null; db.orgId = 'org-1'
  db.access.mockReset(); db.access.mockResolvedValue({ authorized: true })
})

describe('shared decision helpers', () => {
  it('fingerprints category, title and metric with normalized whitespace and case', () => {
    expect(fp).toMatch(/^[a-f0-9]{24}$/)
    expect(recommendationFingerprint({ category: 'data', title: '  verify   SEARCH conversion measurement ', targetMetric: 'verified inquiry EVENTS' })).toBe(fp)
    expect(recommendationFingerprint({ category: 'media', title: rec.title, targetMetric: rec.targetMetric })).not.toBe(fp)
    expect(key).toBe('rec-decision:' + fp)
  })
  it('derives one effective state for every saved status and pending disposition', () => {
    const d = (status: Document['status'], disposition?: string) => ({ status, payload: disposition ? { decision: { disposition } } : {} })
    expect([
      d('measured'), d('implemented'), d('approved'), d('dismissed'), d('withdrawn'),
      d('draft', 'deferred'), d('draft', 'rejected'), d('draft', 'proposed_work'), d('draft'),
    ].map(effectiveRecommendationDecisionState)).toEqual(['measured', 'implemented', 'approved', 'rejected', 'withdrawn', 'deferred', 'reject_pending', 'proposed_work', 'proposed_work'])
    expect(Object.keys(DECISION_STATE_LABELS)).toHaveLength(8)
  })
  it('derives deterministic, distinct RFC 4122-shaped request ids per step', () => {
    const save = deriveDecisionRequestUuid(requestId, 'save'), dismiss = deriveDecisionRequestUuid(requestId, 'dismiss')
    expect(save).toBe(deriveDecisionRequestUuid(requestId, 'save')); expect(save).not.toBe(dismiss)
    for (const id of [save, dismiss]) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(deriveDecisionRequestUuid('55555555-5555-4555-8555-555555555555', 'save')).not.toBe(save)
  })
  it('validates the decision input strictly', () => {
    expect(recordDecisionInputSchema.safeParse(base).success).toBe(true)
    for (const bad of [{ ...base, extra: 1 }, { ...base, reason: 'no' }, { ...base, basecampUrl: 'https://u:p@basecamp.com/x' }, { ...base, basecampUrl: 'javascript:alert(1)' }, { ...base, recommendationIndex: 8 }])
      expect(recordDecisionInputSchema.safeParse(bad).success).toBe(false)
    expect(recordDecisionInputSchema.safeParse({ ...base, basecampUrl: '' }).success).toBe(true)
  })
})

describe('recordRecommendationDecision', () => {
  it('readDocuments resolves the property organization and drops same-property rows from another organization', async () => {
    const { readDocuments } = await import('./store')
    db.docs = [analysis(), analysis({ id: 'foreign', org_id: 'org-2' })]
    const docs = await readDocuments(propertyId, ['recommendation'])
    expect(docs.map(d => d.id)).toEqual([sourceId])
    expect(docs.every(d => d.org_id === 'org-1')).toBe(true)
    db.orgId = null
    await expect(readDocuments(propertyId)).rejects.toMatchObject({ status: 404 })
  })
  it('rejects a same-property source analysis saved under another organization', async () => {
    db.docs = [analysis({ org_id: 'org-2' })]
    await expect(recordRecommendationDecision(base)).rejects.toMatchObject({ status: 404 })
    expect(db.calls).toEqual([])
  })
  it('rejects missing, cross-property and invalid source analyses and bad indexes with 404', async () => {
    for (const docs of [[], [analysis({ property_id: otherProperty })], [analysis({ key: 'manual' })], [analysis({ payload: { generation: { ...generation, version: 2 } } })]]) {
      db.docs = docs
      await expect(recordRecommendationDecision(base)).rejects.toMatchObject({ status: 404 })
    }
    db.docs = [analysis()]
    await expect(recordRecommendationDecision({ ...base, recommendationIndex: 1 })).rejects.toMatchObject({ status: 404 })
    expect(db.calls).toEqual([])
  })
  it('requires a current revisit date for deferrals', async () => {
    await expect(recordRecommendationDecision({ ...base, disposition: 'deferred' })).rejects.toMatchObject({ status: 400 })
    await expect(recordRecommendationDecision({ ...base, disposition: 'deferred', reviewAfter: '2020-01-01' })).rejects.toMatchObject({ status: 400 })
    expect(db.calls).toEqual([])
  })
  it('refuses to change implemented or measured decisions', async () => {
    for (const status of ['implemented', 'measured']) {
      db.docs = [analysis(), { ...analysis(), id: '66666666-6666-4666-8666-666666666666', key, status, revision: 4, payload: {} }]
      await expect(recordRecommendationDecision({ ...base, expectedRevision: 4 })).rejects.toMatchObject({ status: 409 })
    }
    expect(db.calls).toEqual([])
  })
  it('records proposed work once with server-resolved evidence and provenance', async () => {
    const result = await recordRecommendationDecision({ ...base, owner: 'Leasing team', basecampUrl: 'https://3.basecamp.com/1/buckets/2/todos/3', reviewAfter: future })
    expect(db.calls).toHaveLength(1)
    const [{ p_id, p_input }] = db.calls
    expect(p_id).toBe(deriveDecisionRequestUuid(requestId, 'save'))
    expect(p_input).toMatchObject({ kind: 'recommendation', key, operation: 'save', expectedRevision: 0, reason: 'Worth testing first' })
    const payload = recommendationSchema.parse(p_input.payload)
    expect(payload).toMatchObject({ owner: 'Leasing team', executionType: 'data', confidence: 'medium', releaseEvent: null, result: '',
      evidence: [{ label: 'Google search', reference: 'campaign:google_ads:1:2', observedAt }, { label: 'Recorded outcomes', reference: 'outcomes:recorded', observedAt }],
      sourceAnalysis: { documentId: sourceId, sourceHash: generation.sourceHash, recommendationIndex: 0, fingerprint: fp, priority: 'high' },
      decision: { disposition: 'proposed_work', note: 'Worth testing first', reviewAfter: null } })
    expect(payload.rationale).toContain('Measurement: One test inquiry')
    expect(result.document.status).toBe('draft')
  })
  it('records a deferral once with its revisit date', async () => {
    await recordRecommendationDecision({ ...base, disposition: 'deferred', reviewAfter: future })
    expect(db.calls).toHaveLength(1)
    expect(db.calls[0].p_input.payload).toMatchObject({ owner: 'Marketing team', decision: { disposition: 'deferred', reviewAfter: future } })
  })
  it('rejects with a save then a dismiss, rechecking authority before the second step', async () => {
    const result = await recordRecommendationDecision({ ...base, disposition: 'rejected' })
    expect(db.calls.map(c => [c.p_id, c.p_input.operation, c.p_input.expectedRevision])).toEqual([
      [deriveDecisionRequestUuid(requestId, 'save'), 'save', 0], [deriveDecisionRequestUuid(requestId, 'dismiss'), 'dismiss', 1],
    ])
    expect(result.document.status).toBe('dismissed')
    expect(db.access).toHaveBeenCalledTimes(2)
  })
  it('does not dismiss when authority is revoked between the two steps', async () => {
    db.access.mockResolvedValueOnce({ authorized: true }).mockResolvedValueOnce({ authorized: false })
    await expect(recordRecommendationDecision({ ...base, disposition: 'rejected' })).rejects.toMatchObject({ status: 403 })
    expect(db.calls.map(c => c.p_input.operation)).toEqual(['save'])
  })
  it('replays a retried request with the recorded decision time instead of conflicting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-29T10:00:00Z'))
      await recordRecommendationDecision({ ...base, disposition: 'rejected' })
      vi.setSystemTime(new Date('2026-12-29T10:05:00Z'))
      const retry = await recordRecommendationDecision({ ...base, disposition: 'rejected' })
      expect(retry).toMatchObject({ state: 'replayed', document: { status: 'dismissed' } })
      expect(db.calls).toHaveLength(4)
      expect((db.calls[2].p_input.payload as { decision: { decidedAt: string } }).decision.decidedAt).toBe('2026-12-29T10:00:00.000Z')
      expect(db.docs.find(d => d.key === key)).toMatchObject({ status: 'dismissed', revision: 2 })
      // A different decision under the same request id is still a conflict.
      await expect(recordRecommendationDecision({ ...base, disposition: 'rejected', reason: 'Another reason' })).rejects.toMatchObject({ status: 409 })
    } finally { vi.useRealTimers() }
  })
  it('returns an already dismissed save result without another dismiss', async () => {
    // Seed the save change so its replay reports a dismissed document.
    const saveId = deriveDecisionRequestUuid(requestId, 'save')
    await recordRecommendationDecision({ ...base, disposition: 'rejected' })
    const change = db.changes.get(saveId)!
    db.changes.set(saveId, { ...change, result: { ...(change.result as object), document: { ...db.docs.find(d => d.key === key) } } })
    db.calls = []
    const result = await recordRecommendationDecision({ ...base, disposition: 'rejected' })
    expect(result.document.status).toBe('dismissed')
    expect(db.calls.map(c => c.p_input.operation)).toEqual(['save'])
  })
})

describe('saveDocument provenance protection', () => {
  const actor = 'actor'
  const command = (over: Record<string, unknown>) => ({ requestId, propertyId, kind: 'recommendation' as const, key, expectedRevision: 1, operation: 'save' as const, reason: 'Manual change', ...over })
  it('blocks every manual operation on generated AI snapshots', async () => {
    for (const operation of ['save', 'approve', 'dismiss', 'withdraw', 'implement', 'measure'] as const)
      await expect(saveDocument(actor, command({ key: 'ai-recommendations:' + 'a'.repeat(64), operation, payload: { generation } }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('cannot be modified manually') })
    expect(db.calls).toEqual([])
  })
  it('blocks manual creation, altered provenance and provenance injection', async () => {
    const valid = (await recordRecommendationDecision(base)).document
    db.calls = []
    const payload = valid.payload as Record<string, Record<string, unknown>>
    await expect(saveDocument(actor, command({ key: 'rec-decision:' + 'b'.repeat(24), expectedRevision: 0, payload }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('AI analysis card') })
    await expect(saveDocument(actor, command({ payload: { ...payload, sourceAnalysis: { ...payload.sourceAnalysis, priority: 'low' } } }))).rejects.toMatchObject({ message: 'Saved AI provenance cannot be altered.' })
    await expect(saveDocument(actor, command({ key: 'manual-draft', expectedRevision: 0, payload }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('only be created from an AI analysis card') })
    expect(db.calls).toEqual([])
    // Editing owner and links while keeping provenance is allowed.
    await expect(saveDocument(actor, command({ payload: { ...payload, owner: 'Web team' } }))).resolves.toMatchObject({ state: 'saved' })
  })
})

describe('manual lifecycle allowlist (B2, I1, I3)', () => {
  const actor = 'actor'
  const command = (over: Record<string, unknown>) => ({ requestId: '55555555-5555-4555-8555-555555555555', propertyId, kind: 'recommendation' as const, key, expectedRevision: 1, operation: 'save' as const, reason: 'Manual change', ...over })
  const record = async (over: Record<string, unknown> = {}) => {
    const document = (await recordRecommendationDecision({ ...base, ...over })).document
    db.calls = []
    return { document, payload: document.payload as Record<string, unknown> }
  }
  it('blocks all eight manual operations on generated AI snapshots', async () => {
    for (const operation of ['save', 'approve', 'withdraw', 'lock', 'unlock', 'implement', 'measure', 'dismiss'] as const)
      await expect(saveDocument(actor, command({ key: 'ai-recommendations:' + 'a'.repeat(64), operation, payload: { generation } }))).rejects.toMatchObject({ status: 409 })
    expect(db.calls).toEqual([])
  })
  it('fails closed when a manual save forges protected fields or a premature result', async () => {
    const { payload } = await record()
    const forged: Array<Record<string, unknown>> = [
      { evidence: [{ label: 'Forged', reference: 'forged', observedAt }] }, { title: 'Forged title' }, { rationale: 'Forged rationale' },
      { targetMetric: 'Forged metric' }, { confidence: 'high' }, { executionType: 'media' },
      { decision: { ...(payload.decision as object), note: 'Forged note' } },
      { result: 'Premature result' }, { measurementEvent: '77777777-7777-4777-8777-777777777777' },
    ]
    for (const over of forged) await expect(saveDocument(actor, command({ payload: { ...payload, ...over } }))).rejects.toMatchObject({ status: 409 })
    expect(db.calls).toEqual([])
  })
  it('rebuilds a manual save from the saved decision, copying only the five editable fields', async () => {
    const { payload } = await record()
    const releaseEvent = '88888888-8888-4888-8888-888888888888'
    await expect(saveDocument(actor, command({ payload: { ...payload, owner: 'Web team', basecampUrl: 'https://3.basecamp.com/9', releaseEvent, expectedImpact: 'New impact', rollback: 'New rollback' } }))).resolves.toMatchObject({ state: 'saved' })
    const sent = db.calls[0].p_input.payload as Record<string, unknown>
    expect(sent).toEqual({ ...payload, owner: 'Web team', basecampUrl: 'https://3.basecamp.com/9', releaseEvent, expectedImpact: 'New impact', rollback: 'New rollback', result: '', measurementEvent: null })
  })
  it('blocks manual saves outside adopted proposed work', async () => {
    for (const [disposition, extra] of [['deferred', { reviewAfter: future }], ['rejected', {}]] as const) {
      db.docs = [analysis()]; db.changes = new Map()
      const requestId = disposition === 'deferred' ? '66666666-6666-4666-8666-666666666666' : '77777777-7777-4777-8777-777777777777'
      const { document, payload } = await record({ requestId, disposition, ...extra })
      if (disposition === 'rejected') Object.assign(db.docs.find(d => d.key === key)!, { status: 'draft' }) // simulate an unfinished rejection
      await expect(saveDocument(actor, command({ expectedRevision: document.revision, payload: { ...payload, owner: 'Web team' } }))).rejects.toMatchObject({ status: 409 })
    }
    for (const status of ['dismissed', 'withdrawn']) {
      db.docs = [analysis()]; db.changes = new Map()
      const { payload } = await record()
      Object.assign(db.docs.find(d => d.key === key)!, { status })
      await expect(saveDocument(actor, command({ payload: { ...payload, owner: 'Web team' } }))).rejects.toMatchObject({ status: 409 })
    }
    expect(db.calls).toEqual([])
  })
  it('only approves adopted draft work and never dismisses decisions manually', async () => {
    await record({ disposition: 'deferred', reviewAfter: future })
    await expect(saveDocument(actor, command({ operation: 'approve' }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('Adopt this recommendation') })
    Object.assign(db.docs.find(d => d.key === key)!, { payload: { ...(db.docs.find(d => d.key === key)!.payload as object), decision: { disposition: 'rejected', note: 'Pending', reviewAfter: null, decidedAt: observedAt } } })
    await expect(saveDocument(actor, command({ operation: 'approve' }))).rejects.toMatchObject({ status: 409 })
    await expect(saveDocument(actor, command({ operation: 'dismiss' }))).rejects.toMatchObject({ status: 409, message: expect.stringContaining('decision action') })
    expect(db.calls).toEqual([])
    db.docs = [analysis()]; db.changes = new Map()
    await record()
    await expect(saveDocument(actor, command({ operation: 'approve' }))).resolves.toMatchObject({ document: { status: 'approved' } })
  })
})

describe('idempotent replay (I2)', () => {
  it('recovers a concurrent identical request that recorded the same id first', async () => {
    const saveId = deriveDecisionRequestUuid(requestId, 'save')
    db.beforeRpc = args => {
      // Another identical request committed first with its own decision time.
      const payload = JSON.parse(JSON.stringify(args.p_input.payload))
      payload.decision.decidedAt = '2026-01-01T00:00:00.000Z'
      const input = { ...args.p_input, payload }
      const doc = { id: '00000000-0000-4000-8000-999999999999', property_id: propertyId, org_id: 'org-1', kind: 'recommendation', key, status: 'draft', revision: 1, payload, updated_at: observedAt, locked: false, actor_id: 'actor' } as Row
      db.docs.push(doc)
      db.changes.set(saveId, { id: saveId, property_id: propertyId, org_id: 'org-1', actor_id: 'actor', input, result: { state: 'saved', document: JSON.parse(JSON.stringify(doc)) } })
    }
    const result = await recordRecommendationDecision(base)
    expect(result).toMatchObject({ state: 'replayed', document: { revision: 1 } })
    expect(db.docs.filter(d => d.key === key)).toHaveLength(1)
  })
  it('rejects a request id recorded by another actor with a conflict', async () => {
    await recordRecommendationDecision(base)
    db.user = 'intruder'
    await expect(recordRecommendationDecision({ ...base, expectedRevision: 1 })).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    expect(db.docs.find(d => d.key === key)).toMatchObject({ revision: 1 })
  })
  it('scopes decision replay lookups by organization and ignores a foreign-organization change row (B1)', async () => {
    await recordRecommendationDecision(base)
    const saveId = deriveDecisionRequestUuid(requestId, 'save')
    expect(db.changeFilters.some(f => f.some(([k, v]) => k === 'id' && v === saveId))).toBe(true)
    for (const f of db.changeFilters) expect(f).toContainEqual(['org_id', 'org-1'])
    // The same request id recorded under another organization must never replay here.
    db.changes.get(saveId)!.org_id = 'org-2'
    db.changeFilters = []; db.calls = []
    // A fresh decision time proves the retry was not replayed from the foreign row.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(Date.now() + 60_000))
      await expect(recordRecommendationDecision(base)).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    } finally { vi.useRealTimers() }
    expect(db.calls).toHaveLength(1)
    expect(db.changeFilters.length).toBeGreaterThan(0)
    for (const f of db.changeFilters) expect(f).toContainEqual(['org_id', 'org-1'])
    expect(db.docs.find(d => d.key === key)).toMatchObject({ revision: 1 })
  })
  it('finishes an interrupted rejection on retry', async () => {
    db.access.mockResolvedValueOnce({ authorized: true }).mockResolvedValueOnce({ authorized: false })
    await expect(recordRecommendationDecision({ ...base, disposition: 'rejected' })).rejects.toMatchObject({ status: 403 })
    const result = await recordRecommendationDecision({ ...base, disposition: 'rejected' })
    expect(result.document.status).toBe('dismissed')
    expect(db.calls.map(c => [c.p_input.operation, c.p_id])).toEqual([
      ['save', deriveDecisionRequestUuid(requestId, 'save')], ['save', deriveDecisionRequestUuid(requestId, 'save')], ['dismiss', deriveDecisionRequestUuid(requestId, 'dismiss')],
    ])
  })
  it('replays after a UTC date rollover and after the decision is frozen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-12-29T23:59:00Z'))
      const first = await recordRecommendationDecision({ ...base, disposition: 'deferred', reviewAfter: '2026-12-29' })
      vi.setSystemTime(new Date('2026-12-30T00:05:00Z'))
      await expect(recordRecommendationDecision({ ...base, disposition: 'deferred', reviewAfter: '2026-12-29' })).resolves.toMatchObject({ state: 'replayed', document: { id: first.document.id } })
      for (const status of ['implemented', 'measured']) {
        Object.assign(db.docs.find(d => d.key === key)!, { status, revision: 9 })
        await expect(recordRecommendationDecision({ ...base, disposition: 'deferred', reviewAfter: '2026-12-29' })).resolves.toMatchObject({ state: 'replayed' })
      }
    } finally { vi.useRealTimers() }
  })
})

describe('replacePlan request identity', () => {
  it('records replacePlan on the decision and rejects a retry that flips it in either direction', async () => {
    await recordRecommendationDecision(base)
    expect((db.calls[0].p_input.payload as { decision: Record<string, unknown> }).decision.replacePlan).toBe(false)
    await expect(recordRecommendationDecision({ ...base, replacePlan: true })).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    await expect(recordRecommendationDecision({ ...base, replacePlan: false })).resolves.toMatchObject({ state: 'replayed' })
    db.docs = [analysis()]; db.changes = new Map(); db.calls = []
    await recordRecommendationDecision({ ...base, replacePlan: true })
    expect((db.calls[0].p_input.payload as { decision: Record<string, unknown> }).decision.replacePlan).toBe(true)
    for (const retry of [{ ...base, replacePlan: false }, base])
      await expect(recordRecommendationDecision(retry)).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    await expect(recordRecommendationDecision({ ...base, replacePlan: true })).resolves.toMatchObject({ state: 'replayed' })
  })
})

describe('manual lost-response replay', () => {
  const actor = 'actor'
  const manualId = '99999999-9999-4999-8999-999999999990'
  const command = (over: Record<string, unknown>) => ({ requestId: manualId, propertyId, kind: 'recommendation' as const, key, expectedRevision: 1, operation: 'save' as const, reason: 'Manual change', ...over })
  const adopted = async () => {
    const document = (await recordRecommendationDecision(base)).document
    db.calls = []
    return document.payload as Record<string, unknown>
  }
  it('replays a manual approval after the decision is already approved or implemented', async () => {
    await adopted()
    await expect(saveDocument(actor, command({ operation: 'approve' }))).resolves.toMatchObject({ state: 'saved', document: { status: 'approved' } })
    await expect(saveDocument(actor, command({ operation: 'approve' }))).resolves.toMatchObject({ state: 'replayed', document: { status: 'approved' } })
    Object.assign(db.docs.find(d => d.key === key)!, { status: 'implemented', revision: 5 })
    await expect(saveDocument(actor, command({ operation: 'approve' }))).resolves.toMatchObject({ state: 'replayed' })
    expect(db.calls.map(c => c.p_id)).toEqual([manualId, manualId, manualId])
  })
  it('rejects a foreign-organization document returned on RPC replay (B1)', async () => {
    await adopted()
    const doc = db.docs.find(d => d.key === key)!
    // Simulate decide_property_intelligence replaying a row whose stored org_id does not match the property.
    db.changes.set(manualId, {
      id: manualId, property_id: propertyId, org_id: 'org-1', actor_id: actor,
      input: { kind: 'recommendation', key, expectedRevision: 1, operation: 'approve', reason: 'Approve fixture' },
      result: { state: 'saved', document: { ...doc, org_id: 'org-foreign', status: 'approved', revision: 2 } },
    })
    await expect(saveDocument(actor, command({ operation: 'approve' }))).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
  })
  it('scopes manual replay lookups by organization and rejects a foreign-organization change row (B1)', async () => {
    await adopted()
    await expect(saveDocument(actor, command({ operation: 'approve' }))).resolves.toMatchObject({ state: 'saved' })
    Object.assign(db.docs.find(d => d.key === key)!, { status: 'implemented', revision: 5 })
    db.changes.get(manualId)!.org_id = 'org-2'
    db.changeFilters = []; db.calls = []
    await expect(saveDocument(actor, command({ operation: 'approve' }))).rejects.toMatchObject({ status: 409 })
    expect(db.calls).toHaveLength(0)
    const manualLookups = db.changeFilters.filter(f => f.some(([k, v]) => k === 'id' && v === manualId))
    expect(manualLookups).toHaveLength(1)
    expect(manualLookups[0]).toContainEqual(['org_id', 'org-1'])
  })
  it('replays a manual save after the decision moved to approved or implemented', async () => {
    const payload = await adopted()
    const edited = { ...payload, owner: 'Web team', expectedImpact: 'New impact' }
    await expect(saveDocument(actor, command({ payload: edited }))).resolves.toMatchObject({ state: 'saved', document: { revision: 2 } })
    for (const status of ['approved', 'implemented']) {
      Object.assign(db.docs.find(d => d.key === key)!, { status, revision: 7 })
      await expect(saveDocument(actor, command({ payload: edited }))).resolves.toMatchObject({ state: 'replayed', document: { revision: 2 } })
    }
  })
  it('rejects a reused manual request id with a different reason or edited field', async () => {
    const payload = await adopted()
    await saveDocument(actor, command({ payload: { ...payload, owner: 'Web team' } }))
    for (const over of [{ reason: 'Different reason', payload: { ...payload, owner: 'Web team' } }, { payload: { ...payload, owner: 'Ops team' } }, { operation: 'approve', payload: undefined }])
      await expect(saveDocument(actor, command(over))).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    db.docs = [analysis()]; db.changes = new Map()
    await adopted()
    await saveDocument(actor, command({ operation: 'approve' }))
    await expect(saveDocument(actor, command({ operation: 'approve', reason: 'Different reason' }))).rejects.toMatchObject({ status: 409, message: 'This request already belongs to another decision.' })
    expect(db.calls).toHaveLength(1)
  })
})

describe('plan preservation and evidence (I4, M2)', () => {
  const linked = async () => {
    await recordRecommendationDecision(base)
    const doc = db.docs.find(d => d.key === key)!
    doc.payload = { ...(doc.payload as object), expectedImpact: 'Manager impact', rollback: 'Manager rollback', releaseEvent: '99999999-9999-4999-8999-999999999999' }
    db.calls = []
  }
  const sent = () => db.calls[0].p_input.payload as Record<string, unknown>
  it('keeps manager-authored plans unless replacement is requested', async () => {
    await linked()
    await recordRecommendationDecision({ ...base, requestId: '55555555-5555-4555-8555-555555555555', expectedRevision: 1 })
    expect(sent()).toMatchObject({ expectedImpact: 'Manager impact', rollback: 'Manager rollback', releaseEvent: '99999999-9999-4999-8999-999999999999' })
    db.calls = []
    await recordRecommendationDecision({ ...base, requestId: '66666666-6666-4666-8666-666666666666', expectedRevision: 2, replacePlan: false })
    expect(sent()).toMatchObject({ expectedImpact: 'Manager impact', rollback: 'Manager rollback' })
    db.calls = []
    await recordRecommendationDecision({ ...base, requestId: '77777777-7777-4777-8777-777777777777', expectedRevision: 3, replacePlan: true })
    expect(sent()).toMatchObject({ expectedImpact: rec.expectedImpact, rollback: rec.rollback })
  })
  it('clears a stale product action when the proposed action changes', async () => {
    await linked()
    const changed = { ...generation, recommendations: [{ ...rec, steps: ['A different step.'] }] }
    db.docs[0] = analysis({ payload: { generation: changed } })
    await recordRecommendationDecision({ ...base, requestId: '55555555-5555-4555-8555-555555555555', expectedRevision: 1 })
    expect(sent()).toMatchObject({ releaseEvent: null, expectedImpact: 'Manager impact' })
  })
  it('never resolves decisions:prior as evidence', async () => {
    const priorSource = { id: 'decisions:prior', label: 'Prior team decisions', reference: 'intelligence:recommendation-decisions', observedAt, data: {} }
    db.docs = [analysis({ payload: { generation: { ...generation, sources: [...generation.sources, priorSource], recommendations: [{ ...rec, evidenceIds: ['decisions:prior'] }] } } })]
    await expect(recordRecommendationDecision(base)).rejects.toMatchObject({ status: 409 })
    db.docs = [analysis({ payload: { generation: { ...generation, sources: [...generation.sources, priorSource], recommendations: [{ ...rec, evidenceIds: ['campaign:search', 'decisions:prior'] }] } } })]
    await recordRecommendationDecision(base)
    expect((sent().evidence as Array<{ reference: string }>).map(e => e.reference)).toEqual(['campaign:google_ads:1:2'])
  })
})

describe('outcome direction and decision learning helpers', () => {
  const actor = 'actor'
  const command = (over: Record<string, unknown>) => ({ requestId: '55555555-5555-4555-8555-555555555555', propertyId, kind: 'recommendation' as const, key, expectedRevision: 1, operation: 'save' as const, reason: 'Manual change', ...over })
  it('rejects an outcome direction on a manual save and never stores one from a decision save', async () => {
    const { document } = await recordRecommendationDecision(base)
    const payload = document.payload as Record<string, unknown>
    expect(payload).not.toHaveProperty('outcomeDirection')
    db.calls = []
    for (const outcomeDirection of ['improved', 'regressed'])
      await expect(saveDocument(actor, command({ payload: { ...payload, outcomeDirection } }))).rejects.toMatchObject({ status: 409 })
    expect(db.calls).toEqual([])
    await expect(saveDocument(actor, command({ payload: { ...payload, outcomeDirection: null, owner: 'Web team' } }))).resolves.toMatchObject({ state: 'saved' })
    expect(db.calls[0].p_input.payload).not.toHaveProperty('outcomeDirection')
  })
  it('sends a closed-enum outcome direction only with a measured result', async () => {
    const measurementEvent = '99999999-9999-4999-8999-999999999999'
    const { document } = await recordRecommendationDecision(base)
    Object.assign(db.docs.find(d => d.key === key)!, { status: 'implemented' })
    const payload = { ...(document.payload as Record<string, unknown>), result: 'Duplicate events fell.', measurementEvent }
    const provenance = { sourceAnalysis: (document.payload as Record<string, unknown>).sourceAnalysis, decision: (document.payload as Record<string, unknown>).decision }
    db.calls = []
    const measured = await saveDocument(actor, command({ operation: 'measure', payload: { ...payload, outcomeDirection: 'improved' } }))
    expect(measured).toMatchObject({ state: 'saved', document: { status: 'measured', revision: 2 } })
    expect(db.calls[0].p_input.payload).toEqual({ result: 'Duplicate events fell.', measurementEvent, outcomeDirection: 'improved' })
    const stored = db.docs.find(d => d.key === key)!
    expect(stored.payload).toMatchObject({ outcomeDirection: 'improved', result: 'Duplicate events fell.', measurementEvent, ...provenance })
    await expect(saveDocument(actor, command({ operation: 'measure', payload: { ...payload, outcomeDirection: 'improved' } }))).resolves.toMatchObject({ state: 'replayed' })
    // An unlabelled measurement: omitted and null directions send the identical command and replay identically.
    Object.assign(stored, { status: 'implemented', payload: document.payload })
    db.calls = []
    const unlabelled = command({ requestId: '66666666-6666-4666-8666-666666666666', expectedRevision: 2, operation: 'measure', payload })
    await expect(saveDocument(actor, unlabelled)).resolves.toMatchObject({ state: 'saved', document: { status: 'measured' } })
    expect(db.calls[0].p_input.payload).toEqual({ result: 'Duplicate events fell.', measurementEvent })
    expect(stored.payload).not.toHaveProperty('outcomeDirection'); expect(stored.payload).toMatchObject(provenance)
    await expect(saveDocument(actor, { ...unlabelled, payload: { ...payload, outcomeDirection: null } })).resolves.toMatchObject({ state: 'replayed' })
    expect(db.calls[1].p_input).toEqual(db.calls[0].p_input)
    Object.assign(stored, { status: 'implemented' })
    await expect(saveDocument(actor, command({ operation: 'measure', payload: { ...payload, outcomeDirection: 'better' } }))).rejects.toThrow()
  })
  it('flags deferred decisions on or after their revisit date only', async () => {
    const { isDeferredDueForReview } = await import('./recommendation-decisions-shared')
    const deferred = (reviewAfter: string | null, status: Document['status'] = 'draft') => ({ status, payload: { decision: { disposition: 'deferred', reviewAfter } } })
    expect(isDeferredDueForReview(deferred('2026-12-01'), '2026-12-01')).toBe(true)
    expect(isDeferredDueForReview(deferred('2026-11-30'), '2026-12-01')).toBe(true)
    expect(isDeferredDueForReview(deferred('2026-12-02'), '2026-12-01')).toBe(false)
    expect(isDeferredDueForReview(deferred(null), '2026-12-01')).toBe(false)
    expect(isDeferredDueForReview(deferred('2026-11-01', 'withdrawn'), '2026-12-01')).toBe(false)
    expect(isDeferredDueForReview({ status: 'draft', payload: { decision: { disposition: 'proposed_work', reviewAfter: '2026-11-01' } } }, '2026-12-01')).toBe(false)
  })
  it('summarizes decisions by effective state and measured outcomes', async () => {
    const { summarizeDecisions } = await import('./recommendation-decisions-shared')
    const d = (status: Document['status'], extra: Record<string, unknown> = {}) => ({ status, payload: { decision: { disposition: 'proposed_work', reviewAfter: null }, ...extra } })
    const summary = summarizeDecisions([
      d('draft'), d('approved'), d('approved'), d('implemented'),
      d('measured', { outcomeDirection: 'improved' }), d('measured', { outcomeDirection: 'regressed' }), d('measured'), d('measured', { outcomeDirection: 'flat' }),
      { status: 'draft', payload: { decision: { disposition: 'deferred', reviewAfter: '2026-11-01' } } },
      { status: 'draft', payload: { decision: { disposition: 'deferred', reviewAfter: '2027-01-01' } } },
      { status: 'draft', payload: { decision: { disposition: 'rejected', reviewAfter: null } } },
      d('dismissed'), d('withdrawn'),
    ], '2026-12-01')
    expect(summary).toEqual({
      total: 13, proposedWork: 1, approved: 2, implemented: 1, measured: 4, dueForReview: 1, deferred: 2, rejected: 1, rejectPending: 1, withdrawn: 1,
      outcomes: { improved: 1, flat: 1, regressed: 1, inconclusive: 0, unlabelled: 1 },
    })
    expect(summarizeDecisions([]).total).toBe(0)
  })
  it('maps every category to its product workspace and only content to a ForgeStudio brief', async () => {
    const { recommendationProductHandoff, OUTCOME_DIRECTION_LABELS } = await import('./recommendation-decisions-shared')
    const scope = { start: '2026-11-01', end: '2026-11-30' }
    const media = recommendationProductHandoff('media', propertyId, scope)
    expect(media.href).toBe(`/dashboard/intelligence?section=campaigns&propertyId=${propertyId}&start=2026-11-01&end=2026-11-30`)
    expect(recommendationProductHandoff('data', propertyId, scope).href).toBe(`/dashboard/intelligence?section=sources&propertyId=${propertyId}&start=2026-11-01&end=2026-11-30`)
    expect(recommendationProductHandoff('website', propertyId).href).toBe(`/dashboard/siteforge?propertyId=${propertyId}`)
    expect(recommendationProductHandoff('search', propertyId).href).toBe(`/dashboard/propertyaudit?propertyId=${propertyId}`)
    expect(recommendationProductHandoff('operations', 'a b&c').href).toBe('/dashboard/marketvision?propertyId=a%20b%26c')
    const content = recommendationProductHandoff('content', propertyId)
    expect(content).toMatchObject({ href: `/dashboard/forgestudio?propertyId=${propertyId}&tab=campaigns`, canCreateForgeBrief: true })
    for (const category of ['media', 'data', 'website', 'content', 'search', 'operations'] as const)
      expect(new URL(recommendationProductHandoff(category, 'a b&c').href, 'http://x').searchParams.get('propertyId')).toBe('a b&c')
    for (const category of ['media', 'data', 'website', 'search', 'operations'] as const) {
      const handoff = recommendationProductHandoff(category, propertyId, scope)
      expect(handoff.canCreateForgeBrief).toBe(false); expect(handoff.label.length).toBeGreaterThan(3); expect(handoff.description.length).toBeGreaterThan(10)
    }
    expect(recommendationProductHandoff('media', propertyId).href).toMatch(/section=campaigns&propertyId=.+&start=\d{4}-\d{2}-\d{2}&end=\d{4}-\d{2}-\d{2}$/)
    expect(Object.values(OUTCOME_DIRECTION_LABELS)).toEqual(['Improved', 'Flat / no clear change', 'Regressed', 'Inconclusive'])
  })
})
