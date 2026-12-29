import { describe, expect, it } from 'vitest'
import { buildIlsComparison, IlsComparisonInputError } from './ils-comparison'

const base = { outcomeScope: 'rental' as const, ilsPackages: [], paidChannels: [], outcomesBySource: [] }

describe('ILS vs paid media unit economics', () => {
  it('compares Apartments.com with Google Ads and Meta Ads', () => {
    const r = buildIlsComparison({
      ...base,
      ilsPackages: [{ source: 'Apartments.com', monthlySpend: 1500 }],
      paidChannels: [{ channel: 'google', spend: 2000, clicks: 400 }, { channel: 'meta_ads', spend: 900 }],
      outcomesBySource: [
        { source: 'apartments_com', inquiries: 30, booked: 10, leases: 3 },
        { source: 'google_ads', inquiries: 40, booked: 8, leases: 4 },
        { source: 'facebook_ads', inquiries: 9, booked: 3, leases: 0 },
      ],
    })
    expect(r.rows.map(x => [x.key, x.category])).toEqual([
      ['google_ads', 'paid_media'], ['meta_ads', 'paid_media'], ['apartments_com', 'ils'],
    ])
    expect(r.rows[0]).toMatchObject({ label: 'Google Ads', spend: 2000, costPerInquiry: 50, costPerTour: 250, costPerOutcome: 500 })
    expect(r.rows[1]).toMatchObject({ spend: 900, costPerInquiry: 100, costPerTour: 300, costPerOutcome: null })
    expect(r.rows[2]).toMatchObject({ label: 'Apartments.com', costPerInquiry: 50, costPerTour: 150, costPerOutcome: 500 })
    expect(r).toMatchObject({ outcomeLabel: 'Leases', totalOutcomes: 7, verifiedSourceSharePct: 100, headlineComparisonHeld: false, holdReason: null })
  })

  it.each([
    ['rental', 'Leases', 2],
    ['for_sale', 'Closings', 5],
    ['other', 'Outcomes', 7],
  ] as const)('uses %s outcomes', (outcomeScope, label, outcomes) => {
    const r = buildIlsComparison({ ...base, outcomeScope, paidChannels: [{ channel: 'google_ads', spend: 70 }],
      outcomesBySource: [{ source: 'google_ads', inquiries: 10, leases: 2, contracts: 9, closings: 5 }] })
    expect(r.outcomeLabel).toBe(label)
    expect(r.rows[0].outcomes).toBe(outcomes)
    expect(r.rows[0].costPerOutcome).toBe(Math.round((70 / outcomes) * 100) / 100)
  })

  it('defaults missing closings to zero for for_sale', () => {
    const r = buildIlsComparison({ ...base, outcomeScope: 'for_sale', outcomesBySource: [{ source: 'zillow', inquiries: 4, leases: 3 }] })
    expect(r.rows[0]).toMatchObject({ outcomes: 0, category: 'ils', spend: null })
    expect(r.verifiedSourceSharePct).toBeNull()
  })

  it('never turns unknown spend into $0, including mixed null and numeric inputs', () => {
    const r = buildIlsComparison({ ...base,
      ilsPackages: [{ source: 'zillow', monthlySpend: null }, { source: 'zumper', monthlySpend: 300 }, { source: 'zumper', monthlySpend: null }],
      outcomesBySource: [{ source: 'zillow', inquiries: 5, booked: 2, leases: 1 }, { source: 'zumper', inquiries: 3, leases: 1 }] })
    for (const row of r.rows) expect(row).toMatchObject({ spend: null, costPerInquiry: null, costPerTour: null, costPerOutcome: null })
  })

  it('keeps a known $0 spend and returns null rather than Infinity or NaN for zero denominators', () => {
    const r = buildIlsComparison({ ...base,
      ilsPackages: [{ source: 'realtor.com', monthlySpend: 0 }],
      paidChannels: [{ channel: 'bing_ads', spend: 250 }],
      outcomesBySource: [{ source: 'realtor_com', inquiries: 2 }] })
    expect(r.rows.find(x => x.key === 'bing_ads')).toMatchObject({ spend: 250, inquiries: 0, costPerInquiry: null, costPerTour: null, costPerOutcome: null })
    expect(r.rows.find(x => x.key === 'realtor_com')).toMatchObject({ label: 'Realtor.com', spend: 0, costPerInquiry: 0, costPerTour: null })
  })

  it('excludes direction taps, profile views and GA4 from leads and paid spend', () => {
    const r = buildIlsComparison({ ...base,
      paidChannels: [{ channel: 'ga4', spend: 0, impressions: 900 }, { channel: 'Google Analytics', spend: null }],
      outcomesBySource: [
        { source: 'gbp_directions', inquiries: 50, leases: 4 },
        { source: 'Direction Taps', inquiries: 20 },
        { source: 'profile-views', inquiries: 10 },
        { source: 'website_sessions', inquiries: 99 },
        { source: 'organic', inquiries: 6, leases: 1 },
      ] })
    expect(r.rows.map(x => x.key)).toEqual(['organic'])
    expect(r.rows[0].category).toBe('organic_or_other')
    expect(r.totalOutcomes).toBe(1)
    expect(r.excludedNonLeadSources).toEqual(['direction_taps', 'ga4', 'gbp_directions', 'google_analytics', 'profile_views', 'website_sessions'])
  })

  it('aggregates duplicate sources after normalization', () => {
    const r = buildIlsComparison({ ...base,
      ilsPackages: [{ source: 'Apartments.com', label: 'Apartments.com Gold', monthlySpend: 0.1 }, { source: 'apartments-com', monthlySpend: 0.2 }],
      paidChannels: [{ channel: 'meta', spend: 100 }, { channel: 'Instagram Ads', spend: 50.55 }],
      outcomesBySource: [
        { source: 'apartments_com', inquiries: 1, booked: 1 },
        { source: 'APARTMENTS.COM', inquiries: 2, leases: 1 },
        { source: 'meta', inquiries: 3 }, { source: 'meta_ads', inquiries: 2, booked: 1 },
      ] })
    expect(r.rows).toHaveLength(2)
    expect(r.rows[0]).toMatchObject({ key: 'meta_ads', spend: 150.55, inquiries: 5, tours: 1, costPerInquiry: 30.11 })
    expect(r.rows[1]).toMatchObject({ key: 'apartments_com', label: 'Apartments.com Gold', spend: 0.3, inquiries: 3, tours: 1, outcomes: 1 })
  })

  it('reports the North Star verified source share', () => {
    const r = buildIlsComparison({ ...base, outcomesBySource: [
      { source: 'zillow', inquiries: 5, leases: 2 },
      { source: 'walk_in', inquiries: 1, leases: 1 },
      { source: 'unknown', inquiries: 3, leases: 1 },
      { source: '', inquiries: 1, leases: 1 },
      { source: 'Direct Untracked', inquiries: 1, leases: 1 },
      { source: 'none', inquiries: 0 },
    ] })
    expect(r).toMatchObject({ totalAttributedOutcomes: 3, totalUnattributedOutcomes: 3, totalOutcomes: 6, verifiedSourceSharePct: 50 })
    const third = buildIlsComparison({ ...base, outcomesBySource: [{ source: 'zillow', inquiries: 1, leases: 2 }, { source: 'unattributed', inquiries: 1, leases: 1 }] })
    expect(third.verifiedSourceSharePct).toBe(66.7)
    expect(buildIlsComparison({ ...base, outcomesBySource: [{ source: 'zillow', inquiries: 8 }] }).verifiedSourceSharePct).toBeNull()
  })

  it('holds the headline comparison when a channel is missing current or prior days', () => {
    const r = buildIlsComparison({ ...base, coverage: [
      { channel: 'meta', expectedDays: 30, observedDays: 28 },
      { channel: 'google_ads', expectedDays: 30, observedDays: 30, previousObservedDays: 29 },
      { channel: 'meta_ads', expectedDays: 30, observedDays: 27 },
      { channel: 'zillow', expectedDays: 30, observedDays: 30, previousObservedDays: 30 },
    ] })
    expect(r.headlineComparisonHeld).toBe(true)
    expect(r.holdReason).toBe('Comparison held because Meta Ads and Google Ads are missing days in the selected or prior period.')
    const one = buildIlsComparison({ ...base, coverage: [{ channel: 'apartments.com', expectedDays: 7, observedDays: 7, previousObservedDays: 6 }] })
    expect(one.holdReason).toBe('Comparison held because Apartments.com is missing days in the selected or prior period.')
    const ok = buildIlsComparison({ ...base, coverage: [{ channel: 'google_ads', expectedDays: 7, observedDays: 7, previousObservedDays: 7 }] })
    expect(ok).toMatchObject({ headlineComparisonHeld: false, holdReason: null })
  })

  it('sorts rows deterministically by category, spend (null last), inquiries and key', () => {
    const input = { ...base,
      ilsPackages: [{ source: 'zumper', monthlySpend: null }, { source: 'zillow', monthlySpend: 500 }, { source: 'newhomesource', monthlySpend: null }],
      paidChannels: [{ channel: 'tiktok_ads', spend: 10 }, { channel: 'google_ads', spend: 10 }, { channel: 'linkedin_ads', spend: null }],
      outcomesBySource: [
        { source: 'referral', inquiries: 1 }, { source: 'organic', inquiries: 1 }, { source: 'direct', inquiries: 4 },
        { source: 'tiktok_ads', inquiries: 3 }, { source: 'zumper', inquiries: 2 },
      ] }
    const keys = buildIlsComparison(input).rows.map(x => x.key)
    expect(keys).toEqual(['tiktok_ads', 'google_ads', 'linkedin_ads', 'zillow', 'zumper', 'newhomesource', 'direct', 'organic', 'referral'])
    const reversed = { ...input, ilsPackages: [...input.ilsPackages].reverse(), paidChannels: [...input.paidChannels].reverse(), outcomesBySource: [...input.outcomesBySource].reverse() }
    expect(buildIlsComparison(reversed).rows.map(x => x.key)).toEqual(keys)
  })

  it.each([
    { ilsPackages: [{ source: 'zillow', monthlySpend: -1 }] },
    { paidChannels: [{ channel: 'google_ads', spend: Number.NaN }] },
    { paidChannels: [{ channel: 'google_ads', spend: Number.POSITIVE_INFINITY }] },
    { paidChannels: [{ channel: 'ga4', spend: -5 }] },
    { outcomesBySource: [{ source: 'zillow', inquiries: -2 }] },
    { outcomesBySource: [{ source: 'zillow', inquiries: 1, leases: Number.NaN }] },
    { coverage: [{ channel: 'meta_ads', expectedDays: 30, observedDays: -1 }] },
  ])('rejects invalid financial input %j', partial => {
    expect(() => buildIlsComparison({ ...base, ...partial })).toThrow(IlsComparisonInputError)
  })

  it.each(['not set', '(not set)', 'n/a', 'direct', 'unknown', 'other', '', 'random_garbage'])('never counts %j as a verified source', source => {
    const r = buildIlsComparison({ ...base, outcomesBySource: [{ source, inquiries: 2, leases: 2 }] })
    expect(r).toMatchObject({ totalAttributedOutcomes: 0, totalUnattributedOutcomes: 2, verifiedSourceSharePct: 0 })
  })

  it('honours an explicit attribution status and declared spend sources', () => {
    const r = buildIlsComparison({ ...base,
      paidChannels: [{ channel: 'nextdoor_ads', spend: 10 }],
      outcomesBySource: [
        { source: 'zillow', inquiries: 1, leases: 1, attributionStatus: 'unattributed' },
        { source: 'google_ads', inquiries: 1, leases: 1, attributionStatus: 'unknown' },
        { source: 'partner_portal', inquiries: 1, leases: 1, attributionStatus: 'verified' },
        { source: 'nextdoor_ads', inquiries: 1, leases: 1 },
        { source: 'resident referral', inquiries: 1, leases: 1 },
        { source: 'unknown', inquiries: 1, leases: 1, attributionStatus: 'verified' },
      ] })
    expect(r).toMatchObject({ totalAttributedOutcomes: 3, totalUnattributedOutcomes: 3, verifiedSourceSharePct: 50 })
  })

  it('prorates monthly ILS packages to the period in integer cents unless period spend is exact', () => {
    const week = buildIlsComparison({ ...base, periodDays: 7,
      ilsPackages: [{ source: 'zillow', monthlySpend: 1500 }, { source: 'zumper', periodSpend: 123.45 }, { source: 'apartments_com', monthlySpend: 100.01 }],
      outcomesBySource: [{ source: 'zillow', inquiries: 7 }] })
    expect(week).toMatchObject({ periodDays: 7, ilsSpendProrated: true })
    expect(week.rows.find(x => x.key === 'zillow')).toMatchObject({ spend: 350, costPerInquiry: 50 })
    expect(week.rows.find(x => x.key === 'zumper')?.spend).toBe(123.45)
    expect(week.rows.find(x => x.key === 'apartments_com')?.spend).toBe(23.34) // round(10001 * 7 / 30) = 2334 cents
    const exact = buildIlsComparison({ ...base, periodDays: 7, ilsPackages: [{ source: 'zillow', periodSpend: 400, monthlySpend: 1500 }] })
    expect(exact).toMatchObject({ ilsSpendProrated: false })
    expect(exact.rows[0].spend).toBe(400)
    const month = buildIlsComparison({ ...base, ilsPackages: [{ source: 'zillow', monthlySpend: 1500 }] })
    expect(month).toMatchObject({ periodDays: 30, ilsSpendProrated: false })
    expect(month.rows[0].spend).toBe(1500)
    const unknown = buildIlsComparison({ ...base, periodDays: 7, ilsPackages: [{ source: 'zillow' }, { source: 'zumper', periodSpend: null }] })
    expect(unknown).toMatchObject({ ilsSpendProrated: false })
    for (const row of unknown.rows) expect(row.spend).toBeNull()
  })

  it.each([0, -7, 7.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects periodDays %s', periodDays => {
    expect(() => buildIlsComparison({ ...base, periodDays })).toThrow(IlsComparisonInputError)
  })

  it('does not hold the headline for non-lead GA4 or direction coverage gaps', () => {
    const r = buildIlsComparison({ ...base, coverage: [
      { channel: 'ga4', expectedDays: 30, observedDays: 3 },
      { channel: 'Google Analytics', expectedDays: 30, observedDays: 30, previousObservedDays: 2 },
      { channel: 'gbp_directions', expectedDays: 30, observedDays: 0 },
      { channel: 'google_ads', expectedDays: 30, observedDays: 30 },
    ] })
    expect(r).toMatchObject({ headlineComparisonHeld: false, holdReason: null })
  })

  it.each([
    { expectedDays: 0, observedDays: 0 },
    { expectedDays: -1, observedDays: 0 },
    { expectedDays: 7.5, observedDays: 7 },
    { expectedDays: Number.POSITIVE_INFINITY, observedDays: 7 },
    { expectedDays: 7, observedDays: 6.5 },
    { expectedDays: 7, observedDays: 7, previousObservedDays: -1 },
    { expectedDays: 7, observedDays: 7, previousObservedDays: 1.5 },
  ])('rejects invalid coverage days %j, including for GA4', days => {
    expect(() => buildIlsComparison({ ...base, coverage: [{ channel: 'google_ads', ...days }] })).toThrow(IlsComparisonInputError)
    expect(() => buildIlsComparison({ ...base, coverage: [{ channel: 'ga4', ...days }] })).toThrow(IlsComparisonInputError)
  })

  it('rounds unit costs from exact integer cents', () => {
    const r = buildIlsComparison({ ...base, paidChannels: [{ channel: 'google_ads', spend: 2.01 }], outcomesBySource: [{ source: 'google_ads', inquiries: 2 }] })
    expect(r.rows[0].costPerInquiry).toBe(1.01)
    const tenth = buildIlsComparison({ ...base, paidChannels: [{ channel: 'google_ads', spend: 0.1 }, { channel: 'google', spend: 0.2 }] })
    expect(tenth.rows[0].spend).toBe(0.3)
  })

  it.each([
    { paidChannels: [{ channel: 'google_ads', spend: Number.MAX_SAFE_INTEGER }] },
    { paidChannels: [{ channel: 'google_ads', spend: 50_000_000_000_000 }, { channel: 'google', spend: 50_000_000_000_000 }] },
    { ilsPackages: [{ source: 'zillow', monthlySpend: 1e300 }] },
    { outcomesBySource: [{ source: 'zillow', inquiries: Number.MAX_SAFE_INTEGER }, { source: 'zillow', inquiries: 1 }] },
    { outcomesBySource: [{ source: 'zillow', inquiries: 1, leases: Number.MAX_SAFE_INTEGER }, { source: 'zillow', inquiries: 1, leases: 1 }] },
  ])('throws instead of overflowing %#', partial => {
    expect(() => buildIlsComparison({ ...base, ...partial })).toThrow(IlsComparisonInputError)
  })
  it.each(['website', 'Website', 'luma_chat', 'lumaleasing', 'phone', 'call', 'sms'])('counts the %s lead capture surface as unattributed unless verified explicitly', source => {
    const r = buildIlsComparison({ ...base, outcomesBySource: [{ source, inquiries: 4, leases: 2 }] })
    expect(r).toMatchObject({ totalAttributedOutcomes: 0, totalUnattributedOutcomes: 2, totalOutcomes: 2, verifiedSourceSharePct: 0 })
    const verified = buildIlsComparison({ ...base, outcomesBySource: [{ source, inquiries: 4, leases: 2, attributionStatus: 'verified' }] })
    expect(verified).toMatchObject({ totalAttributedOutcomes: 2, totalUnattributedOutcomes: 0, verifiedSourceSharePct: 100 })
  })

  describe.each(['website', 'luma_chat', 'lumaleasing', 'phone', 'call', 'sms'])('declared %s capture surface', source => {
    const declarations: Array<[string, Partial<Parameters<typeof buildIlsComparison>[0]>]> = [
      ['paid channel with unknown spend', { paidChannels: [{ channel: source, spend: null }] }],
      ['paid channel with numeric spend', { paidChannels: [{ channel: source, spend: 250 }] }],
      ['ILS package with unknown spend', { ilsPackages: [{ source, monthlySpend: null }] }],
      ['ILS package with numeric spend', { ilsPackages: [{ source, monthlySpend: 300 }] }],
      ['paid channel and ILS package', { paidChannels: [{ channel: source, spend: 250 }], ilsPackages: [{ source, periodSpend: null }] }],
    ]
    it.each(declarations)('stays unattributed when declared as a %s', (_label, declared) => {
      const r = buildIlsComparison({ ...base, ...declared, outcomesBySource: [{ source, inquiries: 4, leases: 2 }] })
      expect(r).toMatchObject({ totalAttributedOutcomes: 0, totalUnattributedOutcomes: 2, verifiedSourceSharePct: 0 })
    })
    it.each(declarations)('is verified only with explicit attributionStatus when declared as a %s', (_label, declared) => {
      const r = buildIlsComparison({ ...base, ...declared, outcomesBySource: [{ source, inquiries: 4, leases: 2, attributionStatus: 'verified' }] })
      expect(r).toMatchObject({ totalAttributedOutcomes: 2, totalUnattributedOutcomes: 0, verifiedSourceSharePct: 100 })
    })
  })

  it('throws instead of overflowing the combined total of attributed and unattributed outcomes', () => {
    expect(() => buildIlsComparison({ ...base, outcomesBySource: [
      { source: 'zillow', inquiries: 1, leases: Number.MAX_SAFE_INTEGER },
      { source: 'unknown', inquiries: 1, leases: 2 },
    ] })).toThrow(IlsComparisonInputError)
  })
})
