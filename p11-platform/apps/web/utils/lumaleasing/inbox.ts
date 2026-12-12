export type ThreadSummary = {
  id: string
  channel: string | null
  created_at: string | null
  is_human_mode: boolean | null
  inbox_archived_at: string | null
  lead_id: string | null
  messages: Array<{ id: string; created_at: string | null; role: string | null }>
}
export const needsReply = (row: ThreadSummary) => !row.inbox_archived_at && row.messages[0]?.role === 'user'
export const latestAt = (row: ThreadSummary) => row.messages[0]?.created_at || row.created_at
export function rankInbox(rows: ThreadSummary[], waitingOnly = false) {
  const stamp = (row: ThreadSummary) => Date.parse(latestAt(row) || '') || 0
  return rows
    .filter((row) => !waitingOnly || needsReply(row))
    .sort(
      (a, b) => Number(needsReply(b)) - Number(needsReply(a)) || stamp(b) - stamp(a) || a.id.localeCompare(b.id),
    )
}

export type Draft = { reply: string; reason: string }
export function draftKey(actor: string, property: string, channel: string | null, conversation: string) {
  return JSON.stringify([actor, property, channel, conversation])
}
export function recipientMatches(
  actor: string,
  propertyId: string,
  selected: string,
  transcript: {
    actorId: string
    propertyId: string
    conversation: { conversation: { id: string } }
  } | null,
) {
  return (
    !!actor &&
    !!propertyId &&
    !!selected &&
    transcript?.actorId === actor &&
    transcript.propertyId === propertyId &&
    transcript.conversation.conversation.id === selected
  )
}
