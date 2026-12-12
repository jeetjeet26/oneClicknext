import { describe, expect, it } from 'vitest'
import { propertyFromRoute, switchDestination } from './property-route'
const a = '11111111-1111-4111-8111-111111111111',
  b = '22222222-2222-4222-8222-222222222222'
const url = (path: string) => new URL('/dashboard/' + path, 'https://example.org')
describe('community navigation', () => {
  it('pins the version owner over an unrelated query hint', () => {
    expect(
      propertyFromRoute('/dashboard/siteforge/versions/' + a + '/v1', new URLSearchParams({ propertyId: b })),
    ).toBe(a)
    expect(propertyFromRoute('/dashboard/siteforge/' + a, new URLSearchParams())).toBeNull()
    expect(propertyFromRoute('/dashboard/properties/new', new URLSearchParams({ resume: a }))).toBe(a)
  })
  it('leaves record-bound editors on switch', () => {
    for (const path of ['siteforge/versions/' + a + '/v1', 'siteforge/' + a])
      expect(switchDestination(url(path), b)).toBe('/dashboard/siteforge?propertyId=' + b)
    expect(switchDestination(url('brandforge/' + a + '/create'), b)).toBe('/dashboard/brandforge/' + b)
    expect(switchDestination(url('properties/' + a + '/edit'), b)).toBe('/dashboard?propertyId=' + b)
  })
  it('clears the old record and preserves comparison dates and view', () => {
    expect(switchDestination(url('community?knowledgeFile=old&propertyId=' + a), b)).toBe(
      '/dashboard/community?propertyId=' + b,
    )
    expect(switchDestination(url('intelligence?section=campaigns&campaignId=old&start=2026-01-01'), b)).toBe(
      '/dashboard/intelligence?propertyId=' + b + '&section=campaigns&start=2026-01-01',
    )
    expect(switchDestination(url('home'), b)).toBeNull()
  })
})
