import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireTeamOrigin, teamBody } from '@/utils/team/http'
import { InventoryError } from '@/utils/knowledge/inventory'
import { IntelligenceError } from '@/utils/intelligence/store'
import { decisionValidationMessage, recordDecisionInputSchema } from '@/utils/intelligence/recommendation-decisions-shared'
import { recordRecommendationDecision } from '@/utils/intelligence/recommendation-decisions'

export async function POST(req: NextRequest) {
  try {
    requireTeamOrigin(req)
    const parsed = recordDecisionInputSchema.parse(await teamBody(req, 200000))
    return NextResponse.json(await recordRecommendationDecision(parsed), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    const known = error instanceof IntelligenceError || error instanceof InventoryError
    return NextResponse.json({ error: error instanceof z.ZodError ? decisionValidationMessage(error) : known ? error.message : 'The decision could not be recorded. Retry to confirm its result.' }, {
      status: known ? error.status : error instanceof z.ZodError ? 400 : 503,
      headers: { 'Cache-Control': 'private, no-store' },
    })
  }
}
