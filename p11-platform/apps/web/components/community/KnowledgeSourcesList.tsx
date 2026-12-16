'use client'

import {mayLeaveEditor} from '@/utils/use-unsaved-changes'
import {useSearchParams} from 'next/navigation'
import {WorkspaceDisclosure} from '@/components/ui/WorkspaceSection'
import {CommunitySourceReviews} from '@/components/community-brain/CommunitySourceReviews'
import {KnowledgeInventory} from './KnowledgeInventory'
import {KnowledgeWebsitesWorkbench} from './KnowledgeWebsitesWorkbench'
import {KnowledgeFilesWorkbench} from './KnowledgeFilesWorkbench'
import {KnowledgeWorkbench} from './KnowledgeWorkbench'
import type {KnowledgeSourceRecord} from './knowledge-presentation'

type Props = {
  sources: KnowledgeSourceRecord[]
  hasWebsiteSources?: boolean
  documentsCount: number
  uniqueDocuments: number
  categories: Record<string, number>
  insights: string[]
  propertyId: string
  onRefresh?: () => void
}


export function KnowledgeSourcesList({ propertyId, onRefresh }: Props) {
  const params = useSearchParams()
  async function switchSection(id:string) {
    if(id===section||!await mayLeaveEditor('switch source types'))return
    const url=new URL(location.href)
    url.search=new URLSearchParams({section:'knowledge',propertyId,sourceView:id}).toString()
    url.hash=''
    window.history.pushState(null,'',url)
  }
  const requested=params.get('sourceView')
  const chosen=requested&&['text','websites','files','uses'].includes(requested)?requested:null
  const section = chosen ?? (params.has('reviewMaterial') ? 'uses' : params.has('knowledgeFile') ? 'files' : params.has('knowledgeSource') || params.has('knowledgeVersion') || params.has('assistantFactVersion') ? 'text' : 'websites')
  return <section className="console-panel p-4 sm:p-6 space-y-5">
    <header><h2 className="text-xl font-semibold">Review community sources</h2><p className="mt-2 text-sm text-slate-600">Choose a source, review its content, then publish the information you want the community to use. Approving a source does not approve every community fact.</p></header>
    <nav aria-label="Knowledge source types" className="workspace-tabs">
      {[['websites', 'Websites'], ['files', 'Documents'], ['text', 'Written knowledge'], ['uses','Source permissions']].map(([id, label]) => <button key={id} type="button" aria-pressed={section === id} onClick={() => void switchSection(id)}>{label}</button>)}
    </nav>
    {section==='websites'&&<KnowledgeWebsitesWorkbench key={propertyId} propertyId={propertyId}/>}
    {section==='files'&&<>
      <p className="text-sm">Review extracted text here. To manage the same originals, approve images or connect a folder, open <a className="underline" href={`/dashboard/community?section=files&propertyId=${propertyId}`}>Files &amp; assets</a>.</p>
      <KnowledgeFilesWorkbench key={propertyId} propertyId={propertyId}/>
    </>}
    {section==='text'&&<KnowledgeWorkbench key={propertyId} propertyId={propertyId} onChange={onRefresh}/>}
    {section==='uses'&&<CommunitySourceReviews key={params.get('reviewMaterial')||propertyId} propertyId={propertyId} initialMaterial={params.get('reviewMaterial')} initialVersion={params.get('reviewVersion')}/>}
    <WorkspaceDisclosure open={params.has('knowledgeGroup')} title="Source inventory and history" description="Saved versions and search preparation details"><KnowledgeInventory key={propertyId} propertyId={propertyId}/></WorkspaceDisclosure>
    <div className="flex flex-wrap gap-2">
      <a className="console-action" href={`/dashboard/community?propertyId=${propertyId}&section=files&setupPanel=folders#connected-folders`}>Review connected folders</a>
      <a className="console-action" href={`/dashboard/community?propertyId=${propertyId}&section=floorplans`}>Manage floor plans and availability</a>
    </div>
  </section>
}
