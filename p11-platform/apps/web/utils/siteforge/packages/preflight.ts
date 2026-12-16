import { resolveFloorplanBindings } from '@/utils/community-brain/floorplans'
import type { PackageSource } from './source'
import { PackageError } from './contracts'

const hasFingerprint = (hash?: string | null) => !!hash && /^[a-f0-9]{64}$/.test(hash)
export function websiteBlockers(source: Pick<PackageSource, 'property' | 'floorplans' | 'assets'>) {
  const errors = new Set<string>()
  const drawings = new Set<string>()
  for (const plan of source.floorplans) {
    if (!plan.floor_plan_image_asset_id && !plan.floor_plan_image_url) continue
    try {
      const [binding] = resolveFloorplanBindings(source.property.id, [plan], source.assets)
      const asset = source.assets.find((a) => a.id === binding.assetId)
      if (asset) drawings.add(asset.id)
      if (asset && asset.rights_status !== 'generated' && hasFingerprint(asset.content_hash)) continue
    } catch {
      // The inventory label stays visible even if several drawings need attention.
    }
    errors.add(
      `${plan.unit_type} needs its original floor plan. Upload the drawing in Community files, choose Floor plan and link the correct plan. Illustrations cannot replace it.`,
    )
  }
  for (const asset of source.assets) {
    if (!drawings.has(asset.id) && !hasFingerprint(asset.content_hash)) {
      errors.add(
        `Upload and approve the original file for “${asset.name}” in Community files before building.`,
      )
    }
  }
  return [...errors]
}

export function requireWebsiteInputs(source: Pick<PackageSource, 'property' | 'floorplans' | 'assets'>) {
  const blockers = websiteBlockers(source)
  if (blockers.length) throw new PackageError(blockers.join(' '), 422)
}

export function displayBuildError(message: string | null) {
  if (!message) return message
  const old = message.match(
    /Register and review the exact original for (.+?) before generation\. Its retained checksum is missing\./,
  )
  return old
    ? `The original file for ${old[1]} could not be verified. Link the approved original in Community knowledge and create a new version.`
    : message
}
