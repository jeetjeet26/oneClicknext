'use client'

import { useEffect, useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog'
import type { RecordLead } from '@/utils/leads/use-lead-records'
import { crmResponse } from '@/utils/crm/client'

type Destination = { platform: string; id: string; revision: number }
export async function readDestination(propertyId: string, signal?: AbortSignal): Promise<Destination> {
  const data = await crmResponse(
    await fetch('/api/crm/workspace?' + new URLSearchParams({ propertyId }), { signal, cache: 'no-store' }),
  )
  const connections = data.integrations as Destination[]
  if (!data.canManage || connections?.length !== 1 || !connections[0]?.platform)
    throw new Error('Review the CRM connection and your access before syncing.')
  return connections[0]
}

export function LeadSyncReview({
  leads,
  propertyId,
  propertyName,
  onClose,
  onConfirm,
  busy,
  error,
}: {
  leads: RecordLead[]
  propertyId: string
  propertyName: string
  onClose: () => void
  onConfirm: (target: Destination) => void
  busy: boolean
  error: string | null
}) {
  const [target, setTarget] = useState<Destination | null>(null),
    [problem, setProblem] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void readDestination(propertyId, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setTarget(result)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setProblem(err.message)
      })
    return () => controller.abort()
  }, [propertyId])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent aria-labelledby="lead-sync-heading" className="max-h-[88dvh] overflow-auto">
        <DialogHeader>
          <DialogTitle id="lead-sync-heading">Review CRM sync for {propertyName}</DialogTitle>
          {target ? (
            <p className="text-sm">
              This page only · {leads.length} selected · {target.platform.toUpperCase()} connection{' '}
              {target.id.slice(-6)}
            </p>
          ) : (
            !problem && <p role="status">Checking destination…</p>
          )}
        </DialogHeader>
        <div className="space-y-3 p-5 text-sm">
          <p>
            Eligible contacts will be queued for this community’s CRM. Existing links and incomplete records are
            checked before transfer.
          </p>
          <ol className="max-h-[34dvh] divide-y overflow-auto">
            {leads.map((lead) => (
              <li key={lead.id} className="break-words py-2">
                <strong>
                  {lead.first_name} {lead.last_name}
                </strong>{' '}
                · {lead.email || lead.phone || 'No contact details'}
              </li>
            ))}
          </ol>
          {(problem || error) && (
            <p role="alert" className="text-red-800">
              {problem || error}{' '}
              <a className="underline" href="/dashboard/settings/crm">
                Review CRM setup
              </a>
            </p>
          )}
        </div>
        <DialogFooter>
          <button className="console-action" disabled={busy} onClick={onClose}>
            Back to leads
          </button>
          <button
            className="console-action console-action-primary"
            disabled={busy || !target || !leads.length}
            onClick={() => target && onConfirm(target)}
          >
            {busy ? 'Checking sync…' : 'Sync ' + leads.length + ' to CRM'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
