import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { folderIdentifier } from '@/utils/community-brain/folder-link'
import { BrainError } from '@/utils/community-brain/contracts'

const m=vi.hoisted(()=>({
  auth:vi.fn(), scope:vi.fn(), current:vi.fn(), grant:vi.fn(), fetch:vi.fn(), insert:vi.fn(),
}))
vi.mock('@/utils/community-brain/server',()=>({brainActor:async()=> 'manager',resolveCommunityScope:m.scope, requireCurrentScope:m.current}))
vi.mock('@/utils/supabase/admin',()=>({createServiceClient:()=>({from:()=>({insert:m.insert})})}))
vi.mock('@/utils/siteforge/assets/auth',()=>({authorizeAssetProperty:m.auth}))
vi.mock('@/utils/siteforge/assets/source-adapters',()=>({
  assetSourceScopeManifest:{google_drive:{scopes:['readonly']},dropbox:{scopes:['read']}},
  resolveAssetSourceCredential:m.grant,
}))
import { POST } from './route'

const propertyId='11111111-1111-1111-1111-111111111111'
const sample={propertyId,provider:'google_drive',folder:'https://drive.google.com/drive/u/0/folders/DRIVE-ID-123?usp=sharing'}
function post(body:unknown=sample) {
  return POST(new Request('https://example.test/api/community-brain/sources/connect',{
    method:'POST',headers:{Origin:'https://example.test'},body:JSON.stringify(body),
  }))
}
beforeEach(()=>{
  vi.resetAllMocks()
  vi.stubGlobal('fetch',m.fetch)
  m.auth.mockResolvedValue({status:200,userId:'manager',orgId:'agency'})
  m.scope.mockResolvedValue({org_id:'agency'})
  m.grant.mockResolvedValue({accessToken:'test-only'})
  m.fetch.mockResolvedValue(Response.json({id:'DRIVE-ID-123',mimeType:'application/vnd.google-apps.folder',name:'Sales'}))
  m.insert.mockResolvedValue({error:null})
})
afterEach(()=>vi.unstubAllGlobals())

it('accepts only folder references for the selected provider and strips shared URL parameters',()=>{
  expect(folderIdentifier('google_drive',sample.folder)).toBe('DRIVE-ID-123')
  expect(folderIdentifier('dropbox','https://www.dropbox.com/home/Our%20Client/Assets')).toBe('/Our Client/Assets')
  expect(folderIdentifier('dropbox','/Cayman/Assets/')).toBe('/Cayman/Assets')
  for (const folder of ['https://example.com/drive/folders/DRIVE-ID-123','https://admin@drive.google.com/drive/folders/DRIVE-ID-123','https://drive.google.com:9090/drive/folders/DRIVE-ID-123']) {
    expect(folderIdentifier('google_drive',folder)).toBeNull()
  }
  for (const path of ['/', '/Clients/../Elsewhere','/Clients//Sales',sample.folder]) expect(folderIdentifier('dropbox',path)).toBeNull()
})
it('denies injection, permission changes and unverified provider access',async()=>{
  expect((await post({...sample,credentialRef:'unexpected'})).status).toBe(400)
  m.auth.mockResolvedValueOnce({status:403})
  expect((await post()).status).toBe(403)
  expect(m.grant).not.toHaveBeenCalled()
  m.grant.mockRejectedValueOnce(Error('private credential data'))
  const missing=await post()
  expect(missing.status).toBe(409)
  expect(await missing.text()).not.toContain('private credential data')
  expect(m.fetch).not.toHaveBeenCalled()
  m.current.mockRejectedValueOnce(new BrainError('Community permissions changed.',403))
  expect((await post()).status).toBe(403)
  expect(m.insert).not.toHaveBeenCalled()
})
it('requires a folder, not an arbitrary file',async()=>{
  m.fetch.mockResolvedValueOnce(Response.json({id:'DRIVE-ID-123',name:'PDF',mimeType:'application/pdf'}))
  expect((await post()).status).toBe(422)
  expect(m.insert).not.toHaveBeenCalled()
})
it('checks Drive with bound credentials and saves only a source, without importing',async()=>{
  const response=await post()
  expect(response.status).toBe(201)
  expect(await response.json()).toEqual({name:'Sales'})
  expect(m.grant).toHaveBeenCalledWith(expect.objectContaining({orgId:'agency',propertyId,provider:'google_drive'}))
  expect(m.fetch.mock.calls[0][0]).toMatch(/^https:\/\/www.googleapis.com\/drive\/v3\/files\/DRIVE-ID-123\?/)
  expect(m.insert).toHaveBeenCalledWith(expect.objectContaining({property_id:propertyId,org_id:'agency',external_folder_id:'DRIVE-ID-123',external_folder_name:'Sales',created_by:'manager'}))
  expect(JSON.stringify(m.insert.mock.calls)).not.toContain('test-only')
})
it('verifies a Dropbox path and reports duplicates without reactivating an existing connection',async()=>{
  m.fetch.mockResolvedValueOnce(Response.json({'.tag':'folder',name:'Files'}))
  m.insert.mockResolvedValueOnce({error:{code:'23505'}})
  expect((await post({...sample,provider:'dropbox',folder:'/Clients/Files'})).status).toBe(409)
  expect(m.fetch).toHaveBeenCalledWith('https://api.dropboxapi.com/2/files/get_metadata',expect.objectContaining({body:JSON.stringify({path:'/Clients/Files'})}))
  expect(m.insert).toHaveBeenCalledTimes(1)
})
