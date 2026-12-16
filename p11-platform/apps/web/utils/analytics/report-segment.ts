import { z } from 'zod'
import { getMarketingChannelFilterValues, getMarketingChannelLabel } from './channel-identity'
import { displayAccountId } from './import-status'
import type { ReportScope } from './reporting-period'

export const reportSegment = z.object({
  channel: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/).refine(value => value !== 'all'),
  account: z.string().max(100).optional(),
}).strict()
export type ReportSegment = z.infer<typeof reportSegment>
export function selectedSegment(scope?: ReportScope): ReportSegment | undefined {
  if (!scope || scope.channel === 'all') return undefined
  return { channel: scope.channel, ...(scope.account === 'all' ? {} : { account: scope.account }) }
}
export function marketingFilter(segment?: ReportSegment) {
  return segment ? { channels: getMarketingChannelFilterValues([segment.channel]), sourceAccountId: segment.account } : {}
}
export function describeSegment(segment?: ReportSegment) {
  return segment ? getMarketingChannelLabel(segment.channel) + ' · ' +
    (segment.account === undefined ? 'All accounts' : displayAccountId(segment.channel, segment.account) || 'Unattributed account') : 'All channels and accounts'
}
export function segmentFromParams(query: URLSearchParams) {
  const channel = query.get('channel')
  return channel ? reportSegment.parse({ channel, account: query.get('account') ?? undefined }) : undefined
}
