import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireTeamOrigin, teamBody } from '@/utils/team/http'
import { InventoryError } from '@/utils/knowledge/inventory'
import { IntelligenceError } from '@/utils/intelligence/store'
import { ContentStoreError } from '@/utils/forgestudio/content-store'
import { createRecommendationContentBrief, handoffInputSchema } from '@/utils/intelligence/recommendation-handoff'

const headers = { 'Cache-Control': 'private, no-store' }
const labels: Record<string, string> = { requestId: 'Request', propertyId: 'Community', decisionKey: 'Decision', expectedRevision: 'Decision revision', channels: 'Channels' }
function validationMessage(error: z.ZodError) {
  const messages = error.issues.slice(0, 3).map(issue => {
    if (issue.code === 'unrecognized_keys') return 'Remove unsupported handoff fields.'
    const field = String(issue.path[0] ?? '')
    return field === 'channels' ? 'Channels: Choose one to five supported social channels.'
      : labels[field] ? `${labels[field]}: Refresh the page and retry.` : 'Refresh the page and retry.'
  })
  return [...new Set(messages)].join(' ')
}

export async function POST(req: NextRequest) {
  try {
    requireTeamOrigin(req)
    const parsed = handoffInputSchema.parse(await teamBody(req, 50000))
    return NextResponse.json(await createRecommendationContentBrief(parsed), { headers })
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: validationMessage(error) }, { status: 400, headers })
    if (error instanceof IntelligenceError || error instanceof InventoryError)
      return NextResponse.json({ error: error.message }, { status: error.status, headers })
    if (error instanceof ContentStoreError)
      return NextResponse.json({ error: error.message }, { status: error.statusCode, headers })
    return NextResponse.json({ error: 'The draft brief could not be created. Retry to confirm its result.' }, { status: 503, headers })
  }
}
