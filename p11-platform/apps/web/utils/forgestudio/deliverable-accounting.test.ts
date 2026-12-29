import { describe, expect, it } from 'vitest'
import { accountDeliverables, accountPackage, summarizeDeliverables } from './deliverable-accounting'

const kolter = {
  id: 'kolter',
  variantsCount: 16,
  placementsCount: 16,
  livePlacements: 13,
  attentionPlacements: 3,
  revisionsCount: 2,
}

describe('deliverable accounting', () => {
  it('counts the Kolter concept across 16 locations as one deliverable', () => {
    const result = accountDeliverables([kolter])
    expect(result).toMatchObject({
      p11Deliverables: 1,
      otherAgencyDeliverables: 0,
      totalVariants: 16,
      totalPlacements: 16,
      livePlacements: 13,
      attentionPlacements: 3,
      revisions: 2,
      summaryLabel: '1 deliverable · 16 placements · 13 live · 3 need attention',
    })
    expect(result.packages[0]).toMatchObject({ deliveredBy: 'p11', countingRule: 'per_concept', deliverables: 1 })
  })

  it('never lets revisions increase deliverable or variant counts', () => {
    const many = accountPackage({ ...kolter, revisionsCount: 40 })
    const none = accountPackage({ ...kolter, revisionsCount: 0 })
    expect(many.deliverables).toBe(none.deliverables)
    expect(many.variants).toBe(none.variants)
    expect(many.revisions).toBe(40)
  })

  it('counts each localized variant under per_localized_variant', () => {
    const result = accountDeliverables([{ ...kolter, countingRule: 'per_localized_variant' }])
    expect(result.p11Deliverables).toBe(16)
    expect(result.summaryLabel).toBe('16 deliverables · 16 placements · 13 live · 3 need attention')
  })

  it('applies a validated deliverableCountOverride', () => {
    expect(accountPackage({ ...kolter, countingRule: 'per_localized_variant', deliverableCountOverride: 4 }).deliverables).toBe(4)
    expect(accountPackage({ ...kolter, deliverableCountOverride: 0 }).deliverables).toBe(0)
    expect(accountPackage({ ...kolter, deliverableCountOverride: null }).deliverables).toBe(1)
    expect(() => accountPackage({ ...kolter, deliverableCountOverride: -1 })).toThrow(RangeError)
    expect(() => accountPackage({ ...kolter, deliverableCountOverride: 1.5 })).toThrow(RangeError)
  })

  it('excludes other-agency and client work from P11 totals and reports it separately', () => {
    const result = accountDeliverables([
      kolter,
      { id: 'agency', deliveredBy: 'other_agency', variantsCount: 3, placementsCount: 5, livePlacements: 5, attentionPlacements: 0 },
      { id: 'client', deliveredBy: 'client', countingRule: 'per_localized_variant', variantsCount: 2, placementsCount: 2, livePlacements: 1, attentionPlacements: 1 },
    ])
    expect(result.p11Deliverables).toBe(1)
    expect(result.otherAgencyDeliverables).toBe(3)
    expect(result.totalPlacements).toBe(16)
    expect(result.totalVariants).toBe(16)
    expect(result.livePlacements).toBe(13)
    expect(result.attentionPlacements).toBe(3)
    expect(result.summaryLabel).toBe('1 deliverable · 16 placements · 13 live · 3 need attention')
    expect(result.packages.map((pkg) => pkg.countsTowardP11)).toEqual([true, false, false])
  })

  it('formats singular forms and omits the attention clause at zero', () => {
    expect(summarizeDeliverables({ p11Deliverables: 2, totalPlacements: 1, livePlacements: 1, attentionPlacements: 0 })).toBe(
      '2 deliverables · 1 placement · 1 live',
    )
    expect(summarizeDeliverables({ p11Deliverables: 1, totalPlacements: 2, livePlacements: 1, attentionPlacements: 1 })).toBe(
      '1 deliverable · 2 placements · 1 live · 1 needs attention',
    )
    expect(accountDeliverables([]).summaryLabel).toBe('0 deliverables · 0 placements · 0 live')
  })

  it('rejects impossible placement counts', () => {
    expect(() => accountPackage({ ...kolter, livePlacements: 15 })).toThrow(RangeError)
    expect(() => accountPackage({ ...kolter, placementsCount: -1 })).toThrow(RangeError)
  })

  it('rejects counts beyond Number.MAX_SAFE_INTEGER', () => {
    const unsafe = Number.MAX_SAFE_INTEGER + 1
    for (const field of ['variantsCount', 'placementsCount', 'livePlacements', 'attentionPlacements', 'revisionsCount'] as const) {
      expect(() => accountPackage({ ...kolter, placementsCount: unsafe, [field]: unsafe })).toThrow(RangeError)
    }
    expect(() => accountPackage({ ...kolter, deliverableCountOverride: unsafe })).toThrow(RangeError)
    expect(accountPackage({ ...kolter, deliverableCountOverride: Number.MAX_SAFE_INTEGER }).deliverables).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('guards portfolio aggregates against safe-integer overflow', () => {
    const huge = { ...kolter, variantsCount: Number.MAX_SAFE_INTEGER, revisionsCount: 0 }
    expect(() => accountDeliverables([huge, kolter])).toThrow(/totalVariants exceeds the maximum safe integer/)
    const bigOverride = { ...kolter, deliverableCountOverride: Number.MAX_SAFE_INTEGER }
    expect(() => accountDeliverables([bigOverride, { ...kolter }])).toThrow(/p11Deliverables/)
    expect(() =>
      accountDeliverables([
        { ...bigOverride, deliveredBy: 'other_agency' },
        { ...kolter, deliveredBy: 'other_agency' },
      ]),
    ).toThrow(/otherAgencyDeliverables/)
    expect(() => accountPackage({ ...kolter, placementsCount: Number.MAX_SAFE_INTEGER, livePlacements: Number.MAX_SAFE_INTEGER, attentionPlacements: 1 })).toThrow(RangeError)
  })
})
