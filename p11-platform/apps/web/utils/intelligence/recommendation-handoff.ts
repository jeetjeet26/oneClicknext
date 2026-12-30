import 'server-only'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { propertyIdSchema } from '@/utils/property-setup/contracts'
import { createServiceClient } from '@/utils/supabase/admin'
import { createBrief, ContentStoreError } from '@/utils/forgestudio/content-store'
import { formatPlanItemSchema, SOCIAL_PLATFORMS, type ContentFormat, type SocialPlatform } from '@/utils/forgestudio/content-contract'
import { recommendationSchema } from './contracts'
import { buildBriefHref } from './recommendation-decisions-shared'
import { intelligenceActor, readDocuments, readPropertyOrgId, IntelligenceError } from './store'

export const handoffInputSchema = z.object({
  requestId: z.string().uuid(),
  propertyId: propertyIdSchema,
  decisionKey: z.string().regex(/^rec-decision:[a-f0-9]{24}$/),
  expectedRevision: z.number().int().positive(),
  channels: z.array(z.enum(SOCIAL_PLATFORMS)).min(1).max(5).optional(),
}).strict()
export type HandoffInput = z.infer<typeof handoffInputSchema>
export type HandoffResult = { briefId: string; href: string; reused: boolean }

// A reviewable starting format per platform; the team can change it in ForgeStudio.
const DEFAULT_FORMAT: Record<SocialPlatform, ContentFormat> = {
  instagram: 'image', facebook: 'image', linkedin: 'text', tiktok: 'video', x: 'text',
}
export const CHANGED_MESSAGE = 'This recommendation changed since you opened it. Refresh before creating a draft brief.'

// Controlled labels only: raw evidence labels can hold campaign names, page titles or links and are never forwarded.
const EVIDENCE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ['campaign:', 'Approved campaign performance evidence'],
  ['ga4:', 'Approved website analytics evidence'],
  ['outcomes:', 'Approved recorded community outcomes'],
  ['knowledge:', 'Approved community knowledge'],
  ['market:', 'Approved market research evidence'],
  ['marketing:', 'Approved marketing summary evidence'],
]
export function handoffSourceFacts(evidenceIds: readonly string[]) {
  const labels = new Set<string>()
  for (const id of evidenceIds) {
    const match = EVIDENCE_LABELS.find(([prefix]) => id.startsWith(prefix))
    if (match) labels.add(match[1])
  }
  return [...labels].map(text => ({ text, source: 'community-intelligence' as const }))
}

