'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { connectionsHref, DAY_MS, reportHref, type ReportScope } from '@/utils/analytics/reporting-period'
import {
  analyzeTraffic, previousTrafficPeriod, trafficSchema, type Traffic, type TrafficAnalysis, type TrafficMetrics,
} from '@/utils/analytics/traffic-analysis'
import { formatWhen } from '@/utils/format/display'

type Props = { scope: ReportScope, compact?: boolean }
type RequestScope = Pick<ReportScope, 'propertyId' | 'start' | 'end' | 'compare'>
type Snapshot = { traffic: Traffic | null, previous: Traffic | null }

export async function loadTraffic({ propertyId, start, end, compare }: RequestScope, signal: AbortSignal): Promise<Snapshot> {
  async function read(period: { start: string, end: string }) {
    const query = new URLSearchParams({ propertyId, start: period.start, end: period.end })
    const response = await fetch('/api/analytics/traffic?' + query, { cache: 'no-store', signal })
    if (!response.ok) throw Error()
    const body = await response.json()
    if (body.propertyId !== propertyId || body.start !== period.start || body.end !== period.end) throw Error()
    if (body.traffic === null) return null
    const traffic = trafficSchema.parse(body.traffic)
    const days = (Date.parse(period.end) - Date.parse(period.start)) / DAY_MS + 1
    if (traffic.days > days || Boolean(traffic.channels.length) !== Boolean(traffic.days) ||
      (traffic.accountId.includes(':') && !traffic.scope)) throw Error()
    return traffic
  }
  const [traffic, previous] = await Promise.all([
    read({ start, end }),
    compare ? read(previousTrafficPeriod(start, end)).catch(() => null) : null,
  ])
  return { traffic, previous }
}

export function Ga4Traffic({ scope, compact = false }: Props) {
  const { propertyId, start, end } = scope
  const compare = !compact && scope.compare
  const query = JSON.stringify([propertyId, start, end, compare])
  const [result, setResult] = useState<{ query: string, data?: Snapshot }>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    void loadTraffic({ propertyId, start, end, compare }, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult({ query, data })
    }).catch(() => {
      if (!controller.signal.aborted) setResult({ query })
    })
    return () => controller.abort()
  }, [query, propertyId, start, end, compare, attempt])

  if (result?.query !== query) return <p role="status" className="text-sm">Checking website traffic…</p>
  if (!result.data) return <p role="status" className="text-sm">Website traffic is unavailable. <button type="button" className="underline" onClick={() => {
    setResult(undefined)
    setAttempt(value => value + 1)
  }}>Retry Analytics</button></p>
  return <Ga4TrafficReport scope={scope} compact={compact} {...result.data} />
}

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const signed = new Intl.NumberFormat('en-US', { signDisplay: 'exceptZero', maximumFractionDigits: 2 })
const display = (value: number | null, unit = '') => value === null ? '—' : number.format(value) + unit

function Change({ value, unit }: { value?: number | null, unit: string }) {
  return value == null ? null : <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
    <span className="sr-only">Change from prior period </span>{signed.format(value)}{unit}
  </span>
}

function Totals({ report }: { report: TrafficAnalysis }) {
  const { totals, previousPeriod, comparable } = report
  const { delta } = totals
  const metrics = [
    ['Sessions', display(totals.sessions), delta?.sessionsPct, '%'],
    ['Engaged sessions', display(totals.engaged), delta?.engagedPct, '%'],
    ['Engagement rate', display(totals.engagementRatePct, '%'), delta?.engagementRatePp, ' pp'],
    ['Key events', display(totals.keyEvents), delta?.keyEventsPct, '%'],
    ['Key events per 100 sessions', display(totals.keyEventsPer100Sessions), delta?.keyEventsPer100Sessions, ' per 100'],
  ] as const
  return <div className="space-y-2">
    {comparable && <p className="text-xs text-muted-foreground">
      Changes from {previousPeriod.start} to {previousPeriod.end} · pp means percentage points
    </p>}
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border lg:grid-cols-5">
      {metrics.map(([label, value, change, unit]) => <div key={label} className="flex flex-col bg-background p-3 last:col-span-2 lg:last:col-span-1 xl:p-4">
        <dt className="grow text-sm text-muted-foreground">{label}</dt>
        <dd className="mt-2 break-words text-2xl font-semibold tracking-tight tabular-nums">{value}
          <Change value={change} unit={unit} />
        </dd>
      </div>)}
    </dl>
  </div>
}

function ChannelRow({ name, metrics }: { name: string, metrics: TrafficMetrics }) {
  const { sessions, sessionSharePct, engaged, engagementRatePct, keyEvents, keyEventsPer100Sessions, delta } = metrics
  return <tr className="border-t align-top">
    <th scope="row" className="sticky left-0 max-w-44 bg-background py-3 pr-3 text-left font-medium break-words">{name}</th>
    <td className="py-3 pl-3">{display(sessions)}<Change value={delta?.sessionsPct} unit="%" /></td>
    <td className="py-3 pl-4">
      {display(sessionSharePct, '%')}
      {sessionSharePct !== null && <div aria-hidden className="mt-1.5 h-1 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-indigo-500" style={{ width: sessionSharePct + '%' }} />
      </div>}
    </td>
    <td className="py-3 pl-4">{display(engaged)}<Change value={delta?.engagedPct} unit="%" /></td>
    <td className="py-3 pl-4">{display(engagementRatePct, '%')}<Change value={delta?.engagementRatePp} unit=" pp" /></td>
    <td className="py-3 pl-4">{display(keyEvents)}<Change value={delta?.keyEventsPct} unit="%" /></td>
    <td className="py-3 pl-4">{display(keyEventsPer100Sessions)}<Change value={delta?.keyEventsPer100Sessions} unit=" per 100" /></td>
  </tr>
}

