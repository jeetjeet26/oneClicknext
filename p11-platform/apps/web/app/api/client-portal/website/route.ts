import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { portalActor } from '@/utils/client-portal/server'
import { InventoryError } from '@/utils/knowledge/inventory'
import { requireTeamOrigin, teamBody, teamHeaders } from '@/utils/team/http'
import { clientCopy, clientImage } from '@/utils/siteforge/packages/client-evidence'
import { clientPreview, clientPackageFiles } from '@/utils/siteforge/packages/delivery'
import { reviews, checkSigner } from '@/utils/siteforge/packages/signoff'
import { PackageError } from '@/utils/siteforge/packages/contracts'

const query = z.object({ id: z.uuid() }).strict()
const command = query
  .extend({
    stage: z.enum(['design_pending', 'design_approved']),
    decision: z.enum(['approve', 'changes']),
    feedback: z.string().trim().max(2000).optional(),
    confirmed: z.literal(true),
  })
  .refine((v) => (v.decision === 'changes' ? !!v.feedback : !v.feedback))
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: teamHeaders })
function failure(error: unknown) {
  if (error instanceof PackageError || error instanceof InventoryError)
    return reply({ error: error.message }, error.status)
  if (error instanceof z.ZodError)
    return reply({ error: 'Check your review link and decision. Describe any requested changes.' }, 400)
  return reply(
    { error: 'We could not verify this review. Refresh or ask your P11 team to recheck staging.' },
    503,
  )
}
async function assigned(id: string, verify: boolean) {
  const actor = await portalActor()
  const result = await reviews()
    .select('*')
    .eq('id', id)
    .eq('client_id', actor.id)
    .is('superseded_at', null)
    .maybeSingle()
  if (result.error) throw new PackageError('Website review unavailable. Refresh the page.')
  const s = result.data
  if (!s || Date.parse(s.expires_at) <= Date.now())
    throw new PackageError(
      'This link is unavailable. Sign in with the invited account or request a new link.',
      404,
    )
  const name = await checkSigner(s)
  const preview = await clientPreview(s.property_id, s.preview_id, s.destination_id, verify)
  if (
    preview.orgId !== s.org_id ||
    preview.jobId !== s.job_id ||
    preview.packageHash !== s.package_hash ||
    preview.destinationUrl !== s.destination_url ||
    preview.hash !== s.content_hash
  ) {
    throw new PackageError('The website has changed. Ask your P11 team for a new review.', 409)
  }
  return { s, name, preview }
}
export async function GET(req: NextRequest) {
  try {
    const { id, viewport } = query
      .extend({ viewport: z.enum(['desktop', 'mobile']).optional() })
      .parse(Object.fromEntries(req.nextUrl.searchParams))
    const { s, name, preview } = await assigned(id, false)
    const files = await clientPackageFiles(s.property_id, s.job_id, s.package_hash)
    if (viewport) {
      const image = clientImage(files, viewport)
      return new NextResponse(new Uint8Array(image), {
        headers: {
          ...teamHeaders,
          'Content-Type': 'image/png',
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      })
    }
    return reply({
      name,
      pages: clientCopy(files),
      destination: preview.destinationUrl,
      version: s.job_id.slice(0, 8),
      state: s.state,
      feedback: s.feedback,
      expiresAt: s.expires_at,
    })
  } catch (error) {
    return failure(error)
  }
}
export async function POST(req: NextRequest) {
  try {
    requireTeamOrigin(req)
    const input = command.parse(await teamBody(req))
    const { s } = await assigned(input.id, true)
    if (s.state !== input.stage)
      throw new PackageError('This decision has already changed. Refresh to review it.', 409)
    const state =
      input.decision === 'changes'
        ? 'changes_requested'
        : s.state === 'design_pending'
          ? 'design_approved'
          : 'launch_approved'
    const saved = await reviews()
      .update({ state, feedback: input.feedback || null })
      .eq('id', s.id)
      .eq('client_id', s.client_id)
      .eq('state', s.state)
      .is('superseded_at', null)
      .select('state')
      .single()
    if (saved.error)
      throw new PackageError(
        'This decision could not be confirmed. Refresh to check the current version.',
        409,
      )
    return reply({ state: saved.data.state })
  } catch (error) {
    return failure(error)
  }
}
