'use client'
import { completedPeriod, DAY_MS, reportHref, type ReportScope } from '@/utils/analytics/reporting-period'
import { selectedSegment, describeSegment } from '@/utils/analytics/report-segment'
import { formatWhen } from '@/utils/format/display'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { z } from 'zod'
import type { Document } from '@/utils/intelligence/contracts'
import { aiRecommendationGeneration } from '@/utils/intelligence/recommendation-contracts'

function defaultPeriod(days = 30) {
  const {start, end} = completedPeriod(days)
  return { start, end }
}

type Saved = ReturnType<typeof aiRecommendationGeneration.parse>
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

export function AIRecommendations({ propertyId, propertyName, reportScope, documents, canManage, onChanged }: {
  propertyId: string; propertyName: string; reportScope?: ReportScope; documents: Document[]; canManage: boolean; onChanged: () => Promise<void>;
}) {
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
  return <div className="space-y-6">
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
          const analytics = id.startsWith('ga4:')
          const external = !analytics && /^https?:\/\//.test(source.reference)
          const href = analytics ? trafficHref(propertyId, generation, trafficIdentity.safeParse(source.data).data?.accountId ?? null)
            : external ? source.reference : id.startsWith('knowledge:') ? '/dashboard/community' : id.startsWith('market:') ? '/dashboard/marketvision' : campaignEvidenceHref(propertyId, generation, source.data)
          return <li key={id}><a href={href} className="underline" {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>{source.label}</a><p className="mt-1 text-xs text-gray-500">Evidence saved {formatWhen(source.observedAt)}</p></li>
        })}</ul></details>
      </article>)}
    </> : !busy && <section className="console-panel p-6"><h3 className="font-semibold">AI recommendations</h3><p className="mt-2 text-sm text-gray-600">{canManage ? 'Generate an analysis of this community’s current evidence to see recommended actions.' : 'No AI analysis has been generated for this community yet.'}</p><Link href={reportHref('campaigns', { propertyId, ...period, ...segment })} className="mt-4 inline-block text-sm underline">View campaign performance</Link></section>}
  </div>
}
