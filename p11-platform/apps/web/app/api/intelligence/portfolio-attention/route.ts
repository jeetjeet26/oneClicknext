import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { completedPeriod } from '@/utils/analytics/reporting-period'
import { dateRange } from '@/utils/intelligence/contracts'
import { IntelligenceError } from '@/utils/intelligence/store'
import { InventoryError } from '@/utils/knowledge/inventory'
import { BrainError } from '@/utils/community-brain/contracts'
import { readPortfolioAttention } from '@/utils/intelligence/portfolio-attention'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(req: NextRequest) {
  try {
    const params = req.nextUrl.searchParams
    const start = params.get('start'), end = params.get('end')
    const range = start === null && end === null
      ? (({ start, end }) => ({ start, end }))(completedPeriod(30))
      : dateRange.parse({ start, end })
    return NextResponse.json(await readPortfolioAttention(range.start, range.end), { headers })
  } catch (error) {
    if (error instanceof z.ZodError) return NextResponse.json({ error: 'Choose a valid start and end date (up to 366 days).' }, { status: 400, headers })
    if (error instanceof IntelligenceError || error instanceof InventoryError || error instanceof BrainError)
      return NextResponse.json({ error: error.message }, { status: error.status, headers })
    return NextResponse.json({ error: 'The attention queue is temporarily unavailable. Retry in a moment.' }, { status: 503, headers })
  }
}
