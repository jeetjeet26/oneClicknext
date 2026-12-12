import {Suspense} from 'react'
import {AgencyPlans} from '@/components/agency/AgencyPlans'
export default function AgencyPlansPage(){return <Suspense fallback={<p role="status">Loading plan…</p>}><AgencyPlans/></Suspense>}
