import {afterEach, expect, it, vi} from 'vitest'
import {leadCsv, loadExportRows} from './export'
import type {RecordLead} from './use-lead-records'
const row = {id:'a',property_id:'p',first_name:' =SUM(A1)',last_name:'A,"B"',source:'manual',phone:'+15551234567',status:'tour_booked',created_at:'2026-12-01',notes:'private'} as RecordLead
const page = (num:number,lead:RecordLead) => Response.json({canManage:true,actorId:'actor',propertyId:'p',hash:'hash',pagination:{page:num,total:2},leads:[lead]})
const read = () => loadExportRows(new URLSearchParams('propertyId=p&createdFrom=2026-11-01'),'hash',2,'actor',new AbortController().signal)
afterEach(()=>{vi.unstubAllGlobals()})
it('exports only reviewed columns and neutralizes spreadsheet formulas',()=>{
  const csv = leadCsv([row],'for_sale')
  expect(csv).toContain("' =SUM(A1)")
  expect(csv).toContain('A,""B""')
  expect(csv).toContain('Appointment booked')
  expect(csv).not.toContain('private')
})
it('keeps list filters, actor and revision hash across all pages', async()=>{
  const fetcher=vi.fn().mockResolvedValueOnce(page(1,row)).mockResolvedValueOnce(page(2,{...row,id:'b'}))
  vi.stubGlobal('fetch',fetcher)
  expect(await read()).toHaveLength(2)
  expect(fetcher.mock.calls[1][0]).toContain('createdFrom=2026-11-01&expectedHash=hash')
})
it.each([{...row,property_id:'other'}, row])('blocks cross-community or duplicate rows', async(other)=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(page(1,row)).mockResolvedValueOnce(page(2,other)))
  await expect(read()).rejects.toThrow('Refresh leads')
})
