import { z } from 'zod'
import { createServiceClient } from '@/utils/supabase/admin'
import { brainActor, resolveCommunityScope, requireCurrentScope } from '@/utils/community-brain/server'
import { boundedJson, brainFailure, privateHeaders, requireConsoleOrigin } from '@/utils/community-brain/http'
import { BrainError } from '@/utils/community-brain/contracts'
import { folderIdentifier } from '@/utils/community-brain/folder-link'
import { assetSourceProviderSchema } from '@/utils/siteforge/assets/contracts'
import { assetSourceScopeManifest, resolveAssetSourceCredential } from '@/utils/siteforge/assets/source-adapters'
import { authorizeAssetProperty } from '@/utils/siteforge/assets/auth'

const input = z.object({
  propertyId: z.guid(), provider: assetSourceProviderSchema, folder: z.string().trim().min(1).max(1000),
}).strict()

export async function POST(request: Request) {
  try {
    requireConsoleOrigin(request)
    const actor = await brainActor()
    const { propertyId, provider, folder } = input.parse(await boundedJson(request))
    const folderId = folderIdentifier(provider, folder)
    if (!folderId) throw new BrainError(provider === 'google_drive'
      ? 'Paste the Google Drive folder link or folder ID.'
      : 'Paste the Dropbox folder path or the link from the address bar while viewing the folder in Dropbox.', 400)
    const auth = await authorizeAssetProperty(propertyId, { manager: true })
    if (auth.status !== 200 || auth.userId !== actor) throw new BrainError('A community manager must connect this folder.',403)
    const scope = await resolveCommunityScope(actor, propertyId, 'manage')
    if (scope.org_id !== auth.orgId) throw new BrainError('Community access changed. Reload the page.',403)
    // Only use an agency-provisioned grant explicitly bound to this community.
    // No credentials, credential references or account IDs come from the browser.
    const key = 'SITEFORGE_ASSET_' + provider.toUpperCase() + '_' + propertyId.replaceAll('-', '_').toUpperCase()
    const credentialRef = process.env[key + '_REF']?.trim() || 'env:' + key
    let accessToken: string
    try {
      const grant = await resolveAssetSourceCredential({ orgId: auth.orgId, propertyId, provider, credentialRef })
      accessToken = grant.accessToken
    } catch {
      throw new BrainError('Ask your agency administrator to authorize ' + (provider === 'google_drive' ? 'Google Drive' : 'Dropbox') + ' for this community. You can upload originals directly in the meantime.', 409)
    }
    const drive = provider === 'google_drive'
    const url = drive
      ? 'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(folderId) + '?fields=id,name,mimeType,trashed&supportsAllDrives=true'
      : 'https://api.dropboxapi.com/2/files/get_metadata'
    let name: string
    try {
      const response = await fetch(url, {
        method: drive ? 'GET' : 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Bearer ' + accessToken, ...(!drive ? { 'Content-Type': 'application/json' } : {}) },
        body: drive ? undefined : JSON.stringify({ path: folderId }),
      })
      if (!response.ok) throw Error()
      const data = await response.json()
      if (drive ? data.id !== folderId || data.trashed || data.mimeType !== 'application/vnd.google-apps.folder'
        : data['.tag'] !== 'folder') throw Error()
      name = z.string().trim().min(1).max(300).parse(data.name)
    } catch {
      throw new BrainError('Could not verify this folder. Check the path and give the agency account read access, then try again.', 422)
    }
    await requireCurrentScope(scope,propertyId)
    const manifest = assetSourceScopeManifest[provider]
    const {error} = await createServiceClient().from('siteforge_asset_sources').insert({
      property_id: propertyId, org_id: auth.orgId, provider, external_folder_id: folderId, external_folder_name: name,
      status: 'active', credential_ref: credentialRef, created_by: actor,
      scope_manifest: { ...manifest, scopes: [...manifest.scopes] },
    })
    if (error?.code === '23505') throw new BrainError('This folder already has a connection. Review its status below.',409)
    if (error) throw new BrainError('Unable to save the folder. Refresh the list before trying again.')
    return Response.json({ name }, {status:201,headers:privateHeaders})
  } catch (error) { return brainFailure(error) }
}
