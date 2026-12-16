import { describe, expect, it } from 'vitest'
import { displayBuildError, requireWebsiteInputs, websiteBlockers } from './preflight'
import type { PackageSource } from './source'

function source() {
  return {
    property: { id: 'community' },
    floorplans: ['A1', 'B1', 'C1'].map((id) => ({
      id,
      unit_type: id,
      property_id: 'community',
      floor_plan_image_asset_id: null,
      floor_plan_image_url: 'https://test.invalid/' + id,
    })),
    assets: [],
  } as unknown as PackageSource
}
describe('website readiness', () => {
  it('lists every missing original before queueing and gives the operator one correction path', () => {
    const input = source()
    const errors = websiteBlockers(input)
    expect(errors).toHaveLength(3)
    for (const [i, id] of ['A1', 'B1', 'C1'].entries()) expect(errors[i]).toContain(id)
    expect(() => requireWebsiteInputs(input)).toThrow('Upload the drawing')
    expect(
      displayBuildError(
        'Register and review the exact original for “A1” before generation. Its retained checksum is missing.',
      ),
    ).toMatch(/A1.*Link the approved original/)
  })
  it('rejects AI illustrations and wrong roles even if the file fingerprint is valid', () => {
    const input = source()
    input.floorplans = input.floorplans.slice(0, 1)
    const asset = {
      id: 'asset-a',
      property_id: 'community',
      asset_role: 'brand_example',
      rights_status: 'generated',
      file_url: input.floorplans[0].floor_plan_image_url,
      content_hash: 'a'.repeat(64),
    } as PackageSource['assets'][number]
    input.assets = [asset]
    expect(websiteBlockers(input)).toHaveLength(1)
    asset.asset_role = 'floorplan'
    expect(websiteBlockers(input)).toHaveLength(1)
    asset.rights_status = 'owned'
    expect(websiteBlockers(input)).toHaveLength(0)
    asset.content_hash = null
    expect(websiteBlockers(input)).toHaveLength(1)
    asset.content_hash = 'b'.repeat(64)
    asset.property_id = 'somewhere-else'
    expect(websiteBlockers(input)).toHaveLength(1)
  })
  it('does not demand a drawing where none was supplied', () => {
    const input = source()
    input.floorplans.forEach((plan) => {
      plan.floor_plan_image_url = null
    })
    expect(websiteBlockers(input)).toEqual([])
  })
})
