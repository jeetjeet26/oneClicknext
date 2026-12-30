import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireTeamOrigin, teamBody } from '@/utils/team/http'
import { InventoryError } from '@/utils/knowledge/inventory'
import { IntelligenceError } from '@/utils/intelligence/store'
import { PortalError } from '@/utils/client-portal/server'
import { draftDeliveryReportNarrative, narrativeInputSchema } from '@/utils/delivery/narrative'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store' }

export async function POST(req: NextRequest) {
  try {
    requireTeamOrigin(req)
    const parsed = narrativeInputSchema.parse(await teamBody(req, 20000))
    return NextResponse.json(await draftDeliveryReportNarrative(parsed), { headers })
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: 'Refresh the report and retry the draft.' }, { status: 400, headers })
    if (error instanceof PortalError || error instanceof IntelligenceError || error instanceof InventoryError)
      return NextResponse.json({ error: error.message }, { status: error.status, headers })
    return NextResponse.json({ error: 'The draft could not be prepared. Retry in a moment.' }, { status: 503, headers })
  }
}
