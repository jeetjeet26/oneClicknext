import { expect, it } from 'vitest'
import { rosterReview } from './roster-review'
import type { Member } from '@/utils/team/contracts'

const member: Member = {id:'one',orgId:'agency',name:'Sample Staff',email:'user@example.org',role:'admin',emailConfirmed:true,accessBlocked:false,createdAt:''}
const members = [
  member, {...member,id:'two',name:'sample   STAFF ',email:'other@gmail.com'},
  {...member,id:'three',name:'Lifecycle operator',email:'auto@example.org'},
  {...member,id:'four',name:null,email:'someone@gmail.com',role:'viewer'},
  {...member,id:'five',name:null,email:'client@example.org',role:'viewer'},
]
it('keeps suggested review checks admin-only and does not flag missing names as matches',()=>{
  expect(rosterReview(members,false).size).toBe(0)
  const checks=rosterReview(members,true)
  expect([...checks.keys()]).toEqual(['one','two','three'])
  expect(checks.get('two')).toHaveLength(2)
  expect(checks.get('three')?.[0]).toContain('automation')
  expect(members.every(m=>!m.accessBlocked)).toBe(true)
})
