import { expect, it } from 'vitest'
import { draftKey, recipientMatches, rankInbox, type ThreadSummary } from './inbox'

it('isolates replies and notes per staff member, community, channel and visitor', () => {
  const original = draftKey('me', 'here', 'widget', 'jamie')
  const drafts = new Map([[original, { reply: 'Saturday works.', reason: 'Jamie’s appointment' }]])
  expect(drafts.get(draftKey('me', 'here', 'widget', 'morgan'))).toBeUndefined()
  expect(drafts.get(draftKey('other', 'here', 'widget', 'jamie'))).toBeUndefined()
  expect(drafts.get(draftKey('me', 'here', 'phone', 'jamie'))).toBeUndefined()
  expect(drafts.get(draftKey('me', 'there', 'widget', 'jamie'))).toBeUndefined()
  expect(drafts.get(draftKey('me', 'here', 'widget', 'jamie'))?.reply).toBe('Saturday works.')
})
it('will not send against a stale or missing transcript', () => {
  const transcript = { actorId: 'me', propertyId: 'here', conversation: { conversation: { id: 'jamie' } } }
  expect(recipientMatches('me', 'here', 'morgan', transcript)).toBe(false)
  expect(recipientMatches('me', 'there', 'jamie', transcript)).toBe(false)
  expect(recipientMatches('other', 'here', 'jamie', transcript)).toBe(false)
  expect(recipientMatches('me', 'here', 'jamie', null)).toBe(false)
  expect(recipientMatches('me', 'here', 'jamie', transcript)).toBe(true)
})
it('prioritizes unanswered visitors and ranks by message time instead of session creation', () => {
  function thread(id: string, role: string, date: string): ThreadSummary {
    return {
      id,
      created_at: '2025-01-01',
      is_human_mode: true,
      channel: 'widget',
      lead_id: null,
      inbox_archived_at: null,
      messages: [{ id, role, created_at: date }],
    }
  }
  const rows = [
    thread('answered', 'assistant', '2025-06-12'),
    thread('old', 'user', '2025-06-08'),
    thread('recent', 'user', '2025-06-11'),
    { ...thread('done', 'user', '2025-06-09'), inbox_archived_at: '2025-06-09' },
  ]
  expect(rankInbox(rows).map((row) => row.id)).toEqual(['recent', 'old', 'answered', 'done'])
  expect(rankInbox(rows, true).map((row) => row.id)).toEqual(['recent', 'old'])
})
