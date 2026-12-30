import 'server-only'
import { recommendationSchema, type Recommendation } from './contracts'
import { aiRecommendationGeneration } from './recommendation-contracts'
import {
  deriveDecisionRequestUuid, recommendationDecisionKey, recommendationFingerprint, recordDecisionInputSchema,
  type RecordDecisionInput,
} from './recommendation-decisions-shared'
import {
  intelligenceActor, intelligenceDb, readDocuments, readPropertyOrgId, saveDocument, IntelligenceError, REQUEST_CONFLICT_MESSAGE,
} from './store'

type Saved = Awaited<ReturnType<typeof saveDocument>>
type RecordedInput = {
  kind?: unknown; key?: unknown; operation?: unknown; expectedRevision?: unknown; reason?: unknown; payload?: unknown
}
const isRequestConflict = (error: unknown) =>
  error instanceof IntelligenceError && error.status === 409 && error.message === REQUEST_CONFLICT_MESSAGE
const conflict = () => new IntelligenceError(REQUEST_CONFLICT_MESSAGE, 409)

// A request id belongs to exactly one actor and property. Scope the lookup in PostgREST so a
// foreign request id is never read; decide_property_intelligence still rejects it as a conflict.
async function recordedChange(id: string, propertyId: string, orgId: string, actor: string) {
  const r = await intelligenceDb().from('property_intelligence_changes')
    .select('id,property_id,org_id,actor_id,input').eq('id', id).eq('property_id', propertyId)
    .eq('org_id', orgId).eq('actor_id', actor).maybeSingle()
  if (r.error) throw new IntelligenceError('The decision could not be confirmed. Retry the same request to retrieve its result.')
  const row = r.data
  if (!row || row.property_id !== propertyId || row.org_id !== orgId || row.actor_id !== actor) return null
  return { ...row, input: (row.input && typeof row.input === 'object' ? row.input : {}) as RecordedInput }
}

// Resubmit the exact recorded input under its original id. decide_property_intelligence returns
// the stored result for an identical request, independent of later edits, freezes or the date.
function replayRecorded(actor: string, requestId: string, propertyId: string, recorded: RecordedInput) {
  const { kind, key, operation, expectedRevision, reason, payload } = recorded
  if (kind !== 'recommendation' || typeof key !== 'string' || (operation !== 'save' && operation !== 'dismiss') ||
      typeof expectedRevision !== 'number' || typeof reason !== 'string') throw conflict()
  return saveDocument(actor, {
    requestId, propertyId, kind, key, operation, expectedRevision, reason, ...(operation === 'save' ? { payload } : {}),
  }, { allowDecisionRecord: true })
}

function sameDismissIntent(recorded: RecordedInput, key: string, input: RecordDecisionInput) {
  return recorded.kind === 'recommendation' && recorded.operation === 'dismiss' && recorded.key === key && recorded.reason === input.reason
}

async function dismissStep(actor: string, orgId: string, input: RecordDecisionInput, key: string, dismissId: string, revision: number): Promise<Saved> {
  await intelligenceActor(input.propertyId, true)
  try {
    return await saveDocument(actor, {
      requestId: dismissId, propertyId: input.propertyId, kind: 'recommendation', key,
      expectedRevision: revision, operation: 'dismiss', reason: input.reason,
    }, { allowDecisionRecord: true })
  } catch (error) {
    // A concurrent identical request may have completed the dismissal first.
    if (!isRequestConflict(error)) throw error
    const row = await recordedChange(dismissId, input.propertyId, orgId, actor)
    if (!row || !sameDismissIntent(row.input, key, input)) throw error
    return replayRecorded(actor, dismissId, input.propertyId, row.input)
  }
}

