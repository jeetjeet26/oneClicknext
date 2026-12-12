import { z } from 'zod'
import { responseIdSchema } from './response-contracts'
import { reviewSourceUrl } from './connection-contracts'

export const listingSearch = z.object({
  propertyId: responseIdSchema,
  platform: z.enum(['google', 'yelp']),
  query: z.string().trim().max(500),
}).strict()

export type Listing = {providerId:string; title:string; address:string; sourceUrl:string}
const valid = /^[a-zA-Z0-9_-]{1,300}$/

export function parseLookup(input: string, platform: 'google'|'yelp') {
  if (!/^https?:/i.test(input)) return {term: input, id: ''}
  if (!reviewSourceUrl(platform, input)) return null
  const url = new URL(input)
  if (platform === 'yelp') return {term:'', id:url.pathname.split('/')[2]}
  const q = url.searchParams.get('query') || url.searchParams.get('q') || ''
  const id = url.searchParams.get('query_place_id') || (q.startsWith('place_id:') ? q.slice(9) : '')
  if (id && valid.test(id)) return {term:'', id}
  try {
    const term = decodeURIComponent(url.pathname.match(/\/maps\/place\/([^/]+)/)?.[1]?.replaceAll('+',' ') || q)
    return term ? {term, id:''} : null
  } catch { return null }
}

export function communityAddress(address: unknown) {
  if(typeof address === 'string') return address
  if(!address || typeof address !== 'object') return ''
  const a = address as Record<string,unknown>
  return [a.street || a.line1,a.city,a.state,a.zip].filter(v => typeof v === 'string' && v.trim()).join(', ')
}

export async function lookupListings(platform: 'google'|'yelp', term: string, id: string, address: string):Promise<Listing[]> {
  if(!id && process.env.SERPAPI_API_KEY && (platform==='google' ? !(process.env.GOOGLE_PLACES_API_KEY||process.env.GOOGLE_MAPS_API_KEY):!process.env.YELP_API_KEY)){
    const url=new URL('https://serpapi.com/search.json')
    const query=[term,address].filter(Boolean).join(', ')
    url.search=new URLSearchParams({
      api_key:process.env.SERPAPI_API_KEY,
      engine:platform==='google'?'google_maps':'google',
      q:platform==='google'?query:'site:yelp.com/biz/ '+query,
    }).toString()
    const response=await fetch(url,{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)})
    if(!response.ok)throw new Error('lookup')
    const body=await response.json()
    if(body.error)throw new Error('lookup')
    const results:Listing[]=[]
    if(platform==='google'){
      for(const item of body.local_results || (body.place_results?[body.place_results]:[])){
        if(!item.title || typeof item.title!=='string' || typeof item.place_id!=='string' || !valid.test(item.place_id))continue
        results.push({providerId:item.place_id,title:item.title,address:typeof item.address==='string'?item.address:'Check address on Google Maps',sourceUrl:'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(item.title)+'&query_place_id='+item.place_id})
      }
    }else{
      for(const item of body.organic_results || []){
        if(typeof item.link!=='string' || typeof item.title!=='string' || !reviewSourceUrl('yelp',item.link))continue
        const parsed=parseLookup(item.link,'yelp')
        if(parsed?.id)results.push({providerId:parsed.id,title:item.title,address:'Open the Yelp listing to verify the address.',sourceUrl:'https://www.yelp.com/biz/'+parsed.id})
      }
    }
    return Array.from(new Map(results.map(item=>[item.providerId,item])).values()).slice(0,5)
  }
  const request = {cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)} as const
  if (platform === 'google') {
    const key = process.env.GOOGLE_PLACES_API_KEY || process.env.GOOGLE_MAPS_API_KEY
    if (!key) {
      if (id) return [{providerId:id, title:'Google Maps listing from your link', address:'Open the listing to verify its address.', sourceUrl:'https://www.google.com/maps/search/?api=1&query=place&query_place_id='+encodeURIComponent(id)}]
      throw new Error('lookup')
    }
    const mask = ['id','displayName','formattedAddress','googleMapsUri'].map(field=>id?field:'places.'+field).join(',')
    const headers = {'X-Goog-Api-Key':key,'X-Goog-FieldMask':mask,'Content-Type':'application/json'}
    const response = await fetch('https://places.googleapis.com/v1/places'+(id?'/'+encodeURIComponent(id):':searchText'), {
      ...request,headers,...(id?{}:{method:'POST',body:JSON.stringify({textQuery:[term,address].filter(Boolean).join(', '),pageSize:5})})
    })
    if(!response.ok) throw new Error('lookup')
    const body=await response.json()
    const places=z.array(z.object({id:z.string().regex(valid),displayName:z.object({text:z.string()}),formattedAddress:z.string().optional(),googleMapsUri:z.string().optional()})).parse(id?[body]:body.places || [])
    return places.map(p=>({providerId:p.id,title:p.displayName.text,address:p.formattedAddress || 'Check the address on Google Maps',
      sourceUrl:p.googleMapsUri && reviewSourceUrl('google',p.googleMapsUri)?p.googleMapsUri:'https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(p.displayName.text)+'&query_place_id='+p.id}))
  }
  const key=process.env.YELP_API_KEY
  if(!key && id) return [{providerId:id,title:id.replaceAll('-',' '),address:'Open the listing to verify its address.',sourceUrl:'https://www.yelp.com/biz/'+id}]
  if (!key || (!id && !address)) throw new Error('lookup')
  const endpoint = 'https://api.yelp.com/v3/businesses/'+(id?encodeURIComponent(id):'search?'+new URLSearchParams({term,location:address,limit:'5'}))
  const response=await fetch(endpoint,{...request,headers:{Authorization:'Bearer '+key}})
  if(!response.ok)throw new Error('lookup')
  const body=await response.json()
  return z.array(z.object({id:z.string().regex(valid),alias:z.string().regex(valid),name:z.string(),location:z.object({display_address:z.array(z.string())})})).parse(id?[body]:body.businesses || [])
    .map(b=>({providerId:b.id,title:b.name,address:b.location.display_address.join(', '),sourceUrl:'https://www.yelp.com/biz/'+b.alias}))
}
