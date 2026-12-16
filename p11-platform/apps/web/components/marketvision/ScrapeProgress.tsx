'use client'
import {useEffect, useState} from 'react'
import {sourceStatus,type ScrapeStatus} from '@/utils/marketvision/scrape-status'
import {profileDate} from './CompetitorProfileContent'

export function ScrapeProgress({initial,propertyId,competitorId,open}:{initial:ScrapeStatus;propertyId:string;competitorId:string;open:()=>void}){
  const [row,setRow]=useState(initial)
  const [notice,setNotice]=useState('')
  const [retry,setRetry]=useState(0)
  const active=row.state==='queued'||row.state==='running'
  useEffect(()=>{
    if(!active)return
    const abort=new AbortController()
    let attempts=0, timer:ReturnType<typeof setTimeout>
    async function check(){
      try{
        // Poll the saved request only. Never repeat the external page request.
        const response=await fetch('/api/marketvision/sources?'+new URLSearchParams({propertyId,competitorId,requestId:initial.id}),
          {cache:'no-store',signal:AbortSignal.any([abort.signal,AbortSignal.timeout(12000)])})
        const data=await response.json()
        if(abort.signal.aborted)return
        if(!response.ok || data.request?.id!==initial.id)throw new Error()
        setRow(data.request)
        if(!['queued','running'].includes(data.request.state))return
        if(++attempts>=12){setNotice('Still waiting for a result.');return}
        timer=setTimeout(check,4000)
      }catch{if(!abort.signal.aborted)setNotice('Could not refresh this request.')}
    }
    timer=setTimeout(check,1500)
    return ()=>{abort.abort();clearTimeout(timer)}
  },[active,propertyId,competitorId,initial.id,retry])
  return <div role="status" className={'border-t px-4 py-3 text-sm '+(row.state==='held'?'bg-amber-50 text-amber-950':'bg-slate-50')}>
    <p><span className="text-xs">{profileDate(row.created_at)} · </span>{sourceStatus(row)}</p>
    {notice && <p>{notice} <button onClick={()=>{setNotice('');setRetry(r=>r+1)}} className="underline">Check status</button></p>}
    {!active && <button className="mt-1 underline" onClick={open}>Review source and pricing</button>}
  </div>
}
