import {describe,expect,it} from 'vitest'
import {auditReadiness,describeBasis,mentionBases} from './measurement-display'

describe('Audit coverage',()=>{
  it('shows independent branded and discovery denominators and excludes broad city prompts',()=>{
    const answer={llm_rank:null,link_rank:null,sov:null,run_id:'model1'}
    const result=mentionBases([
      {...answer,query_id:'a',presence:true,geo_queries:{type:'branded'}},
      {...answer,query_id:'a',presence:false,geo_queries:{type:'branded'}},
      {...answer,query_id:'b',presence:false,geo_queries:{type:'local'}},
      {...answer,query_id:'c',presence:true,geo_queries:{type:'category',weight:0.8}},
    ])
    expect(result.brand).toEqual({mentions:1,answers:2,questions:1})
    expect(describeBasis(result.brand)).toContain('repeats averaged')
    expect(result.discovery).toEqual({mentions:0,answers:1,questions:1})
    expect(describeBasis(result.discovery)).toBe('Mentioned in 0 of 1 answer')
    expect(describeBasis(mentionBases([]).brand)).toBe('No measured answers')
  })
  it('explains the limit per model and offers only valid repeat counts',()=>{
    expect(auditReadiness({queries:75,models:3,repeats:4})).toMatchObject({countAll:900,maximum:4,problem:''})
    expect(auditReadiness({queries:101,models:3,repeats:4}).problem).toContain('1 to 2 repeats')
    expect(auditReadiness({queries:301,models:1,repeats:1}).problem).toContain('Reduce')
    expect(auditReadiness({queries:40,models:0,repeats:1}).problem).toContain('model')
  })
})

it('blocks internal names in paid question sets without rejecting an ordinary customer question',async()=>{
  const {auditNameIssue,hasInternalAuditLabel}=await import('./measurement-display')
  expect(auditNameIssue('')).toContain('public name')
  expect(auditNameIssue('TEST - Harborlight Commons (Onboarding QA)')).toContain('public name')
  expect(auditNameIssue('Harborlight Commons')).toBe('')
  expect(hasInternalAuditLabel('What is TEST - Harborlight Commons?')).toBe(true)
  expect(hasInternalAuditLabel('Where is the latest model home?')).toBe(false)
})
