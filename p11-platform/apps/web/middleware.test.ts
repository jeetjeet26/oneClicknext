import{beforeEach,afterEach,it,expect,vi}from'vitest'
const d=vi.hoisted(()=>({user:vi.fn(),identity:vi.fn(),profile:vi.fn()}))
vi.mock('@supabase/ssr',()=>({createServerClient:()=>({rpc:d.identity,auth:{getUser:d.user},from:()=>({select:()=>({eq:()=>({single:d.profile})})})})}))
import{NextRequest}from'next/server'
import{middleware}from'./middleware'
beforeEach(()=>{vi.clearAllMocks();d.identity.mockResolvedValue({data:{kind:'internal'},error:null});vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL','http://local');vi.stubEnv('NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY','local-fixture-key');d.user.mockResolvedValue({data:{user:null}});d.profile.mockResolvedValue({data:{org_id:null}})});afterEach(()=>vi.unstubAllEnvs())
it('lets anonymous invitation review exchange the fragment before login',async()=>{const r=await middleware(new NextRequest('http://local/join/team'));expect(r.headers.get('location')).toBeNull();expect(d.profile).not.toHaveBeenCalled()})
it('keeps invitation review accessible to authenticated accounts without an org',async()=>{d.user.mockResolvedValue({data:{user:{id:'recipient'}}});expect((await middleware(new NextRequest('http://local/join/team'))).headers.get('location')).toBeNull();expect((await middleware(new NextRequest('http://local/dashboard/team'))).headers.get('location')).toBe('http://local/onboarding')})
it('does not swallow a signed-in verification callback or error page',async()=>{d.user.mockResolvedValue({data:{user:{id:'recipient'}}});for(const path of['/auth/callback?code=fixture&next=%2Fjoin%2Fteam','/auth/error?error=account_unavailable'])expect((await middleware(new NextRequest('http://local'+path))).headers.get('location')).toBeNull()})

it('allows recovery code exchange before sign-in and without organization membership',async()=>{for(const user of[null,{id:'recipient'}]){d.user.mockResolvedValue({data:{user}});expect((await middleware(new NextRequest('http://local/auth/reset-password?code=synthetic'))).headers.get('location')).toBeNull()}expect(d.profile).not.toHaveBeenCalled()})

it('redirects clients away from all internal routes and onboarding',async()=>{d.user.mockResolvedValue({data:{user:{id:'client'}}});d.identity.mockResolvedValue({data:{kind:'client',status:'active'},error:null});for(const path of['/dashboard','/dashboard/leads','/onboarding','/dashboard/clients','/'])expect((await middleware(new NextRequest('http://local'+path))).headers.get('location')).toBe('http://local/client');expect(d.profile).not.toHaveBeenCalled()})
it('blocks internal API reads and writes for client sessions',async()=>{d.user.mockResolvedValue({data:{user:{id:'client'}}});d.identity.mockResolvedValue({data:{kind:'client'},error:null});for(const method of['GET','POST','PATCH','DELETE'])expect((await middleware(new NextRequest('http://local/api/leads',{method}))).status).toBe(403);expect((await middleware(new NextRequest('http://local/api/client-portal/access'))).status).toBe(403)})
it('retains portal reads and personal password recovery for clients',async()=>{d.user.mockResolvedValue({data:{user:{id:'client'}}});d.identity.mockResolvedValue({data:{kind:'client'},error:null});for(const path of['/client','/client/reports','/account/security','/api/client-portal/overview','/api/account/recovery'])expect((await middleware(new NextRequest('http://local'+path))).status).toBe(200);expect((await middleware(new NextRequest('http://local/api/client-portal/overview',{method:'POST'}))).status).toBe(403)})
it('fails closed when account classification cannot be read',async()=>{d.user.mockResolvedValue({data:{user:{id:'client'}}});d.identity.mockResolvedValue({data:null,error:{message:'private'}});const r=await middleware(new NextRequest('http://local/api/leads'));expect(r.status).toBe(503);expect(await r.text()).not.toContain('private');expect(d.profile).not.toHaveBeenCalled()})
it('preserves self-authorized public APIs and internal staff handlers',async()=>{expect((await middleware(new NextRequest('http://local/api/lumaleasing/widget'))).status).toBe(200);d.user.mockResolvedValue({data:{user:{id:'staff'}}});expect((await middleware(new NextRequest('http://local/api/leads',{method:'POST'}))).status).toBe(200)})

it("keeps permitted deep link context through the sign-in wall",async()=>{
 const r=await middleware(new NextRequest("http://local/dashboard/intelligence?section=campaigns&propertyId=abc&token=hidden&redirect=evil&days=30"));
 const target=new URL(r.headers.get('location')!);
 expect(target.pathname).toBe("/auth/login");
 expect(target.searchParams.get("redirect")).toBe("/dashboard/intelligence?section=campaigns&propertyId=abc&days=30");
 expect(target.search).not.toMatch(/hidden|evil/);
});
