import { sharedAnalyticsSources } from '@/utils/analytics/shared-properties'
import { NextResponse } from 'next/server'
import { googleAdsOperator } from '@/utils/marketvision/google-ads-operator'
import { analyticsAccess, listAnalyticsProperties, readAnalyticsGrant } from '@/utils/analytics/ga4'

export async function GET() {
  try {
    const operator = await googleAdsOperator()
    if (!operator) return NextResponse.json({ error: 'A platform operator must link Analytics properties.' }, { status: 403 })
    const { db, orgId } = operator
    const saved = await readAnalyticsGrant(db, orgId)
    if (!saved) return NextResponse.json({ error: 'Authorize Google Analytics in Agency advertising first.' }, { status: 409 })
    const signal = AbortSignal.timeout(20_000)
    const properties = await listAnalyticsProperties(await analyticsAccess(saved, signal), signal)
    const { data, count, error } = await db.from('ad_account_connections')
      .select('account_id', { count: 'exact' }).eq('org_id', orgId).eq('platform', 'ga4')
    if (error || !data || count !== data.length) throw Error('Could not confirm Analytics links.')
    const linked = new Set(data.map(row => row.account_id.split(':')[0]))
    return NextResponse.json({
      configured: true, accounts: properties.filter(item => !sharedAnalyticsSources.has(item.id)).map(item => ({ ...item, linked: linked.has(item.id) })),
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Could not list Google Analytics properties. Review agency authorization and Analytics Admin API access.' }, { status: 502 })
  }
}
