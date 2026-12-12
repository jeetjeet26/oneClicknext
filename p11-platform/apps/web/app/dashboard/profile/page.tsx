import Link from 'next/link'
import { AccountSettingsWorkbench } from '@/components/settings/AccountSettingsWorkbench'

export default function ProfilePage() {
  return <div className="mx-auto max-w-3xl space-y-5 p-4">
    <h1 className="text-2xl font-semibold">Your account</h1>
    <nav aria-label="Account sections" className="workspace-tabs">
      <Link href="/dashboard/profile" aria-current="page">Personal</Link>
      <Link href="/account/security">Security</Link>
      <Link href="/account/security#sessions">Sessions</Link>
    </nav>
    <AccountSettingsWorkbench section="personal"/>
  </div>
}
