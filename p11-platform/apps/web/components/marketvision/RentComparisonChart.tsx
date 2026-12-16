'use client'
import {useState} from 'react'
import {useCompetitorProfiles} from '@/utils/marketvision/use-profiles'
import {comparisonRents,type CompetitorProfiles} from '@/utils/marketvision/profiles'
import {RentValue} from './RentValue'

export function RentComparisonChart({propertyId,ourPropertyName='Your community',profiles,onRefresh}:{propertyId:string|undefined;ourPropertyName?:string;ourRent?:number;profiles?:CompetitorProfiles|null;onRefresh?:()=>void}) {
  const [bedrooms,setBedrooms]=useState('all')
  const local=useCompetitorProfiles(profiles?undefined:propertyId)
  const {error,loading}=local
  const data=profiles || local.data
  const refresh=onRefresh || local.refresh
  if(!propertyId)return <p>Select a community to compare rents.</p>
  const rows=data?[{id:'subject',name:data.subject.name||ourPropertyName,
    plans:data.subject.units.map(u=>({bedrooms:u.bedrooms,rentMin:u.rent_min,lastUpdatedAt:u.last_updated_at})),scope:false},
    ...data.competitors.filter(c=>c.isActive).map(c=>({id:c.id,name:c.name,plans:comparisonRents(c),scope:c.scopeNotes.length>0}))]:[]
  const choices=[...new Set(rows.flatMap(c=>c.plans.map(u=>u.bedrooms)))].sort((a,b)=>a-b)
  const selected=choices.map(String).includes(bedrooms)?bedrooms:'all'
  const columns=selected==='all'?choices:[Number(selected)]
  const label=(count:number)=>count===0?'Studio':count+'-bed'
  return <section aria-label="Rent comparison" className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 text-slate-900">
    <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">Monthly starting rents by bedroom</h3><button onClick={refresh} disabled={loading} className="text-sm underline disabled:opacity-50" aria-label="Reload comparison">Refresh</button></div>
    <label className="mt-3 block text-sm">Bedroom filter <select value={selected} onChange={e=>setBedrooms(e.target.value)} className="ml-2 rounded border p-1"><option value="all">All bedroom counts</option>{choices.map(i=><option key={i} value={i}>{label(i)}</option>)}</select></label>
    {loading?<p role="status" className="mt-4">Loading comparison…</p>:error?<p role="alert" className="mt-4 text-red-700">{error}</p>:data&&<>
      {data.warnings.map(w=><p key={w} className="mt-3 text-sm text-amber-800">{w}</p>)}
      {columns.length ? <div className="mt-4 overflow-x-auto"><table className="w-full text-left text-sm">
        <thead><tr><th scope="col" className="p-2">Community</th>{columns.map(b=><th key={b} scope="col" className="min-w-44 p-2">{label(b)}</th>)}</tr></thead>
        <tbody>{rows.map(c=><tr key={c.id} className={'border-t align-top '+(c.id==='subject'?'bg-accent':'')}>
          <th scope="row" className="sticky left-0 min-w-36 bg-inherit p-2 text-left font-medium">{c.name}{c.id==='subject'&&<span className="block text-xs">Your community · approved prices</span>}</th>
          {columns.map(b=><td key={b} className="p-2"><RentValue plans={c.plans} bedrooms={b} scopeNeedsReview={c.scope}/></td>)}
        </tr>)}</tbody>
      </table></div> : <p className="mt-4 text-sm">No plans with a known bedroom count yet.</p>}
      <p className="mt-3 text-xs text-slate-500">Each range compares advertised starting rents. The average counts each priced plan once. A dated website observation fills a missing bedroom group until you save a reviewed rent. The date belongs to the lowest price shown. Fees, lease terms and availability vary.</p>
      <a className="mt-2 inline-block text-sm underline" href={'/dashboard/marketvision?tab=competitors&propertyId='+propertyId}>Review competitor prices and sources</a>
    </>}
  </section>
}
