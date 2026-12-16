import {it,expect} from 'vitest'
import {questionPeriod} from './question-period'
import {answerPortfolioQuestion} from './questions'
import type {Portfolio} from './portfolio'
const q='How many leads did we get this month and where did they come from?'
const data={start:'2026-12-01',end:'2026-12-16',properties:[
  {score:{id:'a',name:'Harborlight',inquiries:3,tours:1},inquirySources:[{source:'Manual',inquiries:1},{source:'Website',inquiries:2}],visitActivity:{bookings:4,scheduled:2,attended:1}}
]} as unknown as Portfolio
it('uses UTC month to date only when requested',()=>{
  const window={start:'2026-11-16',end:'2026-12-15'}
  expect(questionPeriod(q,window,new Date('2026-12-16T02:00:00Z'))).toEqual({start:data.start,end:data.end})
  expect(questionPeriod('How many inquiries?',window)).toBe(window)
})
it('answers both halves of a source question with the recorded breakdown',()=>{
  const answer=answerPortfolioQuestion(q,data)
  expect(answer.answer[0]).toContain('3 inquiries')
  expect(answer.answer[0]).toContain('Website (2), Manual (1)')
  expect(answer.evidence[0]).toMatchObject({start:data.start,end:data.end})
})
it('keeps bookings, visits and inquiry outcomes separate',()=>{
  const answer=answerPortfolioQuestion('How many tours did we book?',data).answer[0]
  expect(answer).toContain('4 reservations made, 2 visits scheduled and 1 attended')
  expect(answer).toContain('1 of the 3 inquiries')
})