/** Replays a previously recorded request of this actor for this property, or returns null if none exists. */
async function tryReplayDecision(input: RecordDecisionInput, actor: string, orgId: string, saveId: string, dismissId: string): Promise<Saved | null> {
  const saveRow = await recordedChange(saveId, input.propertyId, orgId, actor)
  if (!saveRow) return null
  const recorded = saveRow.input
  const payload = (recorded.payload && typeof recorded.payload === 'object' ? recorded.payload : {}) as Partial<Recommendation>
  const matches = recorded.kind === 'recommendation' && recorded.operation === 'save' &&
    recorded.expectedRevision === input.expectedRevision && recorded.reason === input.reason &&
    payload.sourceAnalysis?.documentId === input.sourceDocumentId &&
    payload.sourceAnalysis?.recommendationIndex === input.recommendationIndex &&
    payload.decision?.disposition === input.disposition &&
    payload.decision?.reviewAfter === (input.disposition === 'deferred' ? input.reviewAfter ?? null : null) &&
    Boolean(payload.decision?.replacePlan) === Boolean(input.replacePlan) &&
    (input.owner === undefined || payload.owner === input.owner) &&
    (input.basecampUrl === undefined || payload.basecampUrl === input.basecampUrl)
  if (!matches || typeof recorded.key !== 'string') throw conflict()
  const saved = await replayRecorded(actor, saveId, input.propertyId, recorded)
  if (input.disposition !== 'rejected' || saved.document.status === 'dismissed') return saved
  const dismissRow = await recordedChange(dismissId, input.propertyId, orgId, actor)
  if (dismissRow) {
    if (!sameDismissIntent(dismissRow.input, recorded.key, input)) throw conflict()
    return replayRecorded(actor, dismissId, input.propertyId, dismissRow.input)
  }
  // The save completed but the dismissal was interrupted: finish it with rechecked authority.
  return dismissStep(actor, orgId, input, recorded.key, dismissId, saved.document.revision)
}

