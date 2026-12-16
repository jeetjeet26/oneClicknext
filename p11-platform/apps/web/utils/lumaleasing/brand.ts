import type {createServiceClient} from '@/utils/supabase/admin'
import {normalizeBrandAssetRow} from '@/utils/brandforge/normalize'

export type LogoChoice = {id:string;name:string;content_hash:string|null;governance_revision:number}
export type WidgetBrand = {primary_color?:string; secondary_color?:string; logo?:LogoChoice}

/** Never pass an arbitrary URL from the brand contract straight into a public
 * widget. Offer a single, reviewed, same-community asset via the logo workflow. */
export async function approvedWidgetBrand(db:ReturnType<typeof createServiceClient>,propertyId:string) {
  const brand = await db.from('property_brand_assets')
    .select('id,revision,approval_status,contract_hash,contract_version,brand_origin,approved_at,section_1_introduction,section_2_positioning,section_3_target_audience,section_4_personas,section_5_name_story,section_6_logo,section_7_typography,section_8_colors,section_9_design_elements,section_10_photo_yep,section_11_photo_nope,section_12_implementation')
    .eq('property_id',propertyId).eq('approval_status','approved').order('revision',{ascending:false}).limit(1).maybeSingle()
  if (brand.error || !brand.data) return null
  const contract=normalizeBrandAssetRow(brand.data)
  const colors=contract.colors.roles.filter(item=>/^#[0-9a-f]{6}$/i.test(item.hex))
  const result:WidgetBrand = {
    primary_color:colors.find(item=>item.role==='primary')?.hex,
    secondary_color:colors.find(item=>item.role==='secondary')?.hex ?? colors.find(item=>item.role==='accent')?.hex,
  }
  const logo=contract.logos.variants.find(item=>item.role==='primary' && !item.restrictions.length)
  if (logo && (logo.assetId || logo.url)) {
    const query=db.from('content_assets').select('id,name,content_hash,governance_revision')
      .eq('property_id',propertyId).eq('approval_status','approved').in('asset_type',['image','gif'])
      .in('rights_status',['owned','licensed','generated']).is('archived_at',null).is('duplicate_of',null)
      .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    const {data}=await (logo.assetId ? query.eq('id',logo.assetId) : query.eq('file_url',logo.url!)).maybeSingle()
    if (data?.content_hash && data.governance_revision) result.logo=data
  }
  return result.primary_color || result.secondary_color || result.logo ? result : null
}