function Channels({ report }: { report: TrafficAnalysis }) {
  const { paid, organic, contrast } = report
  return <section className="space-y-2">
    <h4 className="font-semibold">Traffic by session channel</h4>
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Website traffic by channel">
      <table className="w-full min-w-[680px] text-right text-sm tabular-nums">
        <caption className="sr-only">GA4 default session channels, with paid and organic subtotals where available</caption>
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="sticky left-0 min-w-32 bg-background py-2 text-left font-medium">Channel</th>
            {['Sessions', 'Session share', 'Engaged sessions', 'Engagement rate', 'Key events', 'Key events per 100 sessions'].map(label =>
              <th key={label} scope="col" className="max-w-28 py-2 pl-4 font-medium">{label}</th>)}
          </tr>
        </thead>
        <tbody>
          {report.channels.map(row => <ChannelRow key={row.channel} name={row.channel} metrics={row} />)}
        </tbody>
        {(paid || organic) && <tfoot className="border-t-2">
          {paid && <ChannelRow name="Paid subtotal" metrics={paid} />}
          {organic && <ChannelRow name="Organic subtotal" metrics={organic} />}
        </tfoot>}
      </table>
    </div>
    {(paid || organic) && <p className="text-xs text-muted-foreground">
      Subtotals group paid and organic channels only. Direct, referral and other sources still count toward total sessions.
    </p>}
    {contrast && <p className="rounded-lg bg-muted/60 px-4 py-3 text-sm leading-6 tabular-nums">
      <strong className="font-semibold">Paid minus organic</strong>
      {' · '}{signed.format(contrast.engagementRatePp)} percentage points in engagement
      {' · '}{signed.format(contrast.keyEventsPer100Sessions)} key events per 100 sessions
    </p>}
  </section>
}

function WebsiteScope({ traffic }: { traffic: Traffic }) {
  const scope = traffic.scope
  if (!scope) return null
  const planner = /(^|\.)ifloorplanner\.com$/i.test(scope.host)
  return <p className="mt-2 break-words text-sm">
    <strong className="font-medium">{planner ? 'iFloorPlanner landing sessions only' : 'Selected landing pages only'}</strong>
    {' · '}Sessions must start on <span className="font-medium">{scope.host}</span> under {scope.paths.join(', ')}.
  </p>
}

export function Ga4TrafficReport({ scope, compact = false, traffic, previous }: Props & Snapshot) {
  if (!traffic) return compact ? null : <p className="text-sm text-muted-foreground">
    <Link className="underline" href={connectionsHref(scope)}>Set up Google Analytics</Link> to see website traffic alongside campaign results.
  </p>
  if (!compact && scope.channel === 'ga4' && scope.account !== 'all' && scope.account !== traffic.accountId) {
    return <p role="status">This account does not match the linked Analytics property. Choose All accounts to see website traffic.</p>
  }
  const report = analyzeTraffic(traffic, previous, scope.start, scope.end, { compare: !compact && scope.compare })
  const { totals, days, signals, limitations } = report
  const warning = !report.currentUsable || (scope.compare && !report.comparable)
  return <section aria-label="Google Analytics website traffic" className={compact ? 'space-y-2 text-sm' : 'console-panel space-y-5 p-4 sm:p-6'}>
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className={compact ? 'font-medium' : 'text-lg font-semibold'}>Website traffic · Google Analytics 4</h3>
        <p className="mt-1 break-words text-sm text-muted-foreground">{traffic.name} · {traffic.days} of {days} days with records
          {traffic.timeZone && ' · ' + traffic.timeZone}{traffic.lastSyncedAt && ' · Last checked ' + formatWhen(traffic.lastSyncedAt)}
          {!traffic.active && ' · Imports paused'}</p>
        <WebsiteScope traffic={traffic} />
      </div>
      {!compact && traffic.channels.length > 0 && <Link className="inline-flex items-center gap-1 rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted"
        href={reportHref('decisions', { ...scope, channel: 'all', account: 'all' })}>
        AI recommendations across all channels <ArrowUpRight aria-hidden size={15} />
      </Link>}
    </header>
    {!traffic.channels.length ? <p className="text-sm">{traffic.lastSyncedAt
      ? 'No traffic records for these dates. Check the import period.' : 'Waiting for the first successful import.'}</p>
      : compact ? <p className="tabular-nums">{display(totals.sessions)} sessions · {display(totals.engaged)} engaged sessions · {display(totals.keyEvents)} key events</p>
        : <>
          {warning && <p role="status" className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950">{limitations[0]}</p>}
          <Totals report={report} />
          <Channels report={report} />
          {signals.length > 0 && <section className="space-y-3 border-t pt-4">
            <h4 className="font-semibold">What to check next</h4>
            <ul className="space-y-4">
              {signals.map(signal => <li key={signal.title} className="border-l-2 border-indigo-300 pl-3 text-sm leading-6">
                <h5 className="font-medium">{signal.title}</h5>
                <p className="text-muted-foreground">{signal.detail}</p>
                <p>{signal.action}</p>
              </li>)}
            </ul>
          </section>}
          <footer className="space-y-1 border-t pt-3 text-xs leading-5 text-muted-foreground">
            <p>Engagement rate is the share of sessions that were engaged. The count of key events per 100 sessions can exceed 100.</p>
            {limitations.slice(warning ? 1 : 0).map(note => <p key={note}>{note}</p>)}
          </footer>
        </>}
  </section>
}
