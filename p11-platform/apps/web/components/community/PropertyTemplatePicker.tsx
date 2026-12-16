'use client'
import { useRef, useState } from 'react'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { CONNECTION_PLATFORMS } from '@/utils/property-setup/contracts'
import type { TemplateFlags, TemplatePreview, TemplateSelection } from '@/utils/property-setup/creation-contracts'
import { setupButton, setupInput } from '@/components/onboarding/IntakeFields'

const flags: TemplateFlags = { contacts: false, connections: true, guidance: false }

export function PropertyTemplatePicker({ onChange }: {
  onChange: (selection: TemplateSelection | null, pending: boolean) => void
}) {
  const { properties } = usePropertyContext()
  const [sourceId, setSourceId] = useState('')
  const [preview, setPreview] = useState<TemplatePreview | null>(null)
  const [accepted, setAccepted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const generation = useRef(0)

  function reset(id: string) {
    generation.current++
    setSourceId(id)
    setPreview(null)
    setAccepted(false)
    setBusy(false)
    setError('')
    onChange(null, !!id)
  }

  async function load() {
    reset(sourceId)
    const token = generation.current
    setBusy(true)
    try {
      const response = await fetch('/api/properties/creation/template', {
        method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceId, flags }),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.error || 'Unable to read this service list.')
      if (data.sourceId !== sourceId || !data.snapshotHash || !Array.isArray(data.snapshot?.connectionRequests)) {
        throw Error('Refresh the service list to check its current version.')
      }
      if (token === generation.current) setPreview(data)
    } catch (e) {
      if (token === generation.current) setError(e instanceof Error ? e.message : 'Service list unavailable.')
    } finally {
      if (token === generation.current) setBusy(false)
    }
  }

  return <section aria-label="New property template" className="mt-4 space-y-4 rounded-xl border p-4">
    <p>Reuse service names from a community you manage. Contacts, billing, policies, brand details and account access stay with the original community.</p>
    <label className="block text-sm">Template property
      <select className={setupInput} value={sourceId} onChange={e => reset(e.target.value)}>
        <option value="">Start without a template</option>
        {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </label>
    {sourceId && <div className="flex flex-wrap gap-2">
      <button type="button" className={setupButton} disabled={busy} onClick={() => void load()}>
        {busy ? 'Reading services…' : 'Review selected template'}
      </button>
      <button type="button" className={setupButton} onClick={() => reset('')}>Use no template</button>
    </div>}
    {error && <p role="alert">{error}</p>}
    {preview && <section aria-label="Exact template preview" className="space-y-3">
      <h3 className="font-medium">Services from {preview.snapshot.sourceName}</h3>
      {preview.snapshot.connectionRequests.length ? <>
        <ul className="list-inside list-disc">
          {preview.snapshot.connectionRequests.map(c => <li key={c.platform}>{CONNECTION_PLATFORMS[c.platform]}</li>)}
        </ul>
        <label className="flex items-center gap-2"><input type="checkbox" aria-label="Use this reviewed template"
          checked={accepted} onChange={e => {
            setAccepted(e.target.checked)
            onChange(e.target.checked ? { sourceId, snapshotHash: preview.snapshotHash, flags, guidanceConfirmed: false } : null, true)
          }} />Add these services to the setup checklist</label>
      </> : <p>No services to copy. Select another community or use no template.</p>}
    </section>}
  </section>
}
