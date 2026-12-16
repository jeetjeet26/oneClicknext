import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { PropertyPerformance } from './PropertyPerformance'

vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }))
vi.mock('@/components/layout/PropertyContext', () => ({
  usePropertyContext: () => ({ currentProperty: { id: 'community', name: 'Community' }, hasLoadedProperties: true }),
}))
vi.mock('@/components/charts', () => ({
  DateRangePicker: () => null, ScheduleReportModal: () => null, CSVUploadModal: () => null,
}))

it.each([true, false])('keeps comparison available on scoped GA4 reports with compare=%s', compare => {
  const account = '123456789:' + 'e'.repeat(32)
  const scope = { propertyId: 'community', start: '2026-10-01', end: '2026-10-07', channel: 'ga4', account, compare }
  const html = renderToStaticMarkup(createElement(PropertyPerformance, { scope }))
  expect(html).toContain('aria-pressed="' + compare + '"')
  expect(html).toContain('>Compare</span>')
  expect(html).toContain('>Google Analytics · 123456789</option>')
  expect(html).toContain(account)
  expect(html.replace(/<[^>]*>/g, '')).not.toContain(account)
})
