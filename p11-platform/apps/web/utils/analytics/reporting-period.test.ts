import { describe, expect, it } from 'vitest'
import { connectionsHref, completedPeriod, readReportScope, reportHref } from './reporting-period'
import { campaignScope, nextImportCheck } from './import-status'
import { selectedSegment } from './report-segment'

describe('report context', () => {
  it('uses adjacent, equal, complete windows even across a UTC leap day', () => {
    expect(completedPeriod(30, new Date('2024-03-01T00:00:01Z'))).toEqual({
      start:'2024-01-31', end:'2024-02-29', priorStart:'2024-01-01', priorEnd:'2024-01-30',
    })
  })
  it('passes dates, comparison mode and account through report and import handoffs', () => {
    const scope = {propertyId:'example',start:'2025-01-01',end:'2025-01-30',channel:'google_ads',account:'123',compare:false}
    for (const href of [reportHref('decisions',scope), connectionsHref(scope)]) {
      const params = new URL(href,'https://console.example').searchParams
      expect(readReportScope(params,scope.propertyId)).toEqual(scope)
      expect(readReportScope(params,'different').account).toBe('all')
    }
  })
  it('preserves the explicit unattributed account filter and discards invalid dates', () => {
    const scope=readReportScope(new URLSearchParams('channel=meta_ads&account=&start=2025-02-29&end=2025-03-01'),'example')
    expect(selectedSegment(scope)).toEqual({channel:'meta_ads',account:''})
    expect(scope.end).toBe(completedPeriod().end)
  })
})
describe('ad imports', () => {
  it('reports the next scheduled check in UTC through a year boundary', () => {
    expect(nextImportCheck(new Date('2025-12-31T19:00Z')).toISOString()).toBe('2026-01-01T00:00:00.000Z')
  })
  it('summarizes valid restrictions without exposing campaign IDs or granting wider scope on invalid settings', () => {
    expect(campaignScope('meta_ads',{})).toBe('All campaigns')
    expect(campaignScope('meta_ads',{ campaign_ids:['771','992'] })).toBe('2 selected campaigns')
    for(const ids of [null, [], ['771','771'], ['not-an-id']]) expect(campaignScope('meta_ads',{campaign_ids:ids})).toContain('needs review')
  })
})
