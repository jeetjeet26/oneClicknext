import { expect, it } from 'vitest'
import { fileSize, faqPairs } from './presentation'

it('uses human-readable file sizes',()=>{
  expect(fileSize(13599512)).toBe('13 MB')
  expect(fileSize(1024)).toBe('1 KB')
  expect(fileSize(0)).toBe('0 bytes')
})
it('displays labeled and structured FAQs without losing source wording or inventing missing answers',()=>{
  const rows = [{question:'Pets?',answer:'Ask the team.'},{question:'Parking?',answer:'Garage only.'}]
  expect(faqPairs('Q: Pets? A: Ask the team. Question: Parking? Answer: Garage only.')).toEqual(rows)
  expect(faqPairs(JSON.stringify(rows))).toEqual(rows)
  expect(faqPairs('Q: Pets? A: Ask the team. Q: Parking?')).toEqual([])
  expect(faqPairs('See the conditions first. Q: Pets? A: Ask the team.')).toEqual([])
  expect(faqPairs('[{"question":"Pets?","answer":"Ask","conditions":"fees apply"}]')).toEqual([])
})
it('separates plain question and answer sentences only when boundaries are clear',()=>{
  const text='Is this a real property? No, Harborlight Commons is a fictional test community. What plans are available? S1 studio/520 sq ft, A1 one-bedroom/740 sq ft, B1 two-bedroom/1,080 sq ft.'
  const rows=faqPairs(text)
  expect(rows).toHaveLength(2)
  expect(rows[1].question).toBe('What plans are available?')
  expect(rows.map(r=>r.question+' '+r.answer).join(' ')).toBe(text)
  expect(faqPairs('Is this a real property? Are you sure? No.')).toEqual([])
  expect(faqPairs('Does this work? Ask the team. Unknown topic? Unknown answer.')).toEqual([])
})
