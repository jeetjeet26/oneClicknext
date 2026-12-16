'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { connectionsHref, DAY_MS, type ReportScope } from '@/utils/analytics/reporting-period'
import { formatWhen } from '@/utils/format/display'

type Channel = { channel: string; sessions: number; engaged: number; keyEvents: number }
type Traffic = {
  name: string; accountId: string; active: boolean; days: number
  timeZone: string | null; lastSyncedAt: string | null; channels: Channel[]
}
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export function Ga4Traffic({ scope, compact = false }: { scope: ReportScope; compact?: boolean }) {
  const { propertyId, start, end } = scope
  const query = new URLSearchParams({ propertyId, start, end }).toString()
  const [result, setResult] = useState<{ query: string; data?: Traffic | null; failed?: boolean }>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/analytics/traffic?' + query, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw Error()
        const body = await response.json()
        if (body.propertyId !== propertyId || body.start !== start || body.end !== end ||
          (body.traffic !== null && !Array.isArray(body.traffic?.channels))) throw Error()
        if (!controller.signal.aborted) setResult({ query, data: body.traffic })
      }).catch(() => { if (!controller.signal.aborted) setResult({ query, failed: true }) })
    return () => controller.abort()
  }, [query, propertyId, start, end, attempt])

  if (result?.query !== query) return <p role="status" className="text-sm">Checking website traffic…</p>
  if (result.failed) return <p role="status" className="text-sm">Website traffic is unavailable. <button className="underline" onClick={() => {
    setResult(undefined)
    setAttempt(value => value + 1)
  }}>Retry Analytics</button></p>
  const traffic = result.data
  if (!traffic) return compact ? null : <p className="text-sm text-muted-foreground">
    <Link className="underline" href={connectionsHref(scope)}>Set up Google Analytics</Link> to see website traffic alongside campaign results.
  </p>
  if (!compact && scope.channel === 'ga4' && scope.account !== 'all' && scope.account !== traffic.accountId) {
    return <p role="status">This account does not match the linked Analytics property. Choose All accounts to see website traffic.</p>
  }
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1
  const totals = traffic.channels.reduce((sum, item) => ({
    sessions: sum.sessions + item.sessions, engaged: sum.engaged + item.engaged, keyEvents: sum.keyEvents + item.keyEvents,
  }), { sessions: 0, engaged: 0, keyEvents: 0 })
  return <section aria-label="Google Analytics website traffic" className={compact ? 'text-sm' : 'console-panel space-y-3 p-5'}>
    <h3 className="font-medium">Website traffic · Google Analytics 4</h3>
    <p className="text-sm text-muted-foreground">{traffic.name} · {traffic.days} of {days} days with records
      {traffic.timeZone && ' · ' + traffic.timeZone}{traffic.lastSyncedAt && ' · Last checked ' + formatWhen(traffic.lastSyncedAt)}
      {!traffic.active && ' · Imports paused'}</p>
    {!traffic.channels.length ? <p className="text-sm">{traffic.lastSyncedAt
      ? 'No traffic records for these dates. Check the import period.' : 'Waiting for the first successful import.'}</p>
      : <div className="overflow-x-auto"><table className="w-full text-right text-sm tabular-nums">
        <thead><tr className="text-muted-foreground"><th className="py-2 text-left">Channel</th>
          <th className="pl-3">Sessions</th><th className="pl-3">Engaged sessions</th><th className="pl-3">Key events</th></tr></thead>
        <tbody>{!compact && traffic.channels.map(row => <tr key={row.channel} className="border-t">
          <th className="py-2 text-left font-normal" scope="row">{row.channel}</th>
          <td>{number.format(row.sessions)}</td><td>{number.format(row.engaged)}</td><td>{number.format(row.keyEvents)}</td>
        </tr>)}</tbody>
        <tfoot><tr className="border-t font-medium"><th className="py-2 text-left" scope="row">Total</th><td>{number.format(totals.sessions)}</td>
          <td>{number.format(totals.engaged)}</td><td>{number.format(totals.keyEvents)}</td></tr></tfoot>
      </table></div>}
    {!compact && <p className="text-xs text-muted-foreground">Website activity is reported separately. Key events may overlap with ad conversions.</p>}
  </section>
}
