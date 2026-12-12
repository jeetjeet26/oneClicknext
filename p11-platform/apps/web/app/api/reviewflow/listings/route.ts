import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { isManagerRole, loadProfileRole, requireReviewOperator, reviewError } from '@/utils/reviewflow/access'
import { ReviewStoreError } from '@/utils/reviewflow/analysis-store'
import { communityAddress, listingSearch, lookupListings, parseLookup } from '@/utils/reviewflow/listing-search'

export async function POST(request:NextRequest) {
  try {
    const input = listingSearch.safeParse(await request.json().catch(()=>null))
    if (!input.success) throw new ReviewStoreError('Check the community and listing details.',400)
    const {propertyId,platform,query} = input.data
    const actor=await requireReviewOperator(propertyId)
    if(!isManagerRole(await loadProfileRole(actor))) throw new ReviewStoreError('A manager or admin must confirm review sources.',403)
    if(process.env.OUTBOUND_DELIVERY_PAUSED==='true') throw new ReviewStoreError('External searches are paused. Enter an existing business ID in Advanced.',409)
    const lookup=parseLookup(query,platform)
    if(!lookup) throw new ReviewStoreError('Enter a business name or paste the full public listing URL from Google Maps or Yelp.',400)
    const {data,error}=await createServiceClient().from('properties').select('name,address').eq('id',propertyId).single()
    if(error || !data)throw new ReviewStoreError('Community address unavailable.',409)
    try {
      const results=await lookupListings(platform,lookup.term || data.name,lookup.id,communityAddress(data.address))
      return NextResponse.json({results},{headers:{'Cache-Control':'private, no-store'}})
    } catch {
      throw new ReviewStoreError('Listing lookup unavailable. Check the community address or enter a verified business ID in Advanced.',503)
    }
  } catch(error) {return reviewError(error)}
}