export async function recordRecommendationDecision(rawInput: unknown) {
  const input = recordDecisionInputSchema.parse(rawInput)
  const actor = await intelligenceActor(input.propertyId, true)
  // Resolve the owning organization before any replay so recorded changes are org-scoped.
  const orgId = await readPropertyOrgId(input.propertyId)
  const saveId = deriveDecisionRequestUuid(input.requestId, 'save')
  const dismissId = deriveDecisionRequestUuid(input.requestId, 'dismiss')
  // Replay before date, freeze or source checks so a retry always returns its original result.
  const replayed = await tryReplayDecision(input, actor, orgId, saveId, dismissId)
  if (replayed) return replayed

  const todayUtc = new Date().toISOString().slice(0, 10)
  if (input.disposition === 'deferred' && (!input.reviewAfter || input.reviewAfter < todayUtc))
    throw new IntelligenceError('Choose a revisit date of today or later for a deferred recommendation.', 400)

  const docs = (await readDocuments(input.propertyId, ['recommendation'], orgId)).filter(d => d.org_id === orgId)
  const sourceDoc = docs.find(d => d.id === input.sourceDocumentId && d.property_id === input.propertyId && d.org_id === orgId && d.key.startsWith('ai-recommendations:'))
  const parsedGeneration = sourceDoc && sourceDoc.payload && typeof sourceDoc.payload === 'object'
    ? aiRecommendationGeneration.safeParse((sourceDoc.payload as Record<string, unknown>).generation) : null
  if (!sourceDoc || !parsedGeneration?.success) throw new IntelligenceError('The AI analysis for this recommendation was not found.', 404)
  const generation = parsedGeneration.data
  const rec = generation.recommendations[input.recommendationIndex]
  if (!rec) throw new IntelligenceError('This recommendation is not part of the saved AI analysis.', 404)

  const fingerprint = recommendationFingerprint(rec)
  const key = recommendationDecisionKey(fingerprint)
  const existing = docs.find(d => d.kind === 'recommendation' && d.key === key)
  if (existing && ['implemented', 'measured'].includes(existing.status))
    throw new IntelligenceError('This implemented or measured decision is frozen. Review its recorded result instead.', 409)
  const existingParsed = existing ? recommendationSchema.safeParse(existing.payload) : null
  const existingPayload: Recommendation | null = existingParsed?.success ? existingParsed.data : null

  // Evidence is resolved on the server from the saved analysis, never from the client.
  // Prior team decisions are context only and can never become a decision's evidence.
  const seen = new Set<string>()
  const evidence = rec.evidenceIds.flatMap(id => {
    if (seen.has(id) || id === 'decisions:prior') return []
    seen.add(id)
    const source = generation.sources.find(s => s.id === id && s.id !== 'decisions:prior')
    return source ? [{ label: source.label.slice(0, 200), reference: source.reference.slice(0, 200), observedAt: source.observedAt }] : []
  }).filter(item => item.label.trim() && item.reference.trim())
  if (!evidence.length) throw new IntelligenceError('The saved analysis no longer contains this recommendation’s evidence. Refresh AI recommendations.', 409)

  const decidedAt = new Date().toISOString()
  const rationale = [
    `Finding: ${rec.finding}`, `Why: ${rec.rationale}`, `Action: ${rec.action}`,
    `Steps:\n${rec.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`, `Measurement: ${rec.measurement}`,
  ].join('\n\n').slice(0, 8000).trim()
  // Manager-authored plans survive a new decision unless explicitly replaced. A product action
  // attached to a different proposed action no longer describes this work, so it is cleared.
  const keepPlan = Boolean(existingPayload && input.replacePlan !== true)
  const actionChanged = Boolean(existingPayload && (!existingPayload.sourceAnalysis ||
    existingPayload.sourceAnalysis.action !== rec.action ||
    JSON.stringify(existingPayload.sourceAnalysis.steps) !== JSON.stringify(rec.steps)))
  const parsedPayload = recommendationSchema.safeParse({
    title: rec.title, rationale, targetMetric: rec.targetMetric,
    owner: input.owner ?? existingPayload?.owner ?? 'Marketing team',
    executionType: rec.category, confidence: rec.confidence, evidence,
    basecampUrl: input.basecampUrl ?? existingPayload?.basecampUrl ?? '',
    expectedImpact: keepPlan ? existingPayload!.expectedImpact : rec.expectedImpact,
    rollback: keepPlan ? existingPayload!.rollback : rec.rollback, result: '',
    releaseEvent: actionChanged ? null : (existingPayload?.releaseEvent ?? null), measurementEvent: null,
    sourceAnalysis: {
      documentId: sourceDoc.id, sourceHash: generation.sourceHash, generatedAt: generation.generatedAt,
      recommendationIndex: input.recommendationIndex, fingerprint, title: rec.title, category: rec.category,
      priority: rec.priority, action: rec.action, steps: rec.steps, measurement: rec.measurement, evidenceIds: rec.evidenceIds,
    },
    decision: {
      disposition: input.disposition, note: input.reason,
      reviewAfter: input.disposition === 'deferred' ? input.reviewAfter! : null, decidedAt,
      replacePlan: Boolean(input.replacePlan),
    },
  })
  if (!parsedPayload.success) throw new IntelligenceError('This recommendation could not be recorded from the saved analysis.', 409)

  let saved: Saved
  try {
    saved = await saveDocument(actor, {
      requestId: saveId, propertyId: input.propertyId, kind: 'recommendation', key,
      expectedRevision: input.expectedRevision, operation: 'save', payload: parsedPayload.data, reason: input.reason,
    }, { allowDecisionRecord: true })
  } catch (error) {
    // A concurrent identical request recorded this id first; replay it. A foreign
    // (other actor or property) request id is never visible here and stays a conflict.
    if (!isRequestConflict(error)) throw error
    const replay = await tryReplayDecision(input, actor, orgId, saveId, dismissId)
    if (replay) return replay
    throw error
  }
  if (input.disposition !== 'rejected' || saved.document.status === 'dismissed') return saved
  return dismissStep(actor, orgId, input, key, dismissId, saved.document.revision)
}
