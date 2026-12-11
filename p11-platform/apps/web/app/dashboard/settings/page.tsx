'use client'

import { useState } from 'react'
import { AccountSettingsWorkbench } from '@/components/settings/AccountSettingsWorkbench'

export default function SettingsPage() {
  const [panel, setPanel] = useState<'organization' | 'personal'>('organization')
  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold text-foreground">Settings</h1>
      <p className="text-muted-foreground">Manage your organization and personal account.</p>
      <nav aria-label="Settings sections" className="workspace-tabs w-fit">
        {([['organization', 'Organization'], ['personal', 'Your account']] as const).map(([id, label]) => (
          <button key={id} aria-current={panel === id ? 'page' : undefined} onClick={() => setPanel(id)}>{label}</button>
        ))}
      </nav>
      <AccountSettingsWorkbench key={panel} section={panel} />
    </div>
  )
}
