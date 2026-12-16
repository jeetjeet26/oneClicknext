'use client'

import { faqPairs } from '@/utils/knowledge/presentation'
import type {MaterialDetail} from '@/utils/knowledge/material-contracts'
import { useEffect, useState } from 'react'
import { factSchema, fieldRegistry, type Document } from '@/utils/intelligence/contracts'

type SavedSource={
  material:MaterialDetail
  source:{audience:string;review_status:string;allowed_uses:string[];purposes:string[];review_after:string;expires_at:string|null}
}

// A legacy file path is evidence, never authorization to open a brand book.
// Resolve the destination from the current record, not from untrusted text.
const brandPdf = /(https?:\/\/[^\s/"'<>]+\/storage\/v1\/object\/public\/brand-assets\/[^\s"'<>?#]+?\.pdf\b(?:[?#][^\s"'<>]*)?)/i
function displayedFact(text:string,propertyId:string) {
  return text.split(brandPdf).map((part,index)=>index%2
    ? <a key={index} className="underline" href={'/dashboard/brandforge/'+encodeURIComponent(propertyId)}>Open Brand Book</a>
    : part)
}

function LinkedSource({evidence,propertyId,value,blocked}:{evidence:SavedSource;propertyId:string;value:string;blocked:boolean}){
  const {source,material:{version,material,fileOrigin,webOrigin}}=evidence
  const match=version.content.toLowerCase().indexOf(value.trim().toLowerCase())
  const start=match<0?0:Math.max(0,match-160)
  const excerpt=version.content.slice(start,start+560)
  const base='/dashboard/community?section=knowledge&propertyId='+propertyId
  return <div className="space-y-2 rounded-lg border p-3 text-sm">
    <strong>{version.title}</strong> · {version.created_at.slice(0,10)}
    <p>{match<0?'Source preview · check the wording':'Matching source text'}</p>
    <blockquote className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-l-2 pl-3">{start>0?'…':''}{displayedFact(excerpt,propertyId)}{start+excerpt.length<version.content.length?'…':''}</blockquote>
    <p>{source.audience==='public'?'Public':'Internal'} · {source.allowed_uses.join(', ')} · {source.purposes.join(', ')} · Review by {source.review_after.slice(0,10)}</p>
    <div className="flex flex-wrap gap-3">
      {fileOrigin&&<a className="underline" href={base+'&knowledgeFile='+fileOrigin.fileId+'&knowledgeExtraction='+fileOrigin.extractionId}>{fileOrigin.fileName} · Open extraction</a>}
      {webOrigin&&<a className="underline" href={base+'&knowledgeCapture='+webOrigin.captureId}>Open retained page</a>}
      <a className="underline" href={base+'&reviewMaterial='+material.id+'&reviewVersion='+version.id}>Review this version and permissions</a>
    </div>
    {blocked&&<p className="text-amber-800">This source is inactive, overdue or lacks permission for this use. Review it before approving the fact.</p>}
  </div>
}

