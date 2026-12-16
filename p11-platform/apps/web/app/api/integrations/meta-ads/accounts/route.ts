import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { isPlatformOperator } from '@/utils/services/platform-operator'
import { NextResponse } from 'next/server'
import { metaAccountId, readMetaAdsAccounts } from '@/utils/marketvision/meta-ads-accounts'

export async function GET() {
  const supabaseAuth = await createClient()
  const { data: { user }, error: authError } = await supabaseAuth.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()
  try {
    const { data: profile } = await supabase.from('profiles').select('org_id, role').eq('id', user.id).single()
    if (!profile?.org_id) {
      return NextResponse.json({ error: 'No organization found' }, { status: 400 })
    }

    // Provider credentials can span clients. Discovery requires a platform operator.
    if (!isPlatformOperator(user.id, profile.role ?? '')) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const result = await readMetaAdsAccounts()
    if ('error' in result) {
      const { error, configured, status } = result
      return NextResponse.json({ error, accounts: [], configured }, { status: configured ? status : 200 })
    }
    const { accounts } = result

    const { data: existingConnections, error } = await supabase
      .from('ad_account_connections')
      .select('account_id, property_id, properties(name)')
      .eq('platform', 'meta_ads')
      .eq('org_id', profile.org_id)
    if (error) throw error

    const linksById = new Map((existingConnections ?? []).map(connection => [
      metaAccountId(connection.account_id), connection,
    ]))
    const accountsWithStatus = [...accounts].map(([id, account]) => {
      const connection = linksById.get(id)
      return {
        ...account,
        id,
        name: account.name || `Account ${id}`,
        linked: !!connection,
        linked_property_id: connection?.property_id ?? null,
        linked_property_name: connection?.properties?.name ?? null,
      }
    })

    return NextResponse.json({ accounts: accountsWithStatus, configured: true }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch {
    return NextResponse.json({
      error: 'Could not load saved Meta Ads connections.', accounts: [], configured: true,
    }, { status: 500 })
  }
}
