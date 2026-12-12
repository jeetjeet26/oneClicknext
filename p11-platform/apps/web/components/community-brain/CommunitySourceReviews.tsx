'use client'
import {useEffect,useState,type FormEvent} from 'react'
import Link from 'next/link'
import {mayLeaveEditor,useUnsavedChanges} from '@/utils/use-unsaved-changes'
type Material={latest?:{title:string};updated_at?:string;id:string;latest_version_id:string;active_version_id:string|null}
type Detail={material:Material;version:{id:string;title:string;content:string};webOrigin?:{url:string}|null;fileOrigin?:{fileName:string}|null}
const input='w-full rounded-lg border bg-background p-2 text-sm'
export function CommunitySourceReviews({propertyId,initialMaterial,initialVersion}:{propertyId:string;initialMaterial?:string|null;initialVersion?:string|null}){
 const [dirty,setDirty]=useState(false)
 useUnsavedChanges(dirty)
 const [q,setQ]=useState(''),[offset,setOffset]=useState(0),[total,setTotal]=useState(0),[loading,setLoading]=useState(false)
 const [nextReviewMinimum]=useState(()=>new Date(Date.now()+86400000).toISOString().slice(0,10))
 const [materials,setMaterials]=useState<Material[]>([]),[detail,setDetail]=useState<Detail|null>(null),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[origin,setOrigin]=useState('original'),[use,setUse]=useState('research')
 useEffect(()=>{
   const controller=new AbortController()
   const timer=setTimeout(async()=>{
     setLoading(true)
     try{
       const response=await fetch('/api/community-brain/review?'+new URLSearchParams({propertyId,view:'sources',q,offset:String(offset)}),{signal:controller.signal,cache:'no-store'})
       const v=await response.json()
       if(!response.ok)throw Error(v.error)
       if(!controller.signal.aborted){setMaterials(v.materials);setTotal(v.total)}
     }catch{if(!controller.signal.aborted)setMessage('Text sources could not be loaded.')}
     finally{if(!controller.signal.aborted)setLoading(false)}
   },q?220:0)
   return()=>{clearTimeout(timer);controller.abort()}
 },[propertyId,q,offset])
 const [selected,setSelected]=useState(()=>initialMaterial&&initialVersion?{id:initialMaterial,version:initialVersion}:null)
 useEffect(()=>{
   if(!selected)return
   const c=new AbortController()
   void (async()=>{
     setDetail(null);setBusy(true);setMessage('');setOrigin('original');setUse('research')
     try{
       const r=await fetch('/api/community-brain/review?'+new URLSearchParams({propertyId,materialId:selected.id,versionId:selected.version}),{signal:c.signal,cache:'no-store'})
       const v=await r.json()
       if(!r.ok||v.version?.id!==selected.version||v.material?.id!==selected.id)throw Error(v.error||'This version could not be verified.')
       if(!c.signal.aborted)setDetail(v)
     }catch(e){if(!c.signal.aborted)setMessage(e instanceof Error?e.message:'Source unavailable.')}
     finally{if(!c.signal.aborted)setBusy(false)}
   })()
   return()=>c.abort()
 },[propertyId,selected])
 async function save(event:FormEvent<HTMLFormElement>){event.preventDefault();if(!detail)return;const fields=new FormData(event.currentTarget);setBusy(true);setMessage('');try{
 const audience=String(fields.get('audience')),purposes=audience==='public'?['chat','site','social','brand','research','portfolio']:['research','portfolio']
 const review={audience,origin,allowedUses:[use],purposes,reviewAfter:new Date(`${fields.get('reviewAfter')}T00:00:00Z`).toISOString(),expiresAt:fields.get('expiresAt')?new Date(`${fields.get('expiresAt')}T00:00:00Z`).toISOString():null,reason:String(fields.get('reason'))}
 const r=await fetch('/api/community-brain/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'source',propertyId,versionId:detail.version.id,review})}),v=await r.json();if(!r.ok)throw Error(v.error)
 setDirty(false)
 setMessage(detail.material.active_version_id===detail.version.id?'Review saved. This approved version is queued for the community search index.':'Review saved for this exact version. Publish its reviewed text in community knowledge to activate it.')
 }catch(e){setMessage(e instanceof Error?e.message:'Review could not be saved.')}finally{setBusy(false)}}
 return <section className="space-y-3 rounded-xl border p-5"><h2 className="font-medium">Source use and factual authority</h2><p className="text-sm text-muted-foreground">Review this version of the text and decide how it may be used. Published text needs this review before it can be used in generated content. Competitor notes and generated creative can never be used as facts about this community.</p>
 {message&&<p role="status" className="text-sm">{message}</p>}
 <label className="block text-sm">Find a source by title<input className={input} type="search" maxLength={140} value={q} onChange={e=>{setQ(e.target.value);setOffset(0)}}/></label>
 <label className="block text-sm">Saved source<select className={input} disabled={busy||loading} value={selected?.id??''} onChange={async e=>{const m=materials.find(v=>v.id===e.target.value);if(m&&await mayLeaveEditor('review a different source')){setDirty(false);setSelected({id:m.id,version:m.latest_version_id})}}}>
   <option value="">Choose a source</option>
   {materials.map(m=><option key={m.id} value={m.id}>{m.latest?.title||'Untitled source'} · {m.updated_at?.slice(0,10)} · {m.active_version_id===m.latest_version_id?'published':'draft or replaced'}</option>)}
 </select></label>
 <div className="flex flex-wrap items-center gap-3 text-sm"><p role="status">{loading?'Loading sources…':total?`Showing ${offset+1}–${offset+materials.length} of ${total} sources`:'No matching sources'}</p>
 {offset>0&&<button className="console-action" onClick={()=>setOffset(n=>Math.max(0,n-25))}>Previous</button>}
 {offset+materials.length<total&&<button className="console-action" onClick={()=>setOffset(n=>n+25)}>Next</button>}</div>
 {detail&&<form key={detail.version.id} className="space-y-3" onChange={()=>setDirty(true)} onSubmit={save}><h3 className="font-medium">{detail.version.title}</h3><p className="text-xs text-muted-foreground">{detail.webOrigin?'Retained website capture':detail.fileOrigin?`Original: ${detail.fileOrigin.fileName}`:'Reviewed text entry'} · version {detail.version.id.slice(0,8)}</p><pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">{detail.version.content}</pre>
 <label className="block text-sm">Source history<select className={input} value={origin} onChange={e=>{setOrigin(e.target.value);if(e.target.value!=='original'&&use==='fact')setUse('research')}}><option value="original">Independent original evidence</option><option value="generated">Generated creative</option><option value="derived">Derived summary or recrawled creative</option></select></label>
 <label className="block text-sm">Permitted use<select className={input} value={use} onChange={e=>setUse(e.target.value)}><option value="research">Research only</option><option value="style">Creative style only</option>{origin==='original'&&<option value="fact">Reviewed community facts</option>}</select></label>
 <label className="block text-sm">Audience<select className={input} name="audience"><option value="internal">Internal research and portfolio</option><option value="public">May inform public-facing generation</option></select></label><div className="grid gap-3 sm:grid-cols-2"><label className="text-sm">Review again by<input className={input} name="reviewAfter" type="date" min={nextReviewMinimum} required/></label><label className="text-sm">Expires on, if applicable<input className={input} name="expiresAt" type="date"/></label></div><label className="block text-sm">Review reason<textarea className={input} name="reason" minLength={3} maxLength={2000} required/></label><label className="flex items-start gap-2 text-sm"><input type="checkbox" required/>I’ve checked this text, where it came from, its community and how it may be used.</label><button className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground disabled:opacity-50" disabled={busy}>Save source review</button></form>}
 {detail&&<Link className="console-action" href={`/dashboard/community?section=knowledge&propertyId=${propertyId}&knowledgeSource=${detail.material.id}&knowledgeVersion=${detail.version.id}`}>Review search and publication for {detail.version.title}</Link>}</section>
}
