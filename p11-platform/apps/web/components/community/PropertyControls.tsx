'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { propertyWorkflow } from '@/components/onboarding/SetupHandoff'
import { AdAccountConnections } from '@/components/settings/AdAccountConnections'
import { ScheduleReportModal } from '@/components/charts/ScheduleReportModal'

export function PropertyControls({ propertyId, propertyName }: { propertyId: string; propertyName: string }) {
  const query = useSearchParams()
  const [panel, setPanel] = useState<'connections' | 'reports' | null>(() => query.get('setupPanel') === 'advertising' ? 'connections' : null)
  if (!propertyId) return null

  function togglePanel(next: 'connections' | 'reports') {
    const target = panel === next ? null : next
    setPanel(target)
    // The property switch remounts the page. Keep the advertising panel open on the new property.
    const url = new URL(window.location.href)
    if (target === 'connections') url.searchParams.set('setupPanel', 'advertising')
    else if (url.searchParams.get('setupPanel') === 'advertising') url.searchParams.delete('setupPanel')
    else return
    window.history.replaceState(window.history.state, '', url)
  }

  return (
    <section id="community-settings" aria-label="Community settings" className="space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground">
      <h2 className="text-xl font-semibold">Community settings</h2>
      <p>Set up this community during onboarding and manage it here anytime.</p>
      <div className="flex flex-wrap gap-2">
        <Link className="console-action" href={`/dashboard/properties/${propertyId}/edit`}>Edit community setup</Link>
        <Link className="console-action" href="/dashboard/settings/crm">CRM setup and delivery</Link>
        <Link className="console-action" href="/dashboard/settings/workflows">Follow-up workflows</Link>
        <Link className="console-action" href="/dashboard/lumaleasing">Messages and handoffs</Link>
        <Link className="console-action" href={propertyWorkflow('/dashboard/community?section=overview&setupPanel=connections#property-connections', propertyId)}>Manage integrations</Link>
        <Link className="console-action" href={propertyWorkflow('/dashboard/community?section=files&setupPanel=folders#connected-folders', propertyId)}>Connect Drive or Dropbox</Link>
        <button type="button" className="console-action" aria-expanded={panel === 'connections'} onClick={() => togglePanel('connections')}>Advertising connections</button>
        <button type="button" className="console-action" aria-expanded={panel === 'reports'} onClick={() => togglePanel('reports')}>Scheduled reports</button>
      </div>
      {panel === 'connections' && <AdAccountConnections key={propertyId} propertyId={propertyId} propertyName={propertyName} />}
      <ScheduleReportModal isOpen={panel === 'reports'} onClose={() => setPanel(null)} propertyId={propertyId} propertyName={propertyName} />
    </section>
  )
}
