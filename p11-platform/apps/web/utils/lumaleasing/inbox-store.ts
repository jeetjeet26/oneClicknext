import { lumaPublicName } from './identity'
import { createHash } from 'node:crypto'
import { createServiceClient } from '@/utils/supabase/admin'
import { InventoryError } from '@/utils/knowledge/inventory'
import { needsReply, rankInbox, latestAt, type ThreadSummary } from './inbox'

// Only after conversationActor plus the native scoped RPC have authorized this property.
// Page through compact metadata, never full messages. System notices (including
// takeover) do not count as replies. Keep contact and message text on the selected page.
async function summaries(propertyId: string, includeArchived: boolean, leadId?: string, widgetOnly = false) {
  const db = createServiceClient(),
    rows: ThreadSummary[] = []
  let cursor = ''
  for (;;) {
    let query = db
      .from('conversations')
      .select('id,channel,lead_id,created_at,is_human_mode,inbox_archived_at,messages(id,created_at,role)')
      .eq('property_id', propertyId)
      .in('messages.role', ['assistant', 'user'])
      .order('id')
      .limit(500)
      .order('created_at', { referencedTable: 'messages', ascending: false, nullsFirst: false })
      .order('id', { referencedTable: 'messages', ascending: false })
      .limit(1, { referencedTable: 'messages' })
    if (leadId) query = query.eq('lead_id', leadId)
    if (widgetOnly) query = query.eq('channel', 'widget')
    if (!includeArchived) query = query.is('inbox_archived_at', null)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error || !data) throw new InventoryError('Inbox activity could not be checked. Refresh to try again.')
    rows.push(...data)
    if (data.length < 500) break
    cursor = data[data.length - 1].id
  }
  return rows
}

export async function orderedInbox(
  propertyId: string,
  archived: boolean,
  leadId: string | undefined,
  waitingOnly: boolean,
  offset: number,
  expected?: string,
) {
  const rows = rankInbox(await summaries(propertyId, archived, leadId), waitingOnly)
  const hash = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  if (expected && hash !== expected)
    throw new InventoryError('The inbox changed. Refresh to see the latest conversations.', 409)
  const page = rows.slice(offset, offset + 25),
    db = createServiceClient()
  const leadIds = page.flatMap((row) => (row.lead_id ? [row.lead_id] : [])),
    messageIds = page.flatMap((row) => row.messages.map((m) => m.id))
  const [people, messages] = await Promise.all([
    leadIds.length
      ? db.from('leads').select('id,first_name,last_name,email').eq('property_id', propertyId).in('id', leadIds)
      : { data: [], error: null },
    messageIds.length
      ? db
          .from('messages')
          .select('id,conversation_id,content')
          .in(
            'conversation_id',
            page.map((r) => r.id),
          )
          .in('id', messageIds)
      : { data: [], error: null },
  ])
  if (people.error || messages.error)
    throw new InventoryError('The inbox changed. Refresh to load the current page.')
  const items = page.map((row) => {
    const lead = people.data?.find((item) => item.id === row.lead_id)
    const last = messages.data?.find((item) => item.id === row.messages[0]?.id && item.conversation_id === row.id)
    return {
      id: row.id,
      channel: row.channel,
      humanMode: row.is_human_mode,
      archivedAt: row.inbox_archived_at,
      createdAt: row.created_at,
      needsReply: needsReply(row),
      latestAt: latestAt(row),
      lastMessage: last ? { content: last.content?.slice(0, 160) } : null,
      lead: lead ? { name: [lead.first_name, lead.last_name].filter(Boolean).join(' '), email: lead.email } : null,
    }
  })
  return { items, count: rows.length, hash, offset }
}

export async function overviewDetails(propertyId: string) {
  const cancelled = createServiceClient()
    .from('tour_bookings')
    .select('id', { count: 'exact', head: true })
    .eq('property_id', propertyId)
    .eq('source', 'lumaleasing')
    .eq('status', 'cancelled')
  const db=createServiceClient()
  const [threads, bookings, widget, publicName, disclosures] = await Promise.all([
    summaries(propertyId, false, undefined, true),
    cancelled,
    db.from('lumaleasing_config').select('is_active').eq('property_id',propertyId).maybeSingle(),
    lumaPublicName(db,propertyId).catch(()=>null),
    db.from('property_legal_configs').select('id').eq('property_id',propertyId)
      .eq('status','approved').lte('effective_at',new Date().toISOString()).limit(1).maybeSingle(),
  ])
  return {
    widgetState:widget.error?'unknown':!widget.data?'unconfigured':widget.data.is_active?'active':'inactive',
    publicName,
    disclosuresApproved:disclosures.error?null:!!disclosures.data,
    waitingHandoffs: threads.filter((row) => row.is_human_mode && needsReply(row)).length,
    cancelledTours: bookings.error ? null : bookings.count,
  }
}
