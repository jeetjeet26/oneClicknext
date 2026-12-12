import Link from 'next/link'
import {redirect} from 'next/navigation'
import {createClient} from '@/utils/supabase/server'
import {AccountPassword} from '@/components/settings/AccountPassword'
import {AccountSessions} from '@/components/settings/AccountSessions'
export const metadata={title:'Account security',referrer:'no-referrer',robots:{index:false,follow:false}}

export default async function AccountSecurityPage() {
  const db = await createClient()
  const {data:{user}} = await db.auth.getUser()
  if (!user) redirect('/auth/login?redirect=%2Faccount%2Fsecurity')
  const identity = await db.rpc('client_portal_identity')
  if (identity.error) throw new Error('Your account could not be loaded. Try again.')
  const client = !!identity.data && typeof identity.data === 'object' && !Array.isArray(identity.data) && identity.data.kind === 'client'
  return <main className="mx-auto max-w-3xl space-y-5 break-words p-5">
    <Link href={client ? '/client' : '/dashboard/home'} className="text-sm underline">{client ? 'Back to your client workspace' : 'Back to your workspace'}</Link>
    <h1 className="text-2xl font-semibold">Account security</h1>
    <p className="text-sm">{user.email}</p>
    <nav aria-label="Account sections" className="workspace-tabs">
      {!client && <Link href="/dashboard/profile">Personal</Link>}
      <a href="#password">Security</a>
      <a href="#sessions">Sessions</a>
    </nav>
    <div id="password" tabIndex={-1}><AccountPassword key={user.id+':password'} actorId={user.id}/></div>
    <div id="sessions" tabIndex={-1}><AccountSessions key={user.id} actorId={user.id}/></div>
  </main>
}
