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
const GROUP_SIZE = 75
const PAGE_SIZE = 1000
const MAX_BATCH_ROWS = 4000

async function pooled<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await read(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker))
  return results
}

type BatchRow = { property_id: string | null; id?: string; model_id?: string }
type Page<T> = PromiseLike<{ data: T[] | null; count: number | null; error: unknown }>

// Return a complete group for every authorized property, including known empty groups.
// Any capped, changing or oversized source falls back to the existing per-property query.
async function grouped<T extends BatchRow>(ids: string[], load: (from: number) => Page<T>) {
  if (ids.length < 2) return null
  const groups = new Map(ids.map((id) => [id, [] as T[]]))
  const seen = new Set<string>()
  let expected: number | undefined
  for (let from = 0; from < MAX_BATCH_ROWS; from += PAGE_SIZE) {
    const { data, count, error } = await load(from)
    if (
      error ||
      !data ||
      count == null ||
      count > MAX_BATCH_ROWS ||
      (expected != null && count !== expected) ||
      data.length !== Math.min(PAGE_SIZE, count - from)
    )
      return null
    expected = count
    for (const row of data) {
      const group = row.property_id && groups.get(row.property_id)
      const key = row.id ?? row.model_id
      if (!group || !key || seen.has(key)) return null
      seen.add(key)
      group.push(row)
    }
    if (seen.size === expected) return groups
  }
  return null
}

