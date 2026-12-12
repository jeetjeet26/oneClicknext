import {createElement} from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe, expect, it} from 'vitest'
import {FactEvidence,FactPicker} from './FactEvidence'
import type {Document, Fact} from '@/utils/intelligence/contracts'

const base:Fact={
  field:'pet_policy_detail',value:'Two pets per home',source:'Community handbook',sourceUrl:'https://example.org/handbook',
  observedAt:'2024-01-01',reviewAfter:'2098-12-31',effectiveFrom:null,effectiveTo:null,
  visibility:'internal',origin:'staff',confidence:null,
}
function render(values:Partial<Fact>) {
  const record:Document={kind:'fact',id:'d',property_id:'p',key:values.field||base.field,status:'draft',
    payload:{...base,...values},locked:false,updated_at:'',actor_id:'a',revision:1}
  return renderToStaticMarkup(createElement(FactEvidence,{record,canApprove:true,busy:false,onApprove:()=>{}}))
}

describe('fact approval context',()=>{
  it('shows the source, effective date and audience at the action',()=>{
    const html=render({visibility:'public',effectiveTo:'2098-09-20'})
    for(const value of [base.value,base.source,base.sourceUrl,base.observedAt,base.reviewAfter,'2098-09-20','Public','I verified the source'])expect(html).toContain(value)
    expect(html).toMatch(/<button[^>]*disabled/)
  })
  it('protects time-sensitive and suggested claims even for internal drafts',()=>{
    for(const values of [{field:'offers'}, {origin:'ai_suggested'}] as const)expect(render(values)).toMatch(/<button[^>]*disabled/)
    expect(render({})).toContain('Internal team only')
  })
  it('holds overdue or unverified evidence for review',()=>{
    expect(render({reviewAfter:'2024-02-01'})).not.toContain('<button')
    expect(render({sourceEvidenceId:'11111111-1111-4111-8111-111111111111',sourceHash:'a'.repeat(64)})).not.toContain('<button')
  })
  it('groups fact types and marks held drafts in the field picker',()=>{
    const html=renderToStaticMarkup(createElement(FactPicker,{field:'market',change:()=>{},unsaved:['offers']}))
    expect(html).toContain('optgroup')
    expect(html).toContain('Offers and terms · unsaved')
  })
})
