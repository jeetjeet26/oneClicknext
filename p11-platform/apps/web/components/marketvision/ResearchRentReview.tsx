'use client'
import { useState } from 'react'
import type { CompetitorProfile, CompetitorProfiles } from '@/utils/marketvision/profiles'
import type { CompetitorUnit } from '@/utils/marketvision/records'
import type { ObservedRent } from '@/utils/marketvision/rental-evidence'
import { sendMarketDecision } from '@/utils/marketvision/decision-client'
import { profileDate, money, safeWebsite } from './CompetitorProfileContent'

/** A reviewed observation can create a saved unit, never silently overwrite one.
 * The existing manual pricing decision keeps its actor, source reference and history.
 * It does not impersonate a provider-verified capture in historical reports. */
export function ResearchRentReview({profile, units, onSaved}:{
  profile:CompetitorProfile
  units:CompetitorUnit[]
  onSaved:()=>void
}){
  const [selected,setSelected]=useState<ObservedRent|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const [notice,setNotice]=useState('')
  if(!profile.isActive || !profile.observedRents?.length || profile.scopeNotes.length)return null
  async function save(rent:ObservedRent){
    setBusy(true);setError('');setNotice('')
    try {
      const {propertyId,id:competitorId}=profile
      const response=await fetch('/api/marketvision/profiles?'+new URLSearchParams({propertyId}),{cache:'no-store'})
      if(!response.ok)throw new Error('Could not check the latest prices. Try again.')
      const current:CompetitorProfiles=await response.json()
      const competitor=current.competitors.find(c=>c.id===competitorId && c.propertyId===propertyId && c.isActive)
      if(!competitor || competitor.version!==profile.version ||
        !competitor.observedRents?.some(r=>r.sourceId===rent.sourceId && r.name===rent.name && r.bedrooms===rent.bedrooms && r.rentMin===rent.rentMin))
        throw new Error('The website evidence changed. Refresh the competitor and review the new price.')
      const values={unit_type:rent.name,bedrooms:rent.bedrooms,rent_min:rent.rentMin,rent_max:null,
        bathrooms:null,sqft_min:null,sqft_max:null,available_count:null,deposit:null,move_in_specials:null}
      const reason=('Reviewed monthly rent from '+rent.sourceId+' on '+rent.lastUpdatedAt+' · '+rent.sourceUrl+' · '+rent.quote).slice(0,2000)
      await sendMarketDecision('/api/marketvision/units','POST',{action:'create',propertyId,competitorId,values,reason})
      setSelected(null)
      setNotice('Saved '+rent.name+' as a reviewed entry. The source and observation date are in the decision history.')
      onSaved()
    } catch(e){setError(e instanceof Error?e.message:'Check the saved unit before retrying.')}
    finally{setBusy(false)}
  }
  return <section className="m-4 space-y-2 rounded-xl border p-4 text-sm" aria-label="Website prices">
    <h3 className="font-semibold">Website prices to review</h3>
    <p className="text-slate-600">Confirm the plan, lease terms and monthly rent in US dollars. Saving creates a manual entry for comparisons. Historical reports require a separate verified page capture.</p>
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <ul className="max-h-80 divide-y overflow-y-auto">
      {profile.observedRents.map(r=>{
        const saved=units.some(u=>u.unitType.trim().toLowerCase()===r.name.trim().toLowerCase())
        return <li key={r.sourceId+r.name} className="space-y-2 py-2">
          <div className="flex flex-wrap justify-between gap-2">
            <span>{r.name} · {r.bedrooms===0?'Studio':r.bedrooms+'-bed'} · <strong>{money(r.rentMin)}</strong> · {profileDate(r.lastUpdatedAt)}</span>
            {saved ? <span>Already saved</span> : selected!==r && <button className="underline" disabled={busy} onClick={()=>{setError('');setNotice('');setSelected(r)}}>Review price</button>}
          </div>
          {selected===r && !saved && <>
            <blockquote className="whitespace-pre-line border-l-2 px-3">{r.quote}</blockquote>
            {r.terms && <p>{r.terms}</p>}
            <a className="block underline" href={safeWebsite(r.sourceUrl)} target="_blank" rel="noreferrer">Open source page</a>
            <button className="mr-3 rounded bg-primary px-3 py-2 text-primary-foreground" disabled={busy || r.name.length>100} onClick={()=>void save(r)}>{busy?'Checking price…':'Confirm and save monthly rent'}</button>
            {r.name.length>100 && <p>Enter a shorter plan name using Add unit type.</p>}
            <button disabled={busy} onClick={()=>setSelected(null)}>Cancel</button>
          </>}
        </li>
      })}
    </ul>
  </section>
}
