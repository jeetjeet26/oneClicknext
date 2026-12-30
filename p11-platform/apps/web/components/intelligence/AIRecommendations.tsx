'use client'
import { completedPeriod, DAY_MS, reportHref, type ReportScope } from '@/utils/analytics/reporting-period'
import { selectedSegment, describeSegment } from '@/utils/analytics/report-segment'
import { formatWhen } from '@/utils/format/display'

import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { z } from 'zod'
import { outcomeDirections, recommendationSchema, type Document, type OutcomeDirection, type Recommendation } from '@/utils/intelligence/contracts'
import { aiRecommendationGeneration } from '@/utils/intelligence/recommendation-contracts'
import {
  DECISION_STATE_LABELS, OUTCOME_DIRECTION_LABELS, effectiveRecommendationDecisionState, idlePostActionState, isDeferredDueForReview,
  postActionState, recommendationFingerprint, recommendationProductHandoff, summarizeDecisions, type DecisionState, type DecisionSummary,
} from '@/utils/intelligence/recommendation-decisions-shared'

function defaultPeriod(days = 30) {
  const {start, end} = completedPeriod(days)
  return { start, end }
}

type Saved = ReturnType<typeof aiRecommendationGeneration.parse>
type SavedRecommendation = Saved['recommendations'][number]
const count = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const trafficIdentity = z.object({
  start: z.string(), end: z.string(), accountId: z.string().nullable(),
  scope: z.object({ host: z.string(), paths: z.array(z.string()).min(1) }).nullable(),
})
const savedCoverage = trafficIdentity.extend({
  name: z.string().nullable(), timeZone: z.string().nullable(), lastSyncedAt: z.string().nullable(),
  status: z.enum(['ready', 'partial', 'paused', 'pending', 'empty', 'unavailable', 'unlinked', 'account_mismatch']),
  days: z.number().int().nonnegative().nullable(), requestedDays: z.number().int().positive(),
  currentUsable: z.boolean(), comparisonAllowed: z.boolean(), limitations: z.array(z.string()),
})
const metrics = z.object({
  sessions: z.number().int().nonnegative(), engaged: z.number().int().nonnegative(), keyEvents: z.number().nonnegative(),
  engagementRatePct: z.number().min(0).max(100).nullable(), keyEventsPer100Sessions: z.number().nonnegative().nullable(),
})
const savedTraffic = trafficIdentity.extend({ current: metrics, previous: metrics.nullable() })

function trafficHref(propertyId: string, saved: Saved, accountId: string | null) {
  return reportHref('campaigns', { propertyId, start: saved.start, end: saved.end, channel: 'ga4',
    account: accountId ?? (saved.segment?.channel === 'ga4' ? saved.segment.account : undefined) })
}

// Render the evidence used at generation time. The report link may now contain
// later imports, so never fetch fresh observations into this saved snapshot.
function SavedTraffic({ propertyId, saved }: { propertyId: string; saved: Saved }) {
  const parsed = savedCoverage.safeParse(saved.sources.find(source => source.id === 'ga4:coverage')?.data)
  if (!parsed.success) return null
  const info = parsed.data
  if (info.start !== saved.start || info.end !== saved.end || (info.accountId?.includes(':') && !info.scope)) return null
  const snapshot = savedTraffic.safeParse(saved.sources.find(source => source.id === 'ga4:traffic')?.data).data
  const matched = snapshot && info.accountId && snapshot.accountId === info.accountId && snapshot.start === info.start &&
    snapshot.end === info.end && JSON.stringify(snapshot.scope) === JSON.stringify(info.scope)
  const current = matched && info.days && ['ready', 'partial', 'paused'].includes(info.status) ? snapshot.current : null
  const usable = info.status === 'ready' && info.currentUsable && info.days === info.requestedDays
  const previous = usable && info.comparisonAllowed && matched ? snapshot.previous : null
  const notice = {
    ready: !usable ? info.limitations[0] || 'The sample was too limited to assess performance.' :
      !previous ? 'A reliable comparison with the preceding period was unavailable.' : '',
    partial: 'Only days with records are shown. Missing dates have unknown activity.',
    paused: 'Imports were paused. These records may be out of date.',
    pending: 'The first successful import was still pending.',
    empty: 'No website records were available for these dates.',
    unavailable: 'Website traffic could not be verified for this analysis.',
    unlinked: 'Google Analytics was not linked when this analysis was saved.',
    account_mismatch: 'The selected account did not match the linked Analytics property.',
  }[info.status]
  return <section aria-label="Saved Google Analytics evidence" className="mt-4 space-y-2 border-t pt-4 text-sm">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 className="font-semibold">Google Analytics 4{info.scope && (info.scope.host === 'www.ifloorplanner.com' ? ' · Planner landing sessions' : ' · Community landing pages')}</h4>
      {info.accountId && <Link className="underline" href={trafficHref(propertyId, saved, info.accountId)}>View website traffic</Link>}
    </div>
    {info.name && <p className="break-words text-xs text-gray-600">{info.name}
      {info.days !== null && ' · ' + info.days + ' of ' + info.requestedDays + ' days with records'}
      {info.timeZone && ' · ' + info.timeZone}{info.lastSyncedAt && ' · Last checked ' + formatWhen(info.lastSyncedAt)}</p>}
    {info.scope && <p className="break-words">Only sessions starting on <strong>{info.scope.host}</strong> under {info.scope.paths.join(', ')} are included.</p>}
    {notice && <p className="text-gray-600">{notice}</p>}
    {current && <>
      <dl className="grid grid-cols-2 gap-3 rounded-lg bg-stone-50 p-3 sm:grid-cols-4">
        <div><dt className="text-xs text-gray-600">Sessions</dt><dd className="font-semibold tabular-nums">{count.format(current.sessions)}</dd></div>
        <div><dt className="text-xs text-gray-600">Engaged sessions</dt><dd className="font-semibold tabular-nums">{count.format(current.engaged)}
          {usable && current.engagementRatePct !== null && ' (' + count.format(current.engagementRatePct) + '%)'}</dd></div>
        <div><dt className="text-xs text-gray-600">Key events</dt><dd className="font-semibold tabular-nums">{count.format(current.keyEvents)}</dd></div>
        {usable && current.keyEventsPer100Sessions !== null && <div><dt className="text-xs text-gray-600">Key events per 100 sessions</dt><dd className="font-semibold tabular-nums">{count.format(current.keyEventsPer100Sessions)}</dd></div>}
      </dl>
      {previous && <p className="text-xs text-gray-600">Preceding period · {count.format(previous.sessions)} sessions · {count.format(previous.engaged)} engaged sessions · {count.format(previous.keyEvents)} key events</p>}
      <p className="text-xs text-gray-600">Ad filters apply only to campaign data. Key events can repeat and overlap with ad conversions. These records cannot tie sessions to individual campaigns.</p>
    </>}
  </section>
}

