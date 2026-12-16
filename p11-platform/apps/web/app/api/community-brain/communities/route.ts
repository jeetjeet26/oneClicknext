import {brainActor,brainRpc} from '@/utils/community-brain/server'
import {brainFailure,privateHeaders} from '@/utils/community-brain/http'
import {createServiceClient} from '@/utils/supabase/admin'
import type {CommunityOption} from '@/utils/community-brain/portfolio'

export const dynamic='force-dynamic'
export async function GET(request:Request){
  try {
    const actor=await brainActor()
    const capability=new URL(request.url).searchParams.get('portfolio')==='true'?'portfolio':'read'
    const load=()=>brainRpc<CommunityOption[]>('brain_list_communities',{p_actor_id:actor,p_capability:capability})
    const available=await load()
    if(capability!=='portfolio'||!available.length)
      return Response.json({communities:available},{headers:privateHeaders})

    // Enrich only granted records. No settings object, billing or contact data
    // should be sent to the selector. Grouping never confers access.
    const db=createServiceClient()
    const labels=new Map<string,string>()
    for(let start=0;start<available.length;start+=100){
      const ids=available.slice(start,start+100).map(c=>c.id)
      const {data}=await db.from('properties')
        .select('id,owner:settings->onboarding->>ownershipEntity,manager:settings->onboarding->>managementCompany')
        .in('id',ids)
      for(const row of data??[]){
        const owner=typeof row.owner==='string'?row.owner.trim():''
        const manager=typeof row.manager==='string'?row.manager.trim():''
        if(owner||manager) labels.set(row.id,owner?'Owner · '+owner:'Manager · '+manager)
      }
    }
    const communities=(await load()).map(c=>({...c,group:labels.get(c.id)??null}))
    return Response.json({communities},{headers:privateHeaders})
  } catch(error) {
    return brainFailure(error)
  }
}