/** One row per community this person may read, with live work separate from the reporting window. */
export async function GET() {
  try {
    const actor = await brainActor()
    const communities = await brainRpc<Community[]>('brain_list_communities', {
      p_actor_id: actor,
      p_capability: 'read',
    })
    const supabase = createServiceClient()
    const period = completedPeriod()
    const until = new Date(addUtcDays(period.end, 1)).toISOString()
    const start = new Date(period.start).toISOString()
    const prior = new Date(period.priorStart).toISOString()

    async function assistantUsage(propertyId: string) {
      let tokens = 0
      let expected: number | undefined
      for (let from = 0; from < 20000; from += PAGE_SIZE) {
        const { data, count, error } = await supabase
          .from('luma_model_allowance_settlements')
          .select('charged_units', { count: 'exact' })
          .eq('property_id', propertyId)
          .gte('created_at', start)
          .lt('created_at', until)
          .order('created_at')
          .order('model_id')
          .range(from, from + PAGE_SIZE - 1)
        if (
          error ||
          !data ||
          count == null ||
          count > 20000 ||
          (expected != null && count !== expected) ||
          data.length !== Math.min(PAGE_SIZE, count - from)
        )
          return null
        expected = count
        tokens += data.reduce((total, row) => total + Number(row.charged_units), 0)
        if (from + data.length === count) return { replies: count, tokens }
      }
      return null
    }

    async function readGroup(group: Community[]) {
      const ids = group.map((c) => c.id)
      const details = supabase.from('properties').select('id, address, settings, property_type').in('id', ids)
      const links = grouped(ids, (from) =>
        supabase
          .from('ad_account_connections')
          .select('id,property_id,account_id,platform,is_active,last_error,error_count,last_synced_at', {
            count: 'exact',
          })
          .in('property_id', ids)
          .eq('is_active', true)
          .order('property_id')
          .order('id')
          .range(from, from + PAGE_SIZE - 1),
      )
      // Retain guarded reconciliation reads, including CSV and historical accounts with no current link.
      const ads = pooled(ids, async (propertyId) => {
        const [facts, accounts] = await Promise.all([
          readMarketingFacts(supabase, { propertyId, startDate: period.start, endDate: period.end }).catch(
            () => null,
          ),
          links,
        ])
        if (accounts) return summarizeAds(facts, accounts.get(propertyId) ?? [])
        const { data, error, count } = await supabase
          .from('ad_account_connections')
          .select('account_id,platform,is_active,last_error,error_count,last_synced_at', { count: 'exact' })
          .eq('property_id', propertyId)
          .eq('is_active', true)
        return summarizeAds(facts, error || data?.length !== count ? null : data)
      })
      const [metadata, leads, usage, inbox, drafts, marketing] = await Promise.all([
        details,
        grouped(ids, (from) =>
          supabase
            .from('leads')
            .select('id,property_id,created_at', { count: 'exact' })
            .in('property_id', ids)
            .gte('created_at', prior)
            .lt('created_at', until)
            .order('property_id')
            .order('id')
            .range(from, from + PAGE_SIZE - 1),
        ),
        grouped(ids, (from) =>
          supabase
            .from('luma_model_allowance_settlements')
            .select('model_id,property_id,charged_units', { count: 'exact' })
            .in('property_id', ids)
            .gte('created_at', start)
            .lt('created_at', until)
            .order('property_id')
            .order('model_id')
            .range(from, from + PAGE_SIZE - 1),
        ),
        grouped(ids, (from) =>
          supabase
            .from('leads')
            .select('id,property_id,created_at', { count: 'exact' })
            .in('property_id', ids)
            .eq('status', 'new')
            .order('property_id')
            .order('created_at')
            .order('id')
            .range(from, from + PAGE_SIZE - 1),
        ),
        grouped(ids, (from) =>
          supabase
            .from('reviews')
            .select('id,property_id,updated_at', { count: 'exact' })
            .in('property_id', ids)
            .eq('response_status', 'draft_ready')
            .order('property_id')
            .order('updated_at')
            .order('id')
            .range(from, from + PAGE_SIZE - 1),
        ),
        ads,
      ])
      const properties = new Map(metadata.data?.map((row) => [row.id, row]))
      const byId = new Map(ids.map((id, index) => [id, marketing[index]]))
      return pooled(group, async ({ id, name }): Promise<PortfolioCommunity> => {
        const row = properties.get(id)
        const settings = row?.settings as { city?: unknown } | null
        const address = row?.address as { city?: unknown } | null
        const city = settings?.city ?? address?.city
        const observed = leads?.get(id)
        const settled = usage?.get(id)
        const waiting = inbox?.get(id)
        const ready = drafts?.get(id)
        async function leadCount(from: string, to: string) {
          const { error, count } = await supabase
            .from('leads')
            .select('*', { count: 'exact', head: true })
            .eq('property_id', id)
            .gte('created_at', from)
            .lt('created_at', to)
          return error ? null : count
        }
        const [current, previous, calls, newLeads, replies] = await Promise.all([
          observed
            ? observed.filter((r) => r.created_at && Date.parse(r.created_at) >= Date.parse(start)).length
            : leadCount(start, until),
          observed
            ? observed.filter((r) => r.created_at && Date.parse(r.created_at) < Date.parse(start)).length
            : leadCount(prior, start),
          settled
            ? {
                replies: settled.length,
                tokens: settled.reduce((sum, item) => sum + Number(item.charged_units), 0),
              }
            : assistantUsage(id),
          waiting
            ? { count: waiting.length, oldest: waiting[0]?.created_at ?? null }
            : supabase
                .from('leads')
                .select('created_at', { count: 'exact' })
                .eq('property_id', id)
                .eq('status', 'new')
                .order('created_at')
                .limit(1)
                .then(({ data, count, error }) =>
                  error || count == null ? null : { count, oldest: data?.[0]?.created_at ?? null },
                ),
          ready
            ? { count: ready.length, oldest: ready[0]?.updated_at ?? null }
            : supabase
                .from('reviews')
                .select('updated_at', { count: 'exact' })
                .eq('property_id', id)
                .eq('response_status', 'draft_ready')
                .order('updated_at')
                .limit(1)
                .then(({ data, count, error }) =>
                  error || count == null ? null : { count, oldest: data?.[0]?.updated_at ?? null },
                ),
        ])
        return {
          id,
          name,
          city: typeof city === 'string' && city.trim() ? city : null,
          goal: row ? communityModel(row).transaction : 'unknown',
          leads: current,
          previousLeads: previous,
          newLeads,
          replies,
          ...byId.get(id)!,
          aiReplies: calls?.replies ?? null,
          aiTokens: calls?.tokens ?? null,
        }
      })
    }

    const rows: PortfolioCommunity[] = []
    for (let index = 0; index < communities.length; index += GROUP_SIZE) {
      rows.push(...(await readGroup(communities.slice(index, index + GROUP_SIZE))))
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