function campaignEvidenceHref(propertyId: string, saved: Saved, data: unknown) {
  const scope = { propertyId, start: saved.start, end: saved.end, ...saved.segment }
  if (data && typeof data === 'object' && 'current' in data) {
    const campaign = data.current as Record<string, unknown> | null
    if (typeof campaign?.campaign_id === 'string' && typeof campaign.channel === 'string') {
      const account = typeof campaign.source_account_id === 'string' ? campaign.source_account_id : ''
      return reportHref('campaigns', { ...scope, channel: campaign.channel, account }) +
        '&campaignId=' + encodeURIComponent(campaign.campaign_id)
    }
  }
  return reportHref('campaigns', scope)
}
const input = 'mt-1 rounded-lg border border-gray-300 bg-white p-2 text-sm'
const textarea = input + ' min-h-20 w-full'
const secondary = 'rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-stone-50 disabled:opacity-50'

export type ProductEvent = { id: string; product: string; action: string; purpose: 'release' | 'measurement'; created_at: string }
type DecisionRecord = { document: Document; payload: Recommendation & Required<Pick<Recommendation, 'sourceAnalysis' | 'decision'>>; state: DecisionState }
type Disposition = 'proposed_work' | 'deferred' | 'rejected'

const todayUtc = () => new Date().toISOString().slice(0, 10)
const addDaysUtc = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)
const frozen = (record?: DecisionRecord) => !!record && ['implemented', 'measured'].includes(record.document.status)
const stateTone = (state: DecisionState) => ['rejected', 'withdrawn', 'reject_pending'].includes(state) ? 'bg-stone-200 text-stone-800'
  : state === 'deferred' ? 'bg-amber-100 text-amber-900' : state === 'measured' || state === 'implemented' ? 'bg-emerald-100 text-emerald-900' : 'bg-sky-100 text-sky-900'

function safeLink(value: string) {
  try {
    const u = new URL(value)
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password ? u.toString() : null
  } catch { return null }
}

// Reuse one request id while the submitted form is unchanged, so a retry replays rather than duplicates.
// A recorded decision whose list refresh fails is never resubmitted: only the refresh is retried.
function useIdempotentPost() {
  const pending = useRef<{ key: string; id: string } | null>(null)
  const lastOnDone = useRef<(() => Promise<void>) | null>(null)
  const [state, dispatch] = useReducer(postActionState, idlePostActionState)
  const post = useCallback(async (url: string, value: Record<string, unknown>, onDone: (body: Record<string, unknown>) => Promise<void>,
    validate?: (body: Record<string, unknown>) => string | null) => {
    const identity = JSON.stringify([url, value])
    if (pending.current?.key !== identity) pending.current = { key: identity, id: crypto.randomUUID() }
    dispatch({ type: 'submit' })
    let body: Record<string, unknown> = {}
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...value, requestId: pending.current.id }) })
      body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(typeof body.error === 'string' && body.error ? body.error : 'The decision could not be recorded.')
      // A malformed success keeps the same request id, so a retry replays instead of duplicating.
      const invalid = validate?.(body)
      if (invalid) throw new Error(invalid)
    } catch (failure) {
      dispatch({ type: 'failed', message: failure instanceof Error ? failure.message : 'The decision could not be recorded.' })
      return false
    }
    pending.current = null
    lastOnDone.current = () => onDone(body)
    dispatch({ type: 'recorded' })
    try { await onDone(body) } catch { dispatch({ type: 'refresh_failed' }); return false }
    dispatch({ type: 'refreshed' })
    return true
  }, [])
  const retryRefresh = useCallback(async (onRecovered: () => void) => {
    dispatch({ type: 'retry_refresh' })
    try { await lastOnDone.current?.() } catch { dispatch({ type: 'refresh_failed' }); return }
    dispatch({ type: 'refreshed' }); onRecovered()
  }, [])
  const reset = useCallback(() => { if (!state.refreshPending) pending.current = null; dispatch({ type: 'reset' }) }, [state.refreshPending])
  return { post, busy: state.busy, error: state.error, refreshPending: state.refreshPending, retryRefresh, reset }
}

