import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess, validatePropertyManagerAccess } from '@/utils/services/auth-guard'
import {
  channelAuthorityIdSchema,
  channelAuthorityInputSchema,
  type ChannelAuthorityRow,
} from '@/utils/forgestudio/channel-authority'

const TABLE = 'community_channel_authorities'
const COLUMNS =
  'id, org_id, property_id, channel, action, authority_holder, p11_capability, effective_start, effective_end, notes, updated_by, created_at, updated_at'
const CHANNEL_AUTHORITY_PAGE_SIZE = 500
const MAX_PAGES = 200

const respond = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

// The table and RPCs are newer than the generated Database types; keep calls on
// an untyped client and type rows explicitly until types are regenerated.
const db = (): SupabaseClient => createServiceClient() as unknown as SupabaseClient

type RpcResult = { state?: string; authority?: ChannelAuthorityRow }

async function currentUser() {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser()
  return user
}

async function propertyOrgId(client: SupabaseClient, propertyId: string): Promise<string | null> {
  const { data } = await client.from('properties').select('org_id').eq('id', propertyId).maybeSingle()
  return (data as { org_id?: string | null } | null)?.org_id ?? null
}

class IncompleteScanError extends Error {}

/** Reads every scoped row in id-ordered pages and proves the scan matched the exact count. */
async function readAllAuthorities(client: SupabaseClient, propertyId: string, orgId: string): Promise<ChannelAuthorityRow[]> {
  const rows: ChannelAuthorityRow[] = []
  let expected: number | null = null
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * CHANNEL_AUTHORITY_PAGE_SIZE
    const { data, error, count } = await client
      .from(TABLE)
      .select(COLUMNS, { count: 'exact' })
      .eq('property_id', propertyId)
      .eq('org_id', orgId)
      .order('id', { ascending: true })
      .range(from, from + CHANNEL_AUTHORITY_PAGE_SIZE - 1)
    if (error) throw error
    if (typeof count !== 'number') throw new IncompleteScanError('Channel authority count unavailable')
    if (expected === null) expected = count
    else if (count !== expected) throw new IncompleteScanError('Channel authority changed during the scan')
    const batch = (data ?? []) as ChannelAuthorityRow[]
    rows.push(...batch)
    if (batch.length < CHANNEL_AUTHORITY_PAGE_SIZE) break
  }
  if (expected === null || rows.length !== expected || new Set(rows.map((row) => row.id)).size !== rows.length) {
    throw new IncompleteScanError('Channel authority scan was incomplete')
  }
  return rows.sort(
    (a, b) =>
      a.channel.localeCompare(b.channel) ||
      a.action.localeCompare(b.action) ||
      b.effective_start.localeCompare(a.effective_start) ||
      a.id.localeCompare(b.id),
  )
}

export async function GET(request: NextRequest) {
  try {
    const user = await currentUser()
    if (!user) return respond({ error: 'Sign in to see channel authority.' }, 401)
    const propertyId = channelAuthorityIdSchema.safeParse(request.nextUrl.searchParams.get('propertyId'))
    if (!propertyId.success) return respond({ error: 'Select a community.' }, 400)
    const access = await validatePropertyAccess(user.id, propertyId.data)
    if (!access.authorized) return respond({ error: 'Community access required.' }, 403)
    const client = db()
    const orgId = await propertyOrgId(client, propertyId.data)
    if (!orgId) return respond({ error: 'Community access required.' }, 403)
    return respond({ authorities: await readAllAuthorities(client, propertyId.data, orgId) })
  } catch {
    return respond({ error: 'Channel authority could not be loaded.' }, 503)
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await currentUser()
    if (!user) return respond({ error: 'Sign in to change channel authority.' }, 401)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return respond({ error: 'Send a valid channel authority.' }, 400)
    }
    const parsed = channelAuthorityInputSchema.safeParse(body)
    if (!parsed.success) {
      return respond({ error: 'Send a valid channel authority.', issues: parsed.error.issues.map((issue) => issue.message) }, 400)
    }
    const input = parsed.data
    const access = await validatePropertyManagerAccess(user.id, input.propertyId)
    if (!access.authorized) return respond({ error: 'Community management access is required to change channel authority.' }, 403)
    const { data, error } = await db().rpc('create_community_channel_authority', {
      p_actor_id: user.id,
      p_property_id: input.propertyId,
      p_payload: {
        channel: input.channel,
        action: input.action,
        authorityHolder: input.authorityHolder,
        p11Capability: input.p11Capability,
        effectiveStart: input.effectiveStart,
        effectiveEnd: input.effectiveEnd ?? null,
        notes: input.notes ? input.notes : null,
      },
    })
    if (error) throw error
    const result = (data ?? {}) as RpcResult
    if (result.state === 'forbidden') return respond({ error: 'Community management access is required to change channel authority.' }, 403)
    if (result.state === 'invalid') return respond({ error: 'Send a valid channel authority.' }, 400)
    if (result.state !== 'saved' || !result.authority) throw new Error('Channel authority result unconfirmed')
    return respond({ authority: result.authority }, 201)
  } catch {
    return respond({ error: 'Channel authority could not be saved.' }, 503)
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const user = await currentUser()
    if (!user) return respond({ error: 'Sign in to change channel authority.' }, 401)
    const id = channelAuthorityIdSchema.safeParse(request.nextUrl.searchParams.get('id'))
    const propertyId = channelAuthorityIdSchema.safeParse(request.nextUrl.searchParams.get('propertyId'))
    if (!id.success || !propertyId.success) return respond({ error: 'Choose a channel authority to remove.' }, 400)
    const access = await validatePropertyManagerAccess(user.id, propertyId.data)
    if (!access.authorized) return respond({ error: 'Community management access is required to change channel authority.' }, 403)
    const { data, error } = await db().rpc('delete_community_channel_authority', {
      p_actor_id: user.id,
      p_property_id: propertyId.data,
      p_id: id.data,
    })
    if (error) throw error
    const result = (data ?? {}) as RpcResult
    if (result.state === 'forbidden') return respond({ error: 'Community management access is required to change channel authority.' }, 403)
    if (result.state === 'not_found') return respond({ error: 'Channel authority not found.' }, 404)
    if (result.state === 'invalid') return respond({ error: 'Choose a channel authority to remove.' }, 400)
    if (result.state !== 'deleted') throw new Error('Channel authority result unconfirmed')
    return respond({ deleted: id.data })
  } catch {
    return respond({ error: 'Channel authority could not be removed.' }, 503)
  }
}
