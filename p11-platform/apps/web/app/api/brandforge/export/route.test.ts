import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { brandExportLocation } from '@/utils/brandforge/private-export'
const m = vi.hoisted(() => ({auth:vi.fn(),access:vi.fn(),read:vi.fn(),storage:vi.fn(),download:vi.fn()}))
vi.mock('@/utils/supabase/server',()=>({createClient:()=>({auth:{getUser:m.auth}})}))
vi.mock('@/utils/services/auth-guard',()=>({validatePropertyAccess:m.access}))
vi.mock('@/utils/supabase/admin',()=>({createAdminClient:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:m.read})})}),storage:{from:m.storage}})}))
import { GET } from './route'
const property='11111111-1111-4111-8111-111111111111',brand='22222222-2222-4222-8222-222222222222'
const file=brandExportLocation(property,brand,5,'33333333-3333-4333-8333-333333333333')
const call=(url=file.url)=>GET(new NextRequest('https://example.org'+url))
describe('private exports',()=>{
  beforeEach(()=>{
    vi.clearAllMocks()
    m.auth.mockResolvedValue({data:{user:{id:'staff'}}})
    m.access.mockResolvedValue({authorized:true})
    m.read.mockResolvedValue({data:{id:brand,property_id:property,approval_status:'approved',brand_book_pdf_url:file.url}})
    m.storage.mockReturnValue({download:m.download})
    m.download.mockResolvedValue({data:new Blob(['%PDF-'])})
  })
  it('sends only the approved file through a no-store response',async()=>{
    const res=await call()
    expect(await res.text()).toBe('%PDF-')
    expect(m.access).toHaveBeenCalledWith('staff',property)
    expect(m.storage).toHaveBeenCalledWith('brand-exports')
    expect(m.download).toHaveBeenCalledWith(file.path)
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
  it('refuses guests, other communities, replaced versions and arbitrary paths before storage',async()=>{
    m.auth.mockResolvedValueOnce({data:{user:null}})
    expect((await call()).status).toBe(401)
    m.access.mockResolvedValueOnce({authorized:false})
    expect((await call()).status).toBe(404)
    expect((await call(file.url.replace('version=5','version=4'))).status).toBe(404)
    expect((await call(file.url+'/../../file')).status).toBe(400)
    expect(m.storage).not.toHaveBeenCalled()
  })
})
