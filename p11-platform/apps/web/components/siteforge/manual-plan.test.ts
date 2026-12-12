import {describe, expect, it} from 'vitest'
import {createFloorPlanPreview, ManualFloorPlanAdapter} from '@/utils/siteforge/providers/floor-plans'
import {labelsFor, planDiff, planPayload, readPlan} from './manual-plan'

describe('manual plan changes', () => {
  it.each([
    ['epoca', 2215, 3490, 765, 1088],
    ['cayman', 999900, 1349000, 1400, 1650],
    ['homesite-302', 1200000, null, null, 1650],
    ['studio', null, 2100, 500, null],
  ] as const)('preserves both independent bounds when editing only %s notes', (key, low, high, small, large) => {
    const original = readPlan({
      canonical_key:key, unit_type:'Plan 1', bedrooms:0, bathrooms:1,
      sqft_min:small, sqft_max:large, rent_min:low, rent_max:high, available_count:0,
      floor_plan_image_url:'https://example.com/plan.jpg', floor_plan_image_alt:'Accessible studio',
    })
    const changed={...original, specials:'Revised description'}
    expect(planDiff(original, changed)).toEqual(['specials'])
    const preview=createFloorPlanPreview(new ManualFloorPlanAdapter(),[planPayload(changed)])
    expect(preview.errors).toEqual([])
    const row=preview.rows[0]
    expect(row.canonical_key).toBe(key)
    expect(row.sqft_min).toBe(small ?? undefined)
    expect(row.sqft_max).toBe(large ?? undefined)
    expect(row.rent_min).toBe(low ?? undefined)
    expect(row.rent_max).toBe(high ?? undefined)
    expect(row.available_count).toBe(0)
    expect(row.floor_plan_image_alt).toBe('Accessible studio')
  })
  it('separates base prices, asking prices, and monthly rents without guessing an unknown model',()=>{
    expect(labelsFor('for_sale','plan-1').rent).toContain('plan base price')
    expect(labelsFor('for_sale','homesite-3').rent).toContain('homesite asking price')
    expect(labelsFor('for_sale','homesite-3').applyUrl).toContain('appointment')
    expect(labelsFor('rental','plan-1').rent).toContain('monthly base rent')
    expect(labelsFor('rental','plan-1').specials).toContain('Lease terms')
    expect(labelsFor('unknown','plan-1').rent).not.toMatch(/rent|sale/)
  })
})
