import type { CampaignImportStatus } from '@/utils/analytics/campaign-imports'
import { getMarketingChannelLabel } from '@/utils/analytics/channel-identity'

export function CampaignImportNotice({ status, hasData }: { status?: CampaignImportStatus; hasData: boolean }) {
  let title = 'No matching campaign records'
  let detail = 'Check the dates, channel and account filters. Missing records alone cannot confirm zero activity.'
  if (status?.state === 'failed') {
    title = getMarketingChannelLabel(status.channel) + ' import failed'
    detail = 'An account’s latest import failed on ' + status.date + ' UTC. Check its import history before relying on these results.'
  } else if (status?.state === 'stale') {
    title = getMarketingChannelLabel(status.channel) + ' coverage is out of date'
    detail = 'The most recent completed report for a linked account ends on ' + status.date + '. Check imports for the remaining dates.'
  } else if (hasData) return null
  else if (status?.state === 'unlinked') {
    title = 'No matching ad account is linked'
    detail = 'Check the selected accounts or link Google Ads or Meta Ads to import campaigns.'
  } else if (status?.state === 'paused') {
    title = 'Campaign imports are paused'
    detail = 'Review the linked accounts to resume imports. Previously saved records remain available.'
  } else if (status?.state === 'empty') {
    title = 'No campaign activity reported'
    detail = 'Completed imports returned no campaign rows for every selected date and linked account. This reflects the campaigns included in those imports.'
  } else if (status?.state === 'unavailable') {
    detail = 'Import history could not be checked. Refresh the report or open Data imports to verify coverage.'
  }
  return <div role="status" className={hasData ? 'space-y-1 rounded-xl border border-amber-400/70 bg-amber-400/5 p-4 text-sm' : 'space-y-2'}>
    <h2 className={hasData ? 'font-semibold' : 'text-xl font-semibold'}>{title}</h2>
    <p>{detail}</p>
  </div>
}
