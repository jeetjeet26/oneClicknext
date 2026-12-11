import { readMarketingFacts } from '@/utils/analytics/read-marketing-facts'
import { brainActor, brainRpc } from '@/utils/community-brain/server'
import { brainFailure, privateHeaders } from '@/utils/community-brain/http'
import { createServiceClient } from '@/utils/supabase/admin'

export const dynamic = 'force-dynamic'

type Community = { id: string; name: string }
export type PortfolioCommunity = {
  id: string
  name: string
  city: string | null
  leads: number | null
  previousLeads: number | null
  /** Null when this community has no marketing results for the period. */
  spend: number | null
  /** Assistant replies generated in the period, and the tokens they used. Null when usage could not be read. */
  aiReplies: number | null
  aiTokens: number | null
}

const CONCURRENCY = 8

/** One row per community this person may read: new leads and ad spend for the last 30 days. */
export async function GET() {
  try {
    const actor = await brainActor()
    const communities = await brainRpc<Community[]>('brain_list_communities', { p_actor_id: actor, p_capability: 'read' })
    const supabase = createServiceClient()
    // Facts use inclusive calendar dates. Use the same 30 UTC dates for leads and usage.
    const end = new Date()
    end.setUTCHours(24, 0, 0, 0)
    const period = 30 * 86_400_000
    const start = new Date(end.getTime() - period)
    const previousStart = new Date(start.getTime() - period)
    const endDate = new Date(end.getTime() - 1).toISOString().slice(0, 10)
    const ids = communities.map((community) => community.id)
    const { data: details } = ids.length
      ? await supabase.from('properties').select('id, address, settings').in('id', ids)
      : { data: [] }
    const cities = new Map((details ?? []).map((row) => {
      const settings = row.settings as { city?: unknown } | null
      const address = row.address as { city?: unknown } | null
      const city = settings?.city ?? address?.city
      return [row.id, typeof city === 'string' && city.trim() ? city : null] as const
    }))

    // Actual assistant usage: one settled row per completed model call.
    async function assistantUsage(propertyId: string): Promise<{ replies: number; tokens: number } | null> {
      let replies = 0, tokens = 0
      for (let from = 0; from < 20000; from += 1000) {
        const { data, error } = await supabase.from('luma_model_allowance_settlements').select('charged_units')
          .eq('property_id', propertyId).gte('created_at', start.toISOString()).lt('created_at', end.toISOString()).order('created_at').order('model_id').range(from, from + 999)
        if (error) return null
        replies += data.length
        tokens += data.reduce((total, row) => total + Number(row.charged_units || 0), 0)
        if (data.length < 1000) return { replies, tokens }
      }
      // Never report a partial page set as an exact usage total.
      return null
    }

    async function summarize(community: Community): Promise<PortfolioCommunity> {
      const [current, previous, facts, usage] = await Promise.all([
        supabase.from('leads').select('*', { count: 'exact', head: true })
          .eq('property_id', community.id).gte('created_at', start.toISOString()).lt('created_at', end.toISOString()),
        supabase.from('leads').select('*', { count: 'exact', head: true })
          .eq('property_id', community.id).gte('created_at', previousStart.toISOString()).lt('created_at', start.toISOString()),
        readMarketingFacts(supabase, {
          propertyId: community.id, startDate: start.toISOString().slice(0, 10), endDate,
        }).catch(() => null),
        assistantUsage(community.id),
      ])
      return {
        id: community.id,
        name: community.name,
        city: cities.get(community.id) ?? null,
        leads: current.error ? null : current.count ?? 0,
        previousLeads: previous.error ? null : previous.count ?? 0,
        spend: facts?.length ? facts.reduce((total, fact) => total + (Number(fact.spend) || 0), 0) : null,
        aiReplies: usage?.replies ?? null,
        aiTokens: usage?.tokens ?? null,
      }
    }

    const rows: PortfolioCommunity[] = []
    for (let index = 0; index < communities.length; index += CONCURRENCY) {
      rows.push(...await Promise.all(communities.slice(index, index + CONCURRENCY).map(summarize)))
    }
    // Optional: dollars per million tokens, set by the agency. Without it, no cost is estimated.
    const rate = Number(process.env.AI_COST_PER_MILLION_TOKENS)
    return Response.json({ communities: rows, days: 30, costPerMillionTokens: Number.isFinite(rate) && rate > 0 ? rate : null }, { headers: privateHeaders })
  } catch (error) {
    return brainFailure(error)
  }
}
