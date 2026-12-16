import { neutralHousingReply } from '@/utils/compliance/fair-housing'

export type ConversationMessage = {
  conversation_id: string
  role: string
  created_at: string | null
  kind?: ReturnType<typeof replyKind>
}

// Historical chat rows have text but no typed reply outcome. Match the known
// templates, not the visitor's identity or sentiment. Other replies aren't
// necessarily accurate, so this is not a resolution or satisfaction metric.
export function replyKind(content: string | null | undefined) {
  const text = content?.trim().replaceAll('’', "'") ?? ''
  if (/^I'm still getting .+'s property information ready\./i.test(text) ||
      /^.+'s latest property details are being reviewed\./i.test(text)) return 'fallback'
  if (text === neutralHousingReply || text.startsWith('I can only help with questions about ')) return 'redirect'
  return 'other'
}

export function replyMetrics(messages: ConversationMessage[]) {
  const pending = new Map<string, number>()
  let visitors = 0
  let replies = 0
  let fallbacks = 0
  let redirects = 0
  for (const {conversation_id: id, role, kind} of messages) {
    if (role === 'user') {
      visitors++
      pending.set(id, (pending.get(id) || 0) + 1)
    } else if (role === 'assistant') {
      const count = pending.get(id) || 0
      if (kind === 'fallback') fallbacks += count
      else if (kind === 'redirect') redirects += count
      else replies += count
      pending.delete(id)
    }
  }
  return {visitors, replies, fallbacks, redirects, value: visitors ? replies / visitors * 100 : null}
}
