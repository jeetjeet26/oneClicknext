import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { campaignImportStatus } from '@/utils/analytics/campaign-imports'
import { CampaignImportNotice } from './CampaignImportNotice'

const filters = { channel: null, account: null, compare: true, startDate: '2026-12-09', endDate: '2026-12-15' }
const today = '2026-12-16'
const receipt = {
  platform: 'google_ads', account_id: '1234567890', status: 'fetched_complete',
  created_at: '2026-12-16T10:00:00Z', start_date: filters.startDate, end_date: filters.endDate,
  fetched_count: 0, job: { status: 'complete' },
}
const link = {
  platform: 'google_ads', account_id: '123-456-7890', is_active: true,
  latest: [receipt], through: [receipt], windows: [receipt],
}

function render(links: Parameters<typeof campaignImportStatus>[0], records = 0, scope: Parameters<typeof campaignImportStatus>[1] = filters) {
  const status = campaignImportStatus(links, scope, records, today)
  return renderToStaticMarkup(createElement(CampaignImportNotice, { status, hasData: records > 0 }))
}

describe('Campaign performance coverage messages', () => {
  it('separates missing ad links from a paused connection and a legacy filter', () => {
    expect(render([])).toContain('No matching ad account is linked')
    expect(render([{ ...link, platform: 'ga4' }])).toContain('No matching ad account is linked')
    expect(render([{ ...link, is_active: false }])).toContain('imports are paused')
    expect(render([link], 0, { ...filters, account: '' })).toContain('No matching campaign records')
  })
  it('requires complete empty imports across every selected day and account', () => {
    const split = [{ ...receipt, start_date: '2026-12-13' }, { ...receipt, end_date: '2026-12-12' }]
    const empty = { ...link, windows: split }
    const other = { ...link, account_id: '2222222222', windows: [] }
    expect(render([empty])).toContain('No campaign activity reported')
    expect(render([empty, other])).toContain('No matching campaign records')
    expect(render([empty, other], 0, { ...filters, account: '1234567890', channel: 'google_ads' })).toContain('No campaign activity reported')
    expect(render([{ ...link, windows: split.slice(1) }])).toContain('No matching campaign records')
    expect(render([{ ...link, windows: [{ ...receipt, job: { status: 'partial' } }] }])).toContain('No matching campaign records')
    expect(render([{ ...link, windows: [{ ...receipt, account_id: other.account_id }] }])).toContain('No matching campaign records')
    expect(render([{ ...link, windows: [{ ...receipt, fetched_count: 1 }, receipt] }])).toContain('No matching campaign records')
    expect(render([link], 0, { ...filters, endDate: today })).toContain('No matching campaign records')
    expect(render([link], 1)).toBe('')
  })
  it('keeps saved rows visible and warns about stale or failed imports', () => {
    const failure = { ...link, latest: [{ ...receipt, status: 'failed' }] }
    const stale = { ...link, through: [{ ...receipt, end_date: '2026-12-08' }], windows: [] }
    expect(render([failure])).toContain('Google Ads import failed')
    expect(render([failure], 4)).toContain('2026-12-16 UTC')
    expect(render([stale], 4)).toContain('coverage is out of date')
    expect(render([stale])).toContain('2026-12-08')
    expect(render([stale], 0, { ...filters, startDate: '2026-11-01', endDate: '2026-11-30' })).toContain('No matching campaign records')
    expect(render([failure], 0, { ...filters, channel: 'meta_ads' })).not.toContain('Google Ads import failed')
  })
  it('does not claim a provider outcome when import history cannot be verified', () => {
    const html = renderToStaticMarkup(createElement(CampaignImportNotice, { status:{state:'unavailable'}, hasData:false }))
    expect(html).toContain('Import history could not be checked')
    expect(html).not.toContain('No campaign activity reported')
  })
})
