import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireTeamOrigin, teamBody, teamHeaders } from '@/utils/team/http'
import { InventoryError } from '@/utils/knowledge/inventory'
import { requirePackageOperator } from '@/utils/siteforge/packages/store'
import { PackageError } from '@/utils/siteforge/packages/contracts'
import { clientPreview } from '@/utils/siteforge/packages/delivery'
import { reviews, eligibleReviewers, currentReview } from '@/utils/siteforge/packages/signoff'

const query = z.object({ propertyId: z.guid(), jobId: z.uuid() }).strict()
const command = query.extend({
  requestId: z.uuid(),
  previewId: z.uuid(),
  clientId: z.uuid(),
  destinationId: z.uuid(),
  confirmed: z.literal(true),
})
const reply = (data: unknown, status = 200) => NextResponse.json(data, { headers: teamHeaders, status })
function failure(error: unknown) {
  if (error instanceof PackageError || error instanceof InventoryError)
    return reply({ error: error.message }, error.status)
  if (error instanceof z.ZodError)
    return reply({ error: 'Choose a client, a checked preview and a launch destination.' }, 400)
  return reply(
    { error: 'Unable to confirm this client review. Refresh to check the preview and saved decisions.' },
    503,
  )
}
export async function GET(req: NextRequest) {
  try {
    const { propertyId, jobId } = query.parse(Object.fromEntries(req.nextUrl.searchParams))
    const actor = await requirePackageOperator(propertyId)
    const [clients, review] = await Promise.all([
      eligibleReviewers(propertyId, actor.orgId),
      currentReview(jobId, propertyId),
    ])
    return reply({
      clients,
      review: review && {
        id: review.id,
        clientId: review.client_id,
        previewId: review.preview_id,
        state: review.state,
        destination: review.destination_url,
        destinationId: review.destination_id,
        feedback: review.feedback,
        expiresAt: review.expires_at,
        expired: Date.parse(review.expires_at) <= Date.now(),
        active: clients.some((c) => c.id === review.client_id && c.revision === review.account_revision),
      },
    })
  } catch (error) {
    return failure(error)
  }
}
export async function POST(req: NextRequest) {
  try {
    requireTeamOrigin(req)
    const input = command.parse(await teamBody(req))
    const { propertyId, jobId, previewId, clientId, requestId, destinationId } = input
    const actor = await requirePackageOperator(propertyId)
    const clients = await eligibleReviewers(propertyId, actor.orgId)
    const client = clients.find((c) => c.id === clientId)
    if (!client) throw new PackageError('Select an active client assigned to this community.', 403)
    const previous = await currentReview(jobId, propertyId)
    if (previous?.id === requestId) {
      if (
        previous.client_id !== clientId ||
        previous.preview_id !== previewId ||
        previous.destination_id !== destinationId ||
        previous.issued_by !== actor.id
      )
        throw new PackageError(
          'This review was saved with different details. Refresh before issuing another.',
          409,
        )
      return reply({ id: requestId })
    }
    const preview = await clientPreview(propertyId, previewId, destinationId, true)
    if (preview.orgId !== actor.orgId || preview.jobId !== jobId || !preview.hash)
      throw new PackageError('Review the current website preview first.', 409)
    const result = await reviews()
      .insert({
        id: requestId,
        property_id: propertyId,
        org_id: actor.orgId,
        job_id: jobId,
        preview_id: previewId,
        destination_id: destinationId,
        destination_url: preview.destinationUrl,
        client_id: clientId,
        account_revision: client.revision,
        issued_by: actor.id,
        package_hash: preview.packageHash,
        content_hash: preview.hash,
      })
      .select('id')
      .single()
    if (result.error)
      throw new PackageError(
        'The client, preview or launch destination changed. Refresh before issuing another link.',
        409,
      )
    return reply({ id: result.data.id })
  } catch (error) {
    return failure(error)
  }
}