const REDACTED = '[removed]'
const isLongToken = (token: string) => token.length >= 24 && (/\d/.test(token) || /^[a-f0-9]+$/i.test(token))
const REDACTIONS: ReadonlyArray<[RegExp, ((match: string) => string) | string]> = [
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, REDACTED], // explicit URLs, including signed query strings
  [/\bmailto:\S+/gi, REDACTED],
  [/\bwww\.\S+/gi, REDACTED],
  [/\/[A-Za-z0-9._~/-]*\?[^\s,;'"`<>()\[\]{}]+/g, REDACTED], // relative paths with query strings, including '/' inside values
  // Secret assignments: bare, quoted ('…', "…", `…` including escaped quotes) and JSON ("api_key":"…") values.
  [/["'`]?\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|token|secret|password|passwd|sig|signature)\b["'`]?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[^\s,;'"`}\]]+)/gi, REDACTED],
  [/\bbearer\s+\S+/gi, REDACTED],
  // Prefixed API keys need an explicit separator so ordinary words (for example "skillfully") survive.
  [/\b(?:sk|pk|rk|tok|pat|ghp|gho|ghs|xox[baprs])[_-][A-Za-z0-9._-]{8,}\b/gi, REDACTED],
  [/\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g, REDACTED], // fixed-shape cloud keys
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, REDACTED], // email addresses
  [/\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?/gi, REDACTED], // bare domains and paths
  [/(?:\+\d{1,3}[\s.-]?)(?:\(?\d{2,4}\)?[\s.-]?){2,4}\d{2,4}\b/g, REDACTED], // international phone numbers
  [/(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/g, REDACTED], // formatted phone numbers, with or without spaces
  [/\+?\b\d{10,15}\b/g, REDACTED], // unformatted phone numbers
  [/[A-Za-z0-9+/_=-]{24,}/g, (token: string) => isLongToken(token) ? REDACTED : token], // long secret-like tokens
]
/** Strict outbound filter for every AI-derived field sent to ForgeStudio. */
export function sanitizeHandoffText(value: string): string {
  let text = value
  for (const [pattern, replacement] of REDACTIONS)
    text = typeof replacement === 'string' ? text.replace(pattern, replacement) : text.replace(pattern, replacement)
  return text.replace(/\s+/g, ' ').trim()
}
const clip = (value: string, max: number) => value.length > max ? value.slice(0, max - 1).trimEnd() + '…' : value
const safe = (value: string, max: number) => clip(sanitizeHandoffText(value), max)

/** Deterministic RFC 4122-shaped brief identity: one draft per community, decision, approved revision and channel set. */
export function deriveHandoffBriefUuid(orgId: string, propertyId: string, decisionKey: string, revision: number, channels: readonly string[]): string {
  const h = createHash('sha256')
    .update(['recommendation-handoff:v1', orgId, propertyId.toLowerCase(), decisionKey, String(revision), [...new Set(channels)].sort().join(',')].join('\0'))
    .digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** Fails closed with 409 unless the property still belongs to the organization this handoff resolved. */
async function assertPropertyOrg(propertyId: string, orgId: string) {
  const currentOrgId = await readPropertyOrgId(propertyId).catch((cause: unknown) => {
    if (cause instanceof IntelligenceError && cause.status === 404) throw new IntelligenceError(CHANGED_MESSAGE, 409)
    throw cause
  })
  if (currentOrgId !== orgId) throw new IntelligenceError(CHANGED_MESSAGE, 409)
}

async function approvedDecision(input: HandoffInput, orgId: string) {
  const docs = await readDocuments(input.propertyId, ['recommendation'], orgId)
  const doc = docs.find(d => d.key === input.decisionKey && d.property_id === input.propertyId && d.kind === 'recommendation' && d.org_id === orgId)
  if (!doc) throw new IntelligenceError('This recommendation decision was not found.', 404)
  const parsed = recommendationSchema.safeParse(doc.payload)
  if (!parsed.success || !parsed.data.sourceAnalysis || !parsed.data.decision)
    throw new IntelligenceError('Only approved content decisions recorded from an AI analysis can create a ForgeStudio draft brief.', 409)
  if (doc.revision !== input.expectedRevision || doc.status !== 'approved' || doc.org_id !== orgId || parsed.data.executionType !== 'content')
    throw new IntelligenceError(CHANGED_MESSAGE, 409)
  return { payload: parsed.data, sourceAnalysis: parsed.data.sourceAnalysis }
}

// Key-order-independent comparison for saved jsonb (jsonb does not keep key order).
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined)
      .map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
type BriefPayload = {
  title: string; objective: string; topic: string
  sourceFacts: ReturnType<typeof handoffSourceFacts>; channels: SocialPlatform[]
  formatPlan: ReturnType<typeof formatPlanItemSchema.parse>[]; constraints: Record<string, never>
}
type BriefRow = { id: unknown; property_id: unknown; org_id: unknown; title: unknown; objective: unknown; channels: unknown; source_facts: unknown; format_plan: unknown }
export const CONFLICTING_BRIEF_MESSAGE = 'A conflicting draft brief already exists for this request.'

/** A brief at the deterministic ID is only reusable when it is exactly the draft this handoff would create. */
export function briefMatchesHandoff(row: BriefRow, orgId: string, propertyId: string, briefPayload: BriefPayload) {
  return row.property_id === propertyId && row.org_id === orgId
    && row.title === briefPayload.title && row.objective === briefPayload.objective
    && canonical(row.channels) === canonical(briefPayload.channels)
    && canonical(row.source_facts) === canonical(briefPayload.sourceFacts)
    && canonical(row.format_plan) === canonical(briefPayload.formatPlan)
}

async function existingBrief(briefId: string, propertyId: string, orgId: string): Promise<BriefRow | null> {
  const r = await createServiceClient().from('social_content_briefs')
    .select('id,property_id,org_id,title,objective,channels,source_facts,format_plan')
    .eq('id', briefId).eq('property_id', propertyId).eq('org_id', orgId).maybeSingle()
  if (r.error) throw new IntelligenceError('The draft brief could not be confirmed. Retry the same request to retrieve it.')
  const row = r.data as BriefRow | null
  return row && row.id === briefId ? row : null
}

/** Creates (or returns) one DRAFT ForgeStudio brief from an approved content decision. Nothing is generated, scheduled or published. */
export async function createRecommendationContentBrief(rawInput: unknown): Promise<HandoffResult> {
  const input = handoffInputSchema.parse(rawInput)
  const actor = await intelligenceActor(input.propertyId, true)
  const orgId = await readPropertyOrgId(input.propertyId)

  const { payload, sourceAnalysis } = await approvedDecision(input, orgId)
  const channels = [...new Set(input.channels ?? ['instagram'])].sort() as SocialPlatform[]
  const briefId = deriveHandoffBriefUuid(orgId, input.propertyId, input.decisionKey, input.expectedRevision, channels)
  const href = buildBriefHref(input.propertyId, briefId)

  // Built only from sanitized AI-derived fields and controlled evidence labels. Notes, owners, links,
  // expected impact and raw evidence labels are never copied.
  const targetMetric = safe(payload.targetMetric, 500)
  const briefPayload: BriefPayload = {
    title: safe(payload.title, 300) || 'Approved content recommendation',
    objective: clip([
      `Approved action: ${sanitizeHandoffText(sourceAnalysis.action)}`,
      `Steps:\n${sourceAnalysis.steps.map((step, i) => `${i + 1}. ${sanitizeHandoffText(step)}`).join('\n')}`,
      `Target metric: ${targetMetric}`,
    ].join('\n\n'), 2000),
    topic: targetMetric,
    sourceFacts: handoffSourceFacts(sourceAnalysis.evidenceIds),
    channels,
    formatPlan: channels.map(platform => formatPlanItemSchema.parse({
      platform, contentFormat: DEFAULT_FORMAT[platform], quantity: 1, objective: targetMetric,
    })),
    constraints: {},
  }
  const reuse = async () => {
    const row = await existingBrief(briefId, input.propertyId, orgId)
    if (!row) return null
    if (!briefMatchesHandoff(row, orgId, input.propertyId, briefPayload)) throw new IntelligenceError(CONFLICTING_BRIEF_MESSAGE, 409)
    return { briefId, href, reused: true }
  }
  const prior = await reuse()
  if (prior) return prior

  // Recheck manager access, property ownership and the exact approved revision immediately before the write.
  await intelligenceActor(input.propertyId, true)
  await assertPropertyOrg(input.propertyId, orgId)
  await approvedDecision(input, orgId)
  let brief: Awaited<ReturnType<typeof createBrief>>
  try {
    brief = await createBrief({
      requestId: briefId, orgId, propertyId: input.propertyId, createdBy: actor,
      title: briefPayload.title, objective: briefPayload.objective, topic: briefPayload.topic, audience: null,
      sourceFacts: briefPayload.sourceFacts, constraints: briefPayload.constraints, channels,
      connectionIds: [], assetIds: [], formatPlan: briefPayload.formatPlan, schedulingWindow: {},
    })
  } catch (error) {
    if (!(error instanceof ContentStoreError) || error.statusCode !== 409) throw error
    // A concurrent request may have saved this brief. Only adopt it while access and the exact
    // approval still hold, and only when it is exactly the brief this handoff would create.
    await intelligenceActor(input.propertyId, true)
    // Ownership removed or moved to another organization: never adopt the existing brief.
    await assertPropertyOrg(input.propertyId, orgId)
    await approvedDecision(input, orgId).catch((cause: unknown) => {
      if (cause instanceof IntelligenceError && cause.status !== 409) throw new IntelligenceError(CHANGED_MESSAGE, 409)
      throw cause
    })
    const recovered = await reuse()
    if (recovered) return recovered
    throw new IntelligenceError(CONFLICTING_BRIEF_MESSAGE, 409)
  }
  if (!brief?.id || brief.id !== briefId) throw new IntelligenceError('The draft brief could not be confirmed. Retry the same request to retrieve it.')
  return { briefId, href, reused: false }
}
