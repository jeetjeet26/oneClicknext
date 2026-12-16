import { expect, it } from 'vitest'
import { replyKind, replyMetrics } from './reply-metrics'
import { neutralHousingReply } from '@/utils/compliance/fair-housing'

const user = {conversation_id:'one',role:'user',created_at:null}
const answer = (text:string) => ({...user,role:'assistant',kind:replyKind(text)})

it('counts missing details and housing redirects separately from regular replies', () => {
  expect(replyMetrics([
    user, answer("I'm still getting Harborlight's property information ready."),
    user, answer(neutralHousingReply),
    user, answer("Harborlight’s latest property details are being reviewed."),
  ])).toEqual({visitors:3,replies:0,fallbacks:2,redirects:1,value:0})
})
it('keeps conversations separate and closes a group of questions on the first reply', () => {
  expect(replyMetrics([user,user,{ ...user, conversation_id:'two' },answer('Covered parking.'),answer('Follow-up')]))
    .toMatchObject({replies:2,visitors:3})
  expect(replyMetrics([]).value).toBeNull()
})
