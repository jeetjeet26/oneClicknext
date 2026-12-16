import { expect, it } from 'vitest'
import { accountCoverage, recentImportIssues, scheduledImportDays } from './import-status'

const observations = [
  { channel: 'google_ads', account: '1234567890', days: 27 },
  { channel: 'meta_ads', account: '1234567890', days: 26 },
  { channel: 'google_ads', account: null, days: 30 },
]

it('matches formatted account IDs only within the same platform', () => {
  expect(accountCoverage(observations, 'google_ads', '123-456-7890')?.days).toBe(27)
  expect(accountCoverage(observations, 'meta_ads', 'act_1234567890')?.days).toBe(26)
  expect(accountCoverage(observations, 'google_ads', '123-456-7891')).toBeUndefined()
  expect(accountCoverage(observations, 'google_ads', '')).toBeUndefined()
  expect(accountCoverage(observations, 'google_ads', '123-45-67890')).toBeUndefined()
  expect(accountCoverage([{channel: 'google', account: '123-456-7890'}], 'google_ads', '1234567890')).toBeDefined()
})

const failed = {
  status: 'failed', channels: ['google_ads'], created_at: '2026-12-11T20:00:00Z',
  error_message: 'google_ads: Reauthorize Google Ads in Agency advertising settings. Private detail',
}
const success = { ...failed, status: 'complete', error_message: null }
it('surfaces the newest completed attempt per provider without handing raw errors to the panel', () => {
  const issues = recentImportIssues({ offset: 0, items: [
    { ...success, status: 'running' }, { ...success, channels: ['meta_ads'] }, failed, failed,
  ] })
  expect(issues).toEqual([{channel: 'google_ads', partial: false, createdAt: failed.created_at, reauthorize: true}])
})
it('does not present a recovered failure or an older history page as current', () => {
  expect(recentImportIssues({ offset: 0, items: [success, failed] })).toEqual([])
  expect(recentImportIssues({ offset: 20, items: [failed] })).toEqual([])
  expect(recentImportIssues(null)).toEqual([])
})
it('does not infer an authorization problem from a missing day or unrelated failure', () => {
  expect(recentImportIssues({offset: 0, items: [{...failed, status:'partial',error_message:'other'}]}))
    .toMatchObject([{partial: true, reauthorize: false}])
})

it('attributes a mixed-job failure only to the channel reporting it', () => {
  const issues = recentImportIssues({ offset: 0, items: [{
    ...failed, status: 'partial', channels: ['ga4', 'google_ads', 'meta_ads'],
    error_message: 'ga4: Reauthorize Google Analytics in Agency advertising settings.',
  }] })
  expect(issues).toEqual([{ channel: 'ga4', partial: true, createdAt: failed.created_at, reauthorize: true }])
})
it('uses bounded catch-up windows for new or interrupted sources without widening healthy imports', () => {
  const now = Date.parse('2026-12-17T10:00:00Z')
  expect(scheduledImportDays(null, now)).toBe(30)
  expect(scheduledImportDays('not-a-date', now)).toBe(30)
  expect(scheduledImportDays('2026-12-17T04:00:00Z', now)).toBe(7)
  expect(scheduledImportDays('2026-12-10T04:00:00Z', now)).toBe(14)
  expect(scheduledImportDays('2026-12-01T04:00:00Z', now)).toBe(30)
})
