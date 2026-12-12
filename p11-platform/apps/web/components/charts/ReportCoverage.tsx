import { connectionsHref, type ReportLink } from '@/utils/analytics/reporting-period'
import Link from 'next/link'
import type { BiReport } from '@/utils/analytics/report-data'
import { getMarketingChannelLabel } from '@/utils/analytics/channel-identity'

type Coverage = Pick<BiReport['coverage'], 'accounts' | 'complete' | 'comparable' | 'comparisonReason' | 'requestedDays' | 'currencyKnown'>

export function ReportCoverage({ coverage, scope, previous = true }: {
  coverage: Coverage
  scope: ReportLink
  previous?: boolean
}) {
  const { accounts, complete, comparisonReason, requestedDays, currencyKnown } = coverage
  const warning = !complete || !!comparisonReason || !currencyKnown
  return (
    <section aria-label="Account coverage" className={`space-y-2 rounded-xl border px-4 py-3 text-sm ${warning ? 'border-amber-400/70 bg-amber-400/5' : 'border-border bg-card'}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{!accounts.length ? 'No observed accounts' : 'Recorded days by account'}</h2>
        <Link className="underline underline-offset-2" href={connectionsHref(scope)}>{warning ? 'Check connections and imports' : 'Import history'}</Link>
      </div>
      {accounts.length > 0 && <ul className="flex flex-wrap gap-x-6 gap-y-2">
        {accounts.map(a => <li key={JSON.stringify([a.channel, a.account])} className="break-words">
          {getMarketingChannelLabel(a.channel)} · {a.account || 'Account unknown'} · <strong>{a.days}/{requestedDays}</strong>
          {previous && <span> vs {a.previousDays}/{requestedDays} prior</span>}
          {a.lastDate && <span className="text-muted-foreground"> · Latest {a.lastDate}</span>}
        </li>)}
      </ul>}
      {comparisonReason && <p>{comparisonReason}</p>}
      {!currencyKnown && <p>Spend is unavailable until each account has a confirmed USD currency.</p>}
      <p className="text-xs leading-5 text-muted-foreground">Only sources with records are shown. Missing dates can mean no activity or missing data. Recent conversions may still change.</p>
    </section>
  )
}