function RetryRefresh({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  return <button type="button" className={secondary} disabled={busy} onClick={onRetry}>{busy ? 'Refreshing…' : 'Retry refresh'}</button>
}

function DecisionBadge({ record }: { record: DecisionRecord }) {
  const due = isDeferredDueForReview(record.document)
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${due ? 'bg-amber-200 text-amber-950' : stateTone(record.state)}`}>{due ? 'Due for review' : DECISION_STATE_LABELS[record.state]}
    {record.state === 'deferred' && record.payload.decision.reviewAfter && ' · revisit ' + record.payload.decision.reviewAfter}</span>
}

function OutcomeBadge({ direction }: { direction?: OutcomeDirection | null }) {
  if (!direction) return null
  const tone = direction === 'improved' ? 'bg-emerald-100 text-emerald-900' : direction === 'regressed' ? 'bg-rose-100 text-rose-900' : 'bg-stone-100 text-stone-800'
  return <span className={`rounded-full px-3 py-1 text-xs font-medium ${tone}`}>Outcome: {OUTCOME_DIRECTION_LABELS[direction]}</span>
}

/** Scoreboard tiles. Due items are a subset of deferred ones, shown together. */
export function scoreboardTiles(summary: DecisionSummary): Array<[string, string]> {
  const tiles: Array<[string, string]> = [
    ['Proposed', String(summary.proposedWork)], ['Approved', String(summary.approved)], ['Implemented', String(summary.implemented)],
    ['Measured', String(summary.measured)], ['Deferred', `${summary.deferred} (${summary.dueForReview} due)`], ['Rejected', String(summary.rejected)],
    ['Pending rejection', String(summary.rejectPending)],
  ]
  if (summary.withdrawn > 0) tiles.push(['Withdrawn', String(summary.withdrawn)])
  return tiles
}

function DecisionScoreboard({ summary }: { summary: DecisionSummary }) {
  const tiles = scoreboardTiles(summary)
  const outcomes: Array<[string, number]> = [
    ['Improved', summary.outcomes.improved], ['Flat', summary.outcomes.flat], ['Regressed', summary.outcomes.regressed], ['Inconclusive', summary.outcomes.inconclusive],
  ]
  return <div aria-label="Decision scoreboard" className="mt-4 rounded-xl bg-stone-50 p-3 text-sm">
    <p className="text-xs font-semibold uppercase tracking-wide text-gray-600">Decision scoreboard</p>
    <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
      {tiles.map(([label, value]) => <div key={label}><dt className="text-xs text-gray-600">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
    </dl>
    {summary.measured > 0 && <dl aria-label="Measured outcomes" className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t pt-2 text-xs">
      {outcomes.map(([label, value]) => <div key={label} className="flex gap-1"><dt className="text-gray-600">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
      {summary.outcomes.unlabelled > 0 && <div className="flex gap-1"><dt className="text-gray-600">Not labelled</dt><dd className="font-semibold tabular-nums">{summary.outcomes.unlabelled}</dd></div>}
    </dl>}
  </div>
}

type HandoffScope = { start: string; end: string; channel?: string; account?: string; compare?: boolean }
export type ConfirmedHandoff = { briefId: string; href: string }
const BRIEF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const HANDOFF_UNCONFIRMED = 'The draft brief link could not be confirmed. Retry to retrieve it.'

/** Accepts only a console-relative ForgeStudio link to the returned brief for the expected community. */
export function parseHandoffResult(body: unknown, expectedPropertyId: string): ConfirmedHandoff | null {
  if (!body || typeof body !== 'object' || typeof expectedPropertyId !== 'string' || !expectedPropertyId) return null
  const { briefId, href } = body as { briefId?: unknown; href?: unknown }
  if (typeof briefId !== 'string' || !BRIEF_UUID.test(briefId) || typeof href !== 'string') return null
  // Relative paths only: no scheme, protocol-relative or backslash-normalized hosts.
  if (!href.startsWith('/') || href.startsWith('//') || href.includes('\\')) return null
  try {
    const url = new URL(href, 'https://p11.local')
    if (url.origin !== 'https://p11.local' || url.pathname !== '/dashboard/forgestudio') return null
    if (url.searchParams.get('propertyId') !== expectedPropertyId || url.searchParams.get('briefId') !== briefId) return null
    return { briefId, href }
  } catch { return null }
}
export const handoffStorageKey = (propertyId: string, decisionKey: string, revision: number) => `p11.recHandoff.v1:${propertyId}:${decisionKey}:${revision}`
type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>
const sessionStore = (): KeyValueStorage | null => { try { return typeof window === 'undefined' ? null : window.sessionStorage } catch { return null } }
/** Reads a confirmed handoff for this exact decision revision; restricted or corrupt storage reads as none. */
export function readStoredHandoff(storage: KeyValueStorage | null, key: string, expectedPropertyId: string): ConfirmedHandoff | null {
  try { const raw = storage?.getItem(key); return raw ? parseHandoffResult(JSON.parse(raw), expectedPropertyId) : null } catch { return null }
}
export function writeStoredHandoff(storage: KeyValueStorage | null, key: string, value: ConfirmedHandoff): void {
  try { storage?.setItem(key, JSON.stringify(value)) } catch { /* The link still shows for this page view. */ }
}
const noSubscription = () => () => {}

function ForgeBriefHandoff({ propertyId, decisionKey, revision }: { propertyId: string; decisionKey: string; revision: number }) {
  const storageKey = handoffStorageKey(propertyId, decisionKey, revision)
  const storedRaw = useSyncExternalStore(noSubscription, () => { try { return sessionStore()?.getItem(storageKey) ?? null } catch { return null } }, () => null)
  const [created, setCreated] = useState<ConfirmedHandoff | null>(null)
  const { post, busy, error, refreshPending, retryRefresh } = useIdempotentPost()
  const confirmed = created ?? (storedRaw ? readStoredHandoff({ getItem: () => storedRaw, setItem: () => {} }, storageKey, propertyId) : null)
  const create = async () => {
    await post('/api/intelligence/recommendations/handoff', { propertyId, decisionKey, expectedRevision: revision }, async body => {
      const result = parseHandoffResult(body, propertyId)
      if (!result) throw new Error(HANDOFF_UNCONFIRMED)
      writeStoredHandoff(sessionStore(), storageKey, result)
      setCreated(result)
    }, body => parseHandoffResult(body, propertyId) ? null : HANDOFF_UNCONFIRMED)
  }
  if (confirmed) return <p role="status" className="mt-2 text-sm text-emerald-800">Reviewable saved draft brief in ForgeStudio. Nothing was generated or published. <Link className="underline" href={confirmed.href}>Open reviewable draft brief in ForgeStudio</Link></p>
  return <div className="mt-2">
    <button type="button" className={secondary} disabled={busy || refreshPending} onClick={() => void create()}>{busy ? 'Creating draft brief…' : 'Create ForgeStudio draft brief'}</button>
    <p className="mt-1 text-xs text-gray-500">Saves a reviewable draft brief in ForgeStudio from this approved work. Content generation, approval and publishing stay in ForgeStudio.</p>
    {error && <p role="alert" className="console-error mt-2">{error}</p>}
    {refreshPending && <RetryRefresh busy={busy} onRetry={() => void retryRefresh(() => {})} />}
  </div>
}

function BasecampLink({ url }: { url: string }) {
  const href = safeLink(url)
  return href ? <a className="underline" href={href} target="_blank" rel="noopener noreferrer">Basecamp work</a> : null
}

function CardDecision({ propertyId, sourceDocumentId, index, item, linked, canManage, onChanged }: {
  propertyId: string; sourceDocumentId: string; index: number; item: SavedRecommendation; linked?: DecisionRecord; canManage: boolean; onChanged: () => Promise<void>;
}) {
  const [mode, setMode] = useState<Disposition | null>(null)
  const [owner, setOwner] = useState(linked?.payload.owner ?? 'Marketing team')
  const [basecampUrl, setBasecampUrl] = useState(linked?.payload.basecampUrl ?? '')
  const [reviewAfter, setReviewAfter] = useState(() => addDaysUtc(14))
  const [reason, setReason] = useState('')
  const [replacePlan, setReplacePlan] = useState(false)
  const { post, busy, error, refreshPending, retryRefresh, reset } = useIdempotentPost()
  const open = (next: Disposition) => {
    reset(); setMode(next); setReplacePlan(false)
    setReason(next === 'rejected' && linked?.state === 'reject_pending' ? linked.payload.decision.note : '')
  }
  const edit = <T,>(set: (value: T) => void) => (value: T) => { reset(); set(value) }
  const canAct = canManage && !frozen(linked)
  const working = linked && ['proposed_work', 'approved'].includes(linked.state)
  const planDiffers = Boolean(linked && (linked.payload.expectedImpact !== item.expectedImpact || linked.payload.rollback !== item.rollback))
  const actionChanged = Boolean(linked?.payload.releaseEvent && (linked.payload.sourceAnalysis.action !== item.action ||
    JSON.stringify(linked.payload.sourceAnalysis.steps) !== JSON.stringify(item.steps)))
  const submit = async () => {
    if (!mode) return
    const value: Record<string, unknown> = {
      propertyId, sourceDocumentId, recommendationIndex: index, disposition: mode, reason: reason.trim(),
      expectedRevision: linked?.document.revision ?? 0,
      ...(mode === 'proposed_work' ? { owner: owner.trim(), basecampUrl: basecampUrl.trim() } : {}),
      ...(mode === 'proposed_work' && planDiffers && replacePlan ? { replacePlan: true } : {}),
      ...(mode === 'deferred' ? { reviewAfter } : {}),
    }
    if (await post('/api/intelligence/recommendations/decisions', value, onChanged)) setMode(null)
  }
  return <div className="mt-5 border-t pt-4 text-sm">
    {linked && <div className="flex flex-wrap items-center gap-2">
      <DecisionBadge record={linked} />
      <span className="text-gray-600">Owner: {linked.payload.owner}</span>
      <BasecampLink url={linked.payload.basecampUrl} />
      <p className="w-full text-xs text-gray-600">Team note: {linked.payload.decision.note}</p>
    </div>}
    {canAct && <div className="mt-3 flex flex-wrap gap-2">
      {linked?.state === 'reject_pending' && <button type="button" className={secondary} disabled={busy || refreshPending} onClick={() => open('rejected')}>Complete rejection</button>}
      <button type="button" className={secondary} disabled={busy || refreshPending} onClick={() => open('proposed_work')}>{working ? 'Update work' : 'Create work'}</button>
      <button type="button" className={secondary} disabled={busy || refreshPending} onClick={() => open('deferred')}>Defer</button>
      {linked?.state !== 'reject_pending' && <button type="button" className={secondary} disabled={busy || refreshPending} onClick={() => open('rejected')}>Reject</button>}
    </div>}
    {canAct && working && linked?.state === 'approved' && mode === 'proposed_work' && <p className="mt-2 text-xs text-amber-900">Updating approved work returns it to draft for review.</p>}
    {canAct && mode && <form className="mt-3 space-y-3 rounded-xl bg-stone-50 p-4" onSubmit={event => { event.preventDefault(); void submit() }}>
      <fieldset disabled={busy || refreshPending} className="space-y-3">
        <p className="font-semibold">{mode === 'proposed_work' ? 'Propose this as team work' : mode === 'deferred' ? 'Defer this recommendation' : 'Reject this recommendation'}</p>
        {mode === 'proposed_work' && <>
          <label className="flex flex-col">Owner<input className={input} required maxLength={200} value={owner} onChange={event => edit(setOwner)(event.target.value)} /></label>
          <label className="flex flex-col">Basecamp link (optional)<input className={input} type="url" maxLength={2000} value={basecampUrl} onChange={event => edit(setBasecampUrl)(event.target.value)} /></label>
          {planDiffers && <label className="flex items-start gap-2"><input type="checkbox" checked={replacePlan} onChange={event => edit(setReplacePlan)(event.target.checked)} />
            <span>Replace saved expected impact and stop/reverse plan with this AI recommendation</span></label>}
        </>}
        {actionChanged && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">The proposed action changed, so saving this decision will clear the previously attached product action.</p>}
        {mode === 'deferred' && <label className="flex flex-col">Revisit on<input className={input} type="date" required min={todayUtc()} value={reviewAfter} onChange={event => edit(setReviewAfter)(event.target.value)} /></label>}
        <label className="flex flex-col">Reason<textarea className={textarea} required minLength={3} maxLength={1000} value={reason} onChange={event => edit(setReason)(event.target.value)} /></label>
        <div className="flex gap-2">
          <button type="submit" className="console-action-primary" disabled={busy || reason.trim().length < 3}>{busy ? 'Recording…' : 'Record decision'}</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => { reset(); setMode(null) }}>Cancel</button>
        </div>
      </fieldset>
      {error && <p role="alert" className="console-error">{error}</p>}
      {refreshPending && <RetryRefresh busy={busy} onRetry={() => void retryRefresh(() => setMode(null))} />}
    </form>}
  </div>
}

type LifecycleOp = 'save' | 'approve' | 'withdraw' | 'implement' | 'measure'
type RecordedOp = LifecycleOp | 'adopt' | 'reject'
const lifecycleLabels: Record<RecordedOp, string> = {
  save: 'Save details', approve: 'Approve', withdraw: 'Withdraw', implement: 'Record implementation', measure: 'Record measured result',
  adopt: 'Adopt as work', reject: 'Reject',
}
function eventLabel(event: ProductEvent) { return `${event.product} · ${event.action} · ${formatWhen(event.created_at)}` }

/** Lifecycle actions offered for each effective decision state. */
export function recordedDecisionActions(record: Pick<DecisionRecord, 'state' | 'payload'>): Array<{ op: RecordedOp; label: string }> {
  const a = (op: RecordedOp, label = lifecycleLabels[op]) => ({ op, label })
  switch (record.state) {
    case 'deferred': return [a('adopt'), a('reject'), a('withdraw')]
    case 'reject_pending': return [a('reject', 'Complete rejection'), a('adopt')]
    case 'proposed_work': return [a('save', 'Edit details'), a('approve'), a('reject'), a('withdraw')]
    case 'approved': return [record.payload.releaseEvent ? a('implement') : a('save', 'Edit to attach action (returns to draft)'), a('withdraw'), a('reject')]
    case 'implemented': return [a('measure')]
    default: return []
  }
}
/** Measurement events recorded at or after the decision was implemented. */
/** Select value to form state: only a closed-enum direction, or '' (not labelled). */
export function selectOutcomeDirection(value: string): OutcomeDirection | '' {
  return (outcomeDirections as readonly string[]).includes(value) ? value as OutcomeDirection : ''
}
/** Form state to the measured payload: a cleared selection is sent as null, never as free text. */
export function measuredDirection(value: OutcomeDirection | ''): OutcomeDirection | null {
  return value === '' ? null : value
}
export function eligibleMeasurements(events: ProductEvent[], document: Pick<Document, 'updated_at'>) {
  const since = Date.parse(document.updated_at)
  return events.filter(event => event.purpose === 'measurement' && Date.parse(event.created_at) >= since)
}

function RecordedDecision({ propertyId, record, events, canManage, onChanged, handoffScope }: {
  propertyId: string; record: DecisionRecord; events: ProductEvent[]; canManage: boolean; onChanged: () => Promise<void>; handoffScope?: HandoffScope;
}) {
  const { document, payload } = record
  const [op, setOp] = useState<RecordedOp | null>(null)
  const [reason, setReason] = useState('')
  const [details, setDetails] = useState({ owner: payload.owner, basecampUrl: payload.basecampUrl, releaseEvent: payload.releaseEvent ?? '', expectedImpact: payload.expectedImpact, rollback: payload.rollback })
  const [measure, setMeasure] = useState<{ measurementEvent: string; result: string; outcomeDirection: OutcomeDirection | '' }>({ measurementEvent: '', result: '', outcomeDirection: '' })
  const { post, busy, error, refreshPending, retryRefresh, reset } = useIdempotentPost()
  const releases = events.filter(event => event.purpose === 'release')
  const measurements = eligibleMeasurements(events, document)
  const open = (next: RecordedOp) => {
    reset(); setOp(next)
    setReason(next === 'reject' && record.state === 'reject_pending' ? payload.decision.note : '')
  }
  const submit = async () => {
    if (!op) return
    if (op === 'adopt' || op === 'reject') {
      // Rejections and adoptions always go through the decision service so the decision,
      // its reason and its time are recorded together.
      const disposition = op === 'adopt' ? 'proposed_work' : 'rejected'
      const value: Record<string, unknown> = {
        propertyId, sourceDocumentId: payload.sourceAnalysis.documentId, recommendationIndex: payload.sourceAnalysis.recommendationIndex,
        disposition, reason: reason.trim(), expectedRevision: document.revision,
        ...(disposition === 'proposed_work' ? { owner: payload.owner, basecampUrl: payload.basecampUrl } : {}),
      }
      if (await post('/api/intelligence/recommendations/decisions', value, onChanged)) setOp(null)
      return
    }
    const body: Record<string, unknown> = { propertyId, kind: 'recommendation', key: document.key, expectedRevision: document.revision, operation: op, reason: reason.trim() }
    if (op === 'save') body.payload = { ...payload, owner: details.owner.trim(), basecampUrl: details.basecampUrl.trim(), releaseEvent: details.releaseEvent || null, expectedImpact: details.expectedImpact, rollback: details.rollback }
    if (op === 'measure') body.payload = { ...payload, result: measure.result.trim(), measurementEvent: measure.measurementEvent || null, outcomeDirection: measuredDirection(measure.outcomeDirection) }
    if (await post('/api/intelligence', body, onChanged)) setOp(null)
  }
  const status = document.status
  const actions = recordedDecisionActions(record)
  const noMeasurements = op === 'measure' && !measurements.length
  const handoff = ['proposed_work', 'approved'].includes(record.state)
    ? recommendationProductHandoff(payload.sourceAnalysis.category, propertyId, handoffScope) : null
  return <li className="rounded-xl border border-gray-200 p-4 text-sm">
    <div className="flex flex-wrap items-center gap-2"><h4 className="font-semibold">{payload.title}</h4><DecisionBadge record={record} /><span className="rounded-full bg-stone-100 px-3 py-1 text-xs capitalize">{payload.sourceAnalysis.category}</span></div>
    <p className="mt-2 text-gray-600">Owner: {payload.owner} {payload.basecampUrl && <> · <BasecampLink url={payload.basecampUrl} /></>}</p>
    <p className="mt-1">Team note: {payload.decision.note}</p>
    <p className="mt-1 text-xs text-gray-500">From AI analysis {payload.sourceAnalysis.sourceHash.slice(0, 8)} · generated {formatWhen(payload.sourceAnalysis.generatedAt)} · decided {formatWhen(payload.decision.decidedAt)}</p>
    {status === 'measured' && payload.result && <p className="mt-2 rounded-lg bg-emerald-50 p-3">Observed result: {payload.result}</p>}
    {status === 'measured' && <div className="mt-2"><OutcomeBadge direction={payload.outcomeDirection} /></div>}
    {handoff && <p className="mt-2 text-sm"><Link className="underline" href={handoff.href}>{handoff.label}</Link> <span className="text-xs text-gray-500">{handoff.description}</span></p>}
    {canManage && record.state === 'approved' && handoff?.canCreateForgeBrief && payload.executionType === 'content' &&
      <ForgeBriefHandoff propertyId={propertyId} decisionKey={document.key} revision={document.revision} />}
    {['dismissed', 'withdrawn'].includes(status) && <p className="mt-2 text-xs text-gray-500">This can be reconsidered from the matching AI recommendation.</p>}
    {canManage && actions.length > 0 && <div className="mt-3 flex flex-wrap gap-2">
      {actions.map(action => <button key={action.op} type="button" className={secondary} disabled={busy || refreshPending} onClick={() => open(action.op)}>{action.label}</button>)}
    </div>}
    {canManage && status === 'approved' && !payload.releaseEvent && <p className="mt-2 text-xs text-amber-900">Attach a confirmed product action before recording implementation.</p>}
    {canManage && op && <form className="mt-3 space-y-3 rounded-xl bg-stone-50 p-4" onSubmit={event => { event.preventDefault(); void submit() }}>
      <fieldset disabled={busy || refreshPending} className="space-y-3">
        {op === 'save' && <>
          <label className="flex flex-col">Owner<input className={input} required maxLength={200} value={details.owner} onChange={event => { reset(); setDetails({ ...details, owner: event.target.value }) }} /></label>
          <label className="flex flex-col">Basecamp link (optional)<input className={input} type="url" maxLength={2000} value={details.basecampUrl} onChange={event => { reset(); setDetails({ ...details, basecampUrl: event.target.value }) }} /></label>
          <label className="flex flex-col">Confirmed product action<select className={input} value={details.releaseEvent} onChange={event => { reset(); setDetails({ ...details, releaseEvent: event.target.value }) }}>
            <option value="">None yet</option>{releases.map(event => <option key={event.id} value={event.id}>{eventLabel(event)}</option>)}</select></label>
          <label className="flex flex-col">Expected impact<textarea className={textarea} maxLength={8000} value={details.expectedImpact} onChange={event => { reset(); setDetails({ ...details, expectedImpact: event.target.value }) }} /></label>
          <label className="flex flex-col">Stop or reverse<textarea className={textarea} maxLength={8000} value={details.rollback} onChange={event => { reset(); setDetails({ ...details, rollback: event.target.value }) }} /></label>
        </>}
        {op === 'measure' && (measurements.length ? <>
          <label className="flex flex-col">Confirmed measurement action<select className={input} required value={measure.measurementEvent} onChange={event => { reset(); setMeasure({ ...measure, measurementEvent: event.target.value }) }}>
            <option value="">Select a measurement</option>{measurements.map(event => <option key={event.id} value={event.id}>{eventLabel(event)}</option>)}</select></label>
          <label className="flex flex-col">Observed result<textarea className={textarea} required minLength={3} maxLength={8000} value={measure.result} onChange={event => { reset(); setMeasure({ ...measure, result: event.target.value }) }} /></label>
          <label className="flex flex-col">Outcome direction (optional)<select className={input} value={measure.outcomeDirection} onChange={event => { reset(); setMeasure({ ...measure, outcomeDirection: selectOutcomeDirection(event.target.value) }) }}>
            <option value="">Not labelled</option>{outcomeDirections.map(direction => <option key={direction} value={direction}>{OUTCOME_DIRECTION_LABELS[direction]}</option>)}</select></label>
        </> : <p className="text-amber-900">No eligible measurement events recorded since this decision was implemented.</p>)}
        <label className="flex flex-col">Reason<textarea className={textarea} required minLength={3} maxLength={1000} value={reason} onChange={event => { reset(); setReason(event.target.value) }} /></label>
        <div className="flex gap-2">
          <button type="submit" className="console-action-primary" disabled={busy || noMeasurements || reason.trim().length < 3}>{busy ? 'Recording…' : op === 'reject' && record.state === 'reject_pending' ? 'Complete rejection' : lifecycleLabels[op]}</button>
          <button type="button" className={secondary} disabled={busy} onClick={() => { reset(); setOp(null) }}>Cancel</button>
        </div>
      </fieldset>
      {error && <p role="alert" className="console-error">{error}</p>}
      {refreshPending && <RetryRefresh busy={busy} onRetry={() => void retryRefresh(() => setOp(null))} />}
    </form>}
  </li>
}

export function AIRecommendations({ propertyId, propertyName, reportScope, documents, canManage, onChanged, events = [] }: {
  propertyId: string; propertyName: string; reportScope?: ReportScope; documents: Document[]; canManage: boolean; onChanged: () => Promise<void>;
  events?: ProductEvent[];
}) {
  // Team decisions are separate documents keyed by recommendation fingerprint. Legacy
  // manual drafts without AI provenance are intentionally not shown here.
  const decisions: DecisionRecord[] = documents.flatMap(document => {
    if (document.property_id !== propertyId || document.kind !== 'recommendation' || !document.key.startsWith('rec-decision:')) return []
    const parsed = recommendationSchema.safeParse(document.payload)
    if (!parsed.success || !parsed.data.sourceAnalysis || !parsed.data.decision) return []
    return [{ document, payload: parsed.data as DecisionRecord['payload'], state: effectiveRecommendationDecisionState(document) }]
  }).sort((a, b) => b.document.updated_at.localeCompare(a.document.updated_at))
  const summary = summarizeDecisions(decisions.map(record => record.document))
  const decisionByFingerprint = new Map(decisions.map(record => [record.payload.sourceAnalysis.fingerprint, record]))
  const reports = documents.flatMap(document => {
    if (document.property_id !== propertyId || document.kind !== 'recommendation' || ['withdrawn', 'dismissed'].includes(document.status)) return []
    const parsed = aiRecommendationGeneration.safeParse((document.payload as Record<string, unknown>).generation)
    return parsed.success ? [{ document, generation: parsed.data }] : []
  }).sort((a, b) => b.generation.generatedAt.localeCompare(a.generation.generatedAt))
  const segment = selectedSegment(reportScope)
  const [period, updatePeriod] = useState(() => reportScope ? { start: reportScope.start, end: reportScope.end } : defaultPeriod())
  const [preset, setPreset] = useState(() => [30, 90, 180].find(n => {
    const {start, end} = defaultPeriod(n)
    return period.start === start && period.end === end
  })?.toString() ?? 'custom')
  const isValid = (value: typeof period) => !!value.start && !!value.end && value.start <= value.end &&
    value.end <= defaultPeriod().end && Date.parse(value.end) - Date.parse(value.start) <= 365 * DAY_MS
  const setPeriod = (value: typeof period) => {
    updatePeriod(value)
    setSelected('')
    setNotice('')
    if (reportScope && isValid(value)) window.history.replaceState(null, '', reportHref('decisions', {...reportScope, ...value}))
  }
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const mounted = useRef(true)
  const request = useRef(0)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const generate = useCallback(async () => {
    const version = ++request.current
    const current = () => mounted.current && request.current === version
    setBusy(true); setError(''); setNotice('')
    try {
      const response = await fetch('/api/intelligence/recommendations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ propertyId, ...period, segment }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'AI recommendations could not be generated.')
      if (!current()) return
      await onChanged()
      if (!current()) return
      setSelected(body.document.id)
      setNotice(body.reused ? 'The saved analysis already reflects these sources.' : 'AI recommendations updated from the selected community’s evidence.')
    } catch (failure) {
      if (current()) setError(failure instanceof Error ? failure.message : 'AI recommendations could not be generated.')
    } finally { if (current()) setBusy(false) }
  }, [propertyId, period, onChanged, segment])
  const matches = (saved: Saved) => saved.start === period.start && saved.end === period.end &&
    saved.segment?.channel === segment?.channel && saved.segment?.account === segment?.account
  const report = reports.find(item => item.document.id === selected) ?? reports.find(item => matches(item.generation)) ?? reports[0]
  const generation = report?.generation
  const handoffScope: HandoffScope = reportScope
    ? { start: reportScope.start, end: reportScope.end, channel: reportScope.channel, account: reportScope.account, compare: reportScope.compare }
    : period
  return <div className="space-y-6">
    {summary.dueForReview > 0 && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
      {summary.dueForReview} deferred recommendation{summary.dueForReview === 1 ? '' : 's'} due for review. <a className="font-medium underline" href="#recorded-decisions">Review recorded decisions</a>
    </p>}
    <section className="console-panel p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-orange-700">AI analysis</p>
          <h2 className="mt-1 text-xl font-semibold">Recommendations for {propertyName}</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-gray-600">Recommendations use available campaign results, website traffic, recorded outcomes, community knowledge and market research. Each suggestion explains what to change, why, and how to measure it.</p>
        </div>
        {canManage && <button className="console-action-primary" disabled={busy || !isValid(period)} onClick={() => void generate()}>{busy ? 'Analyzing community data…' : generation && matches(generation) ? 'Refresh AI recommendations' : 'Generate AI recommendations'}</button>}
      </div>
      {canManage && <fieldset disabled={busy} className="mt-5 flex flex-wrap items-end gap-3">
        <label className="flex flex-col text-sm">Reporting period<select className={input} value={preset} onChange={event => {
          setPreset(event.target.value)
          if (event.target.value !== 'custom') setPeriod(defaultPeriod(Number(event.target.value)))
        }}><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="180">Last 180 days</option><option value="custom">Custom dates</option></select></label>
        <label className="flex flex-col text-sm">Start date<input className={input} type="date" value={period.start} max={period.end} onChange={event => { setPreset('custom'); setPeriod({ ...period, start: event.target.value }) }} /></label>
        <label className="flex flex-col text-sm">End date<input className={input} type="date" value={period.end} min={period.start} max={defaultPeriod().end} onChange={event => { setPreset('custom'); setPeriod({ ...period, end: event.target.value }) }} /></label>
      </fieldset>}
      <p className="mt-3 text-sm">{segment?.channel === 'ga4' ? 'Website traffic · ' + describeSegment(segment) : 'Campaigns · ' + describeSegment(segment) + ' · Completed UTC dates'}</p>
      {segment && reportScope && <Link className="text-sm underline" href={reportHref('decisions', {...reportScope, ...period, channel: 'all', account: 'all'})}>Include all campaigns</Link>}
      {canManage && !isValid(period) && <p className="mt-3 text-sm text-amber-900" role="alert">Choose up to 366 days ending yesterday or earlier. Today is still in progress.</p>}
      {busy && <p role="status" className="mt-4 text-sm text-gray-600">Comparing campaigns and checking the data. Your saved analysis is still available below.</p>}
      {error && <p role="alert" className="console-error mt-4">{error}</p>}
      {notice && <p role="status" className="mt-4 text-sm text-emerald-800">{notice}</p>}
      <p className="mt-4 text-xs text-gray-500">Recommendations are proposals. Campaign changes, spending and publishing require approval in the relevant product.</p>
    </section>
    {generation ? <>
      <section className="console-panel p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h3 className="font-semibold">Saved analysis · {generation.start}–{generation.end}{generation.segment?.channel !== 'ga4' && ' UTC'} · {describeSegment(generation.segment)}</h3>
          {!matches(generation) && <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">This saved analysis uses different dates or campaign filters. {canManage && 'Generate an analysis to use your current selection.'}</p>}<p className="mt-2 text-sm leading-6">{generation.summary}</p><p className="mt-2 text-xs text-gray-500">Generated {formatWhen(generation.generatedAt)} · {generation.sources.length} saved evidence sources</p></div>
          {reports.length > 1 && <label className="flex flex-col text-sm">Saved analyses<select className={input} value={report.document.id} onChange={event => setSelected(event.target.value)}>{reports.map(item => <option key={item.document.id} value={item.document.id}>{item.generation.start}–{item.generation.end} · {describeSegment(item.generation.segment)} · {new Date(item.generation.generatedAt).toLocaleDateString()}</option>)}</select></label>}
        </div>
        <SavedTraffic propertyId={propertyId} saved={generation} />
        {generation.withheldCount > 0 && <p className="mt-3 text-sm text-gray-600">{generation.withheldCount} additional suggestion{generation.withheldCount === 1 ? ' was' : 's were'} withheld because the evidence did not support it.</p>}
        {!generation.recommendations.length && <p className="mt-4 text-sm">There wasn’t enough data to recommend an action for this period. Connect or refresh your data sources, then analyze again.</p>}
      </section>
      {generation.recommendations.map((item, index) => <article key={`${report.document.id}:${index}`} className="console-panel p-6">
        <div className="flex flex-wrap items-center gap-2 text-xs font-medium"><span className={`rounded-full px-3 py-1 ${item.priority === 'high' ? 'bg-orange-100 text-orange-900' : 'bg-stone-100 text-stone-700'}`}>{item.priority.charAt(0).toUpperCase() + item.priority.slice(1)} priority</span><span className="rounded-full bg-stone-100 px-3 py-1 capitalize">{item.category}</span><span className="text-gray-500">{item.confidence} confidence</span></div>
        <h3 className="mt-3 text-lg font-semibold">{item.title}</h3>
        <p className="mt-3 text-sm leading-6">{item.finding}</p>
        <p className="mt-2 text-sm leading-6 text-gray-600">{item.rationale}</p>
        <div className="mt-5 rounded-xl bg-orange-50 p-4"><h4 className="text-sm font-semibold">Recommended action</h4><p className="mt-2 text-sm leading-6">{item.action}</p><ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6">{item.steps.map((step, i) => <li key={i}>{step}</li>)}</ol></div>
        <dl className="mt-5 grid gap-4 text-sm md:grid-cols-2"><div><dt className="font-semibold">Measure: {item.targetMetric}</dt><dd className="mt-1 leading-6 text-gray-600">{item.measurement}</dd></div><div><dt className="font-semibold">Expected impact</dt><dd className="mt-1 leading-6 text-gray-600">{item.expectedImpact}</dd></div><div><dt className="font-semibold">Stop or reverse</dt><dd className="mt-1 leading-6 text-gray-600">{item.rollback}</dd></div><div><dt className="font-semibold">Limits of the evidence</dt><dd><ul className="mt-1 list-disc space-y-1 pl-5 leading-6 text-gray-600">{item.limitations.map((limit, i) => <li key={i}>{limit}</li>)}</ul></dd></div></dl>
        <details className="mt-5 border-t pt-4"><summary className="cursor-pointer text-sm font-medium">Supporting evidence ({item.evidenceIds.length})</summary><ul className="mt-3 space-y-3 text-sm">{item.evidenceIds.map(id => {
          const source = generation.sources.find(value => value.id === id)
          if (!source) return null
          if (id === 'decisions:prior') return <li key={id}>{decisions.length
            ? <a href="#recorded-decisions" className="underline">{source.label}</a> : <span>{source.label} (team decision context)</span>}
            <p className="mt-1 text-xs text-gray-500">Evidence saved {formatWhen(source.observedAt)}</p></li>
          const analytics = id.startsWith('ga4:')
          const external = !analytics && /^https?:\/\//.test(source.reference)
          const href = analytics ? trafficHref(propertyId, generation, trafficIdentity.safeParse(source.data).data?.accountId ?? null)
            : external ? source.reference : id.startsWith('knowledge:') ? '/dashboard/community' : id.startsWith('market:') ? '/dashboard/marketvision' : campaignEvidenceHref(propertyId, generation, source.data)
          return <li key={id}><a href={href} className="underline" {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{source.label}</a><p className="mt-1 text-xs text-gray-500">Evidence saved {formatWhen(source.observedAt)}</p></li>
        })}</ul></details>
        <CardDecision key={`${report.document.id}:${index}:${decisionByFingerprint.get(recommendationFingerprint(item))?.document.revision ?? 0}`}
          propertyId={propertyId} sourceDocumentId={report.document.id} index={index} item={item}
          linked={decisionByFingerprint.get(recommendationFingerprint(item))} canManage={canManage} onChanged={onChanged} />
      </article>)}
    </> : !busy && <section className="console-panel p-6"><h3 className="font-semibold">AI recommendations</h3><p className="mt-2 text-sm text-gray-600">{canManage ? 'Generate an analysis of this community’s current evidence to see recommended actions.' : 'No AI analysis has been generated for this community yet.'}</p><Link href={reportHref('campaigns', { propertyId, ...period, ...segment })} className="mt-4 inline-block text-sm underline">View campaign performance</Link></section>}
    {decisions.length > 0 && <section id="recorded-decisions" className="console-panel p-6" aria-label="Recorded decisions and proposed work">
      <h3 className="font-semibold">Recorded decisions &amp; proposed work</h3>
      <p className="mt-1 text-sm text-gray-600">Team decisions on AI recommendations. Approval, implementation and measurement are recorded here; external work still happens in the relevant product.</p>
      <DecisionScoreboard summary={summary} />
      <ul className="mt-4 space-y-3">{decisions.map(record => <RecordedDecision key={`${record.document.id}:${record.document.revision}`} propertyId={propertyId} record={record} events={events} canManage={canManage} onChanged={onChanged} handoffScope={handoffScope} />)}</ul>
    </section>}
  </div>
}
