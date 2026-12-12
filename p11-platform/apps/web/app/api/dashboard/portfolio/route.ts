import { completedPeriod, addUtcDays } from '@/utils/analytics/reporting-period'
import { summarizeAds, type CommunityRow } from '@/utils/portfolio/attention'
import { communityModel } from '@/utils/community-model'
import { readMarketingFacts } from '@/utils/analytics/read-marketing-facts'
import { brainActor, brainRpc } from '@/utils/community-brain/server'
import { brainFailure, privateHeaders } from '@/utils/community-brain/http'
import { createServiceClient } from '@/utils/supabase/admin'

export const dynamic = 'force-dynamic'

type Community = { id: string; name: string }
export type PortfolioCommunity = CommunityRow

const CONCURRENCY = 8

/** One row per community this person may read: new leads and ad spend for the last 30 days. */
export async function GET() {
  try {
    const actor = await brainActor()
    const communities = await brainRpc<Community[]>('brain_list_communities', {
      p_actor_id: actor,
      p_capability: 'read',
    })
    const supabase = createServiceClient()
    const period = completedPeriod()
    const end = new Date(addUtcDays(period.end, 1))
    const start = new Date(period.start)
    const previousStart = new Date(period.priorStart)
    const endDate = period.end
    const ids = communities.map((community) => community.id)
    const { data: details } = ids.length
      ? await supabase.from('properties').select('id, address, settings, property_type').in('id', ids)
      : { data: [] }
    const metadata = new Map(
      (details ?? []).map((row) => {
        const settings = row.settings as { city?: unknown } | null
        const address = row.address as { city?: unknown } | null
        const city = settings?.city ?? address?.city
        return [
          row.id,
          { city: typeof city === 'string' && city.trim() ? city : null, goal: communityModel(row).transaction },
        ] as const
      }),
    )

    // Actual assistant usage: one settled row per completed model call.
    async function assistantUsage(propertyId: string): Promise<{ replies: number; tokens: number } | null> {
      let replies = 0,
        tokens = 0
      for (let from = 0; from < 20000; from += 1000) {
        const { data, error } = await supabase
          .from('luma_model_allowance_settlements')
          .select('charged_units')
          .eq('property_id', propertyId)
          .gte('created_at', start.toISOString())
          .lt('created_at', end.toISOString())
          .order('created_at')
          .order('model_id')
          .range(from, from + 999)
        if (error) return null
        replies += data.length
        tokens += data.reduce((total, row) => total + Number(row.charged_units || 0), 0)
        if (data.length < 1000) return { replies, tokens }
      }
      // Never report a partial page set as an exact usage total.
      return null
    }

    async function summarize(community: Community): Promise<PortfolioCommunity> {
      const [current, previous, facts, usage, links, newLeads, drafts] = await Promise.all([
        supabase
          .from('leads')
          .select('*', { count: 'exact', head: true })
          .eq('property_id', community.id)
          .gte('created_at', start.toISOString())
          .lt('created_at', end.toISOString()),
        supabase
          .from('leads')
          .select('*', { count: 'exact', head: true })
          .eq('property_id', community.id)
          .gte('created_at', previousStart.toISOString())
          .lt('created_at', start.toISOString()),
        readMarketingFacts(supabase, {
          propertyId: community.id,
          startDate: start.toISOString().slice(0, 10),
          endDate,
        }).catch(() => null),
        assistantUsage(community.id),
        supabase
          .from('ad_account_connections')
          .select('account_id, platform, is_active, last_error, error_count, last_synced_at', { count: 'exact' })
          .eq('property_id', community.id)
          .eq('is_active', true),
        // Live work is separate from the completed reporting window. Never return contact data.
        supabase
          .from('leads')
          .select('created_at', { count: 'exact' })
          .eq('property_id', community.id)
          .eq('status', 'new')
          .order('created_at')
          .limit(1),
        supabase
          .from('reviews')
          .select('updated_at', { count: 'exact' })
          .eq('property_id', community.id)
          .eq('response_status', 'draft_ready')
          .order('updated_at')
          .limit(1),
      ])
      return {
        id: community.id,
        name: community.name,
        city: metadata.get(community.id)?.city ?? null,
        goal: metadata.get(community.id)?.goal ?? 'unknown',
        newLeads:
          newLeads.error || newLeads.count == null
            ? null
            : { count: newLeads.count, oldest: newLeads.data?.[0]?.created_at ?? null },
        replies:
          drafts.error || drafts.count == null
            ? null
            : { count: drafts.count, oldest: drafts.data?.[0]?.updated_at ?? null },
        leads: current.error ? null : (current.count ?? 0),
        previousLeads: previous.error ? null : (previous.count ?? 0),
        ...summarizeAds(facts, links.error || links.data?.length !== links.count ? null : links.data),
        aiReplies: usage?.replies ?? null,
        aiTokens: usage?.tokens ?? null,
      }
    }

    const rows: PortfolioCommunity[] = []
    for (let index = 0; index < communities.length; index += CONCURRENCY) {
      rows.push(...(await Promise.all(communities.slice(index, index + CONCURRENCY).map(summarize))))
    }
    // Optional: dollars per million tokens, set by the agency. Without it, no cost is estimated.
    const rate = Number(process.env.AI_COST_PER_MILLION_TOKENS)
    return Response.json(
      {
        communities: rows,
        period,
        checkedAt: new Date().toISOString(),
        days: 30,
        costPerMillionTokens: Number.isFinite(rate) && rate > 0 ? rate : null,
      },
      { headers: privateHeaders },
    )
  } catch (error) {
    return brainFailure(error)
  }
}