export function FactEvidence({record, canApprove, busy, onApprove}:{
  record:Document; canApprove:boolean; busy:boolean; onApprove:()=>void
}) {
  const [confirmed,setConfirmed] = useState(false)
  const parsed=factSchema.safeParse(record.payload)
  const [evidence,setEvidence]=useState<SavedSource|null>(null)
  const [sourceError,setSourceError]=useState('')
  const [inspecting,setInspecting]=useState(canApprove)
  const evidenceId=parsed.data?.sourceEvidenceId, hash=parsed.data?.sourceHash
  const propertyId=record.property_id
  useEffect(()=>{
    if(!evidenceId||!hash||!inspecting)return
    const controller=new AbortController()
    void (async()=>{
      try{
        const params=new URLSearchParams({view:'evidence',propertyId,evidenceId,hash})
        const response=await fetch('/api/community-brain/review?'+params,{cache:'no-store',signal:controller.signal})
        const data=await response.json()
        if(!response.ok||data.material?.version?.content_hash!==hash)throw Error(data.error||'Could not verify this version. Review the source before approval.')
        if(!controller.signal.aborted)setEvidence(data)
      }catch(e){if(!controller.signal.aborted)setSourceError(e instanceof Error?e.message:'Source unavailable.')}
    })()
    return()=>controller.abort()
  },[propertyId,evidenceId,hash,inspecting])
  if (!parsed.success) return <p role="alert">Review the saved value, source and dates before approving this fact.</p>
  const fact=parsed.data
  const questions = fact.field === 'faqs' ? faqPairs(fact.value) : []
  const timestamp=new Date().toISOString()
  const today=timestamp.slice(0,10)
  const source=evidence?.source
  const blocked=!!evidenceId&&(!evidence||!source||source.review_status!=='approved'||
    !source.allowed_uses.includes('fact')||source.review_after<=timestamp||
    !!(source.expires_at&&source.expires_at<=timestamp)||
    evidence.material.material.active_version_id!==evidence.material.version.id||
    (fact.visibility==='public'&&source.audience!=='public'))
  const stale=fact.observedAt>today || (fact.effectiveTo && fact.effectiveTo<today) || fact.reviewAfter<today
  const sensitive=fact.visibility==='public'||fact.effectiveTo!==null||['fees','offers','concessions','events'].includes(fact.field)||fact.origin==='ai_suggested'
  const name=fieldRegistry[fact.field][0]
  return <div className="mt-3 space-y-3">
    {questions.length ? <dl className="space-y-3">
      {questions.map(({question,answer},index)=><div key={index} className="whitespace-pre-wrap break-words">
        <dt className="font-medium">{displayedFact(question,propertyId)}</dt><dd className="mt-1">{displayedFact(answer,propertyId)}</dd>
      </div>)}
    </dl> : <p className="whitespace-pre-wrap break-words text-base">{displayedFact(fact.value,propertyId)}</p>}
    <dl className="grid gap-3 rounded-lg bg-muted p-3 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Source · {fact.origin==='ai_suggested'?'AI suggestion':fact.origin==='client'?'Client':fact.origin==='import'?'Imported':'Team'}</dt>
        <dd className="break-words">{brandPdf.test(fact.sourceUrl)
          ? displayedFact(fact.sourceUrl,propertyId)
          : fact.sourceUrl&&!brandPdf.test(fact.source)
            ? <a href={fact.sourceUrl} className="underline" target="_blank" rel="noopener noreferrer">{fact.source} ↗</a>
            : displayedFact(fact.source,propertyId)} · {fact.observedAt}</dd>
      </div>
      <div><dt className="text-muted-foreground">Audience after approval</dt><dd>{{public:'Public · eligible for website and client view',portal:'Client portal and team',internal:'Internal team only'}[fact.visibility]}</dd></div>
      <div><dt className="text-muted-foreground">Effective dates</dt><dd>{fact.effectiveFrom||'Start unspecified'} – {fact.effectiveTo||'No end date'}</dd></div>
      <div><dt className="text-muted-foreground">Review by</dt><dd>{fact.reviewAfter}</dd></div>
    </dl>
    {evidenceId&&!inspecting&&<button type="button" className="underline" onClick={()=>setInspecting(true)}>Inspect supporting source</button>}
    {sourceError&&<p role="alert">{sourceError} <a className="underline" href={'/dashboard/community?section=knowledge&reviewMaterial=all&propertyId='+propertyId}>Review sources</a></p>}
    {inspecting&&evidenceId&&!sourceError&&!evidence&&<p role="status">Checking the saved source version…</p>}
    {evidence&&<LinkedSource evidence={evidence} propertyId={propertyId} value={fact.value} blocked={blocked}/>}
    {stale&&<p className="text-sm font-medium text-amber-800">Dates need review. Check the observation date, expiry and next review before approval.</p>}
    {canApprove&&!stale&&!blocked&&<div className="flex flex-wrap items-center gap-3">
      {sensitive&&<label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I verified the source, audience and dates for {name}.</label>}
      <button className="console-action console-action-primary" disabled={busy||(sensitive&&!confirmed)} onClick={onApprove}>Approve {name}</button>
    </div>}
  </div>
}

export function FactPicker({field,change,unsaved}:{field:string;change:(field:string)=>void;unsaved:string[]}) {
  const [search,setSearch]=useState('')
  const groups=Array.from(new Set(Object.values(fieldRegistry).map(([,group])=>group)))
  const matches=Object.entries(fieldRegistry).filter(([key,[name,group]])=>key===field||[key,group,name].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  return <div className="space-y-2">
    <label className="block text-sm font-medium">Find a fact type
      <input type="search" className="mt-1 w-full rounded-lg border p-3" placeholder="Try fees, pets or contact" value={search} onChange={e=>setSearch(e.target.value)}/>
    </label>
    <label className="block text-sm font-medium">Community fact
      <select className="mt-1 w-full rounded-lg border bg-white p-3" value={field} onChange={e=>{change(e.target.value);setSearch('')}}>
        {groups.map(group=>{
          const options=matches.filter(([,v])=>v[1]===group)
          return options.length?<optgroup label={group} key={group}>{options.map(([k,[label]])=><option key={k} value={k}>{label}{unsaved.includes(k)?' · unsaved':''}</option>)}</optgroup>:null
        })}
      </select>
    </label>
    {search&&matches.length===1&&<p role="status" className="text-sm">No other matching fields. Try a different search.</p>}
    {unsaved.length>0&&<p className="text-sm">Unsaved edits stay here while you switch fields. Save each draft before leaving.</p>}
  </div>
}
