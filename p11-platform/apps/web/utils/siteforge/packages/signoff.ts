import 'server-only'
import type { Tables } from '@/types/supabase'
import { createServiceClient } from '@/utils/supabase/admin'
import { clientScope } from '@/utils/client-portal/server'
import { sitePublicName, unnamedCommunity } from './public-identity'
import { PackageError } from './contracts'

export type SignoffState = 'design_pending' | 'design_approved' | 'launch_approved' | 'changes_requested'
type Signer = Pick<Tables<'siteforge_client_signoffs'>, 'client_id' | 'org_id' | 'property_id' | 'account_revision'>
export function reviews() {
  return createServiceClient().from('siteforge_client_signoffs')
}
export async function currentReview(jobId: string, propertyId: string) {
  const result = await reviews()
    .select('*')
    .eq('property_id', propertyId)
    .eq('job_id', jobId)
    .is('superseded_at', null)
    .maybeSingle()
  if (result.error) throw new PackageError('Client review status is unavailable. Refresh before continuing.')
  return result.data
}
export async function checkSigner(s: Signer) {
  const scope = await clientScope(s.client_id)
  const property = scope.properties.find((p) => p.id === s.property_id)
  if (!property || scope.orgId !== s.org_id || scope.revision !== s.account_revision) {
    throw new PackageError('This review is no longer assigned to your account.', 403)
  }
  return (await sitePublicName(property.id)) ?? unnamedCommunity
}
export async function eligibleReviewers(propertyId: string, orgId: string) {
  const db = createServiceClient()
  const links = await db.from('client_portal_property_access').select('user_id').eq('property_id', propertyId)
  if (links.error) throw new PackageError('The client list could not be loaded.')
  if (!links.data.length) return []
  const accounts = await db
    .from('client_portal_accounts')
    .select('user_id,display_name,email,revision')
    .eq('org_id', orgId)
    .eq('status', 'active')
    .in(
      'user_id',
      links.data.map((a) => a.user_id),
    )
  if (accounts.error) throw new PackageError('The client list could not be loaded.')
  return accounts.data.map((a) => ({
    id: a.user_id,
    name: a.display_name,
    email: a.email,
    revision: a.revision,
  }))
}

type Launch = {
  jobId: string
  propertyId: string
  previewId: string
  hash: unknown
  target: { id: string; url: string }
}
export async function requireApprovedClientReview(input: Launch) {
  const s = await currentReview(input.jobId, input.propertyId)
  if (!s) return
  if (
    s.state !== 'launch_approved' ||
    s.preview_id !== input.previewId ||
    s.content_hash !== input.hash ||
    s.destination_id !== input.target.id ||
    s.destination_url !== input.target.url
  ) {
    throw new PackageError(
      'Obtain client design and launch approval for this preview and production destination before publishing.',
      409,
    )
  }
  await checkSigner(s)
}
