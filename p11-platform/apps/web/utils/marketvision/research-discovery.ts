import { officialCommunityPage } from './rental-evidence'
import { publicResearchUrl, type ResearchDocument } from './research-source'
import type { ResearchTarget } from './research-contracts'

function normalized(text:string) {
  return ' '+text.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim()+' '
}

export function researchLocation(address:unknown,formatted?:string|null) {
  const data=address as {street?:unknown;city?:unknown}|null
  const segments=formatted?.split(',').map(s=>s.trim()) || []
  const street=typeof data?.street==='string'?data.street.trim():segments[0]
  const city=typeof data?.city==='string'?data.city.trim():segments[1]
  if(!street || !city || !/^\d+\s+\S+/.test(street) || city.length<2)return undefined
  return {street,city}
}

/** Similar names in other cities must not become a property's evidence. */
export function matchesResearchListing(target:ResearchTarget,url:string,description:string) {
  if(officialCommunityPage(target.website,url) || target.additionalSources.some(s=>s.url===url))return true
  const location=target.location
  if(!location)return false
  const body=normalized(description)
  return [target.name,location.city,location.street].every(part=>body.includes(normalized(part)))
}

/** Search locates pages; snippets are never substituted for captured pricing or review evidence. */
export async function discoverResearchSources(target:ResearchTarget):Promise<Array<{url:string;kind:ResearchDocument['kind']}>>{
  const apiKey=process.env.SERPAPI_API_KEY
  if(!apiKey || target.name==='Your community')return []
  const sources:Array<{url:string;kind:ResearchDocument['kind']}>=[]
  const scoped=target.location?`"${target.name}" "${target.location.city}"`:`"${target.name}"`
  const queries=[`${scoped} floor plans pricing reviews`, `${scoped} "ads library" OR "adstransparency" OR site:gov`]
  for(const q of queries){
    try{
      const endpoint=new URL('https://serpapi.com/search.json');endpoint.search=new URLSearchParams({engine:'google',q,api_key:apiKey,num:'8'}).toString()
      const response=await fetch(endpoint,{signal:AbortSignal.timeout(12000)})
      if(!response.ok)continue
      const data=await response.json() as {organic_results?:Array<{link?:string;title?:string;snippet?:string}>}
      for(const result of data.organic_results || []){
        const url=result.link && publicResearchUrl(result.link)
        if(!url || sources.some(s=>s.url===url))continue
        const host=new URL(url).hostname
        const kind:ResearchDocument['kind']=/ads\/library|adstransparency/i.test(url)?'ads':/\.gov$|\.gov\./i.test(host)?'planning':/yelp|reviews|trustpilot|trustbuilder/i.test(url)?'reviews':officialCommunityPage(target.website,url)?'official':'listing'
        if(kind==='listing' && !matchesResearchListing(target,url,[result.title,result.snippet].join(' ')))continue
        sources.push({url,kind})
      }
    }catch{ /* Missing search coverage is reported in the profile, not replaced with invented sources. */ }
  }
  return sources.slice(0,6)
}
