import {startingRent,type RentPlan} from '@/utils/marketvision/profiles'
import {money,profileDate,safeWebsite} from './CompetitorProfileContent'

export function RentValue({plans,bedrooms,scopeNeedsReview}:{plans:RentPlan[];bedrooms?:number;scopeNeedsReview?:boolean}){
  if(scopeNeedsReview)return <span className="text-slate-500">Withheld pending scope review</span>
  const {first,high,total,priced,mean,observed}=startingRent(plans,bedrooms)
  if(!total)return <span className="text-slate-500">No saved plans</span>
  if(!first)return <span className="text-slate-500">No published rent</span>
  return <>
    <strong className="tabular-nums">From {money(first.rentMin)}</strong>
    {high!==first.rentMin && <span className="block text-xs">Up to {money(high)} · Average {money(mean)}</span>}
    <span className="block text-xs text-slate-500">{priced} of {total} plans priced{observed>0?' · '+observed+' from research':''}</span>
    {first.lastUpdatedAt && <span className="block text-xs text-slate-500">
      {first.sourceUrl && safeWebsite(first.sourceUrl)
        ? <a className="underline" href={first.sourceUrl} target="_blank" rel="noreferrer">Observed {profileDate(first.lastUpdatedAt)}</a>
        : 'Saved '+profileDate(first.lastUpdatedAt)}
      {first.terms && ' · '+first.terms}
    </span>}
  </>
}
