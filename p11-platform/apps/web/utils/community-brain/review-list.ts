import {z} from 'zod'
import {createServiceClient} from '@/utils/supabase/admin'
import {BrainError} from './contracts'

const extensions = {
  image: ['jpg','jpeg','png','webp','gif','svg','heic','avif','tif','tiff'],
  document:['pdf','doc','docx','ppt','pptx','md','txt'],
  spreadsheet:['csv','xlsx','xls'],
  video:['mp4','mov','webm'],
  font:['woff','woff2','ttf','otf'],
}
const schema=z.object({
  view:z.enum(['files','sources']), offset:z.coerce.number().int().min(0).max(10000000).default(0),
  q:z.string().trim().max(140).default(''), folder:z.guid().optional(),
  kind:z.enum(['image','document','spreadsheet','video','font']).optional(),
  status:z.enum(['accepted','unreviewed','asset']).optional(), since:z.iso.date().optional(),
})
// Only allow words in PostgREST expressions, never raw operators from search input.
export function reviewWords(q:string) {
  return q.match(/[\p{L}\p{N}]+/gu)?.slice(0,12) ?? []
}

export async function readReviewList(propertyId:string, params: URLSearchParams) {
  const parsed=schema.safeParse(Object.fromEntries(params))
  if(!parsed.success) throw new BrainError('Review the file filters and try again.',400)
  const {view,offset,q,folder,kind,status,since}=parsed.data
  const words=reviewWords(q), limit=25
  const db=createServiceClient()
  if(view==='sources') {
    let query=db.from('knowledge_materials')
      .select('id,latest_version_id,active_version_id,updated_at,latest:knowledge_material_versions!knowledge_latest_version!inner(title,property_id)',{count:'exact'})
      .eq('property_id',propertyId).eq('latest.property_id',propertyId)
    for(const word of words)query=query.ilike('latest.title','%'+word+'%')
    const result=await query.order('updated_at',{ascending:false}).order('id').range(offset,offset+limit-1)
    if(result.error)throw new BrainError('Text sources could not be loaded.')
    return {materials:result.data,offset,limit,total:result.count}
  }
  let query=db.from('knowledge_files')
    .select('id,input,state,latest_extraction_id,accepted_version_id,created_at,folder:community_connected_files(source_id),assets:community_asset_bindings(id)',{count:'exact'})
    .eq('property_id',propertyId)
  for(const word of words)query=query.or(`input->>title.ilike.*${word}*,input->>fileName.ilike.*${word}*`)
  if(folder)query=query.eq('folder.source_id',folder).not('folder','is',null)
  if(kind)query=query.or(extensions[kind].map(ext=>'input->>fileName.ilike.*.'+ext).join(','))
  if(status==='accepted')query=query.not('accepted_version_id','is',null)
  if(status==='unreviewed')query=query.is('accepted_version_id',null).is('assets',null)
  if(status==='asset')query=query.not('assets','is',null)
  if(since)query=query.gte('created_at',since+'T00:00:00.000Z')
  const result=await query.order('file_sequence',{ascending:false}).range(offset,offset+limit-1)
  if(result.error)throw new BrainError('Community files could not be loaded. Try refreshing the list.')
  return {files:result.data,offset,limit,total:result.count}
}

/** A saved fact may refer to an older reviewed source. Never substitute the newest version. */
export async function factSourceVersion(propertyId:string, params:URLSearchParams) {
  const query=z.object({evidenceId:z.guid(),hash:z.string().regex(/^[a-f0-9]{64}$/)}).safeParse(Object.fromEntries(params))
  if(!query.success)throw new BrainError('Select a saved fact with its source version.',400)
  const db=createServiceClient()
  const {data:source,error}=await db.from('community_evidence')
    .select('material_version_id,audience,review_status,allowed_uses,purposes,review_after,expires_at')
    .eq('property_id',propertyId).eq('id',query.data.evidenceId).eq('content_hash',query.data.hash).maybeSingle()
  if(error||!source?.material_version_id)throw new BrainError('This fact has no matching text source. Review the original source before approval.',404)
  const version=await db.from('knowledge_material_versions').select('material_id')
    .eq('property_id',propertyId).eq('id',source.material_version_id).eq('content_hash',query.data.hash).maybeSingle()
  if(version.error||!version.data)throw new BrainError('This exact version could not be verified.',404)
  return {source,versionId:source.material_version_id,materialId:version.data.material_id}
}
