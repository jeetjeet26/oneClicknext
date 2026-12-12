import Link from 'next/link'
import { AccountSettingsWorkbench } from '@/components/settings/AccountSettingsWorkbench'

export default function SettingsPage() {
  return <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
    <h1 className="text-2xl font-semibold">Settings</h1>
    <p className="text-muted-foreground">Manage shared organization settings. To change your display name, appearance or password, open <Link className="underline" href="/dashboard/profile">Your account</Link>.</p>
    <AccountSettingsWorkbench section="organization"/>
    <details className="workspace-disclosure">
      <summary>Administration</summary>
      <div className="workspace-disclosure-body"><Link className="underline" href="/dashboard/agency/execution">Internal execution pilot status</Link><p className="mt-2 text-sm">Review launch requirements and rehearsal results. Rehearsals do not run client work.</p></div>
    </details>
  </div>
}
