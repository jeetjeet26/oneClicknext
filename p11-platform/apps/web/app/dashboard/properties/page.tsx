'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Plus, Search } from 'lucide-react'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { communityModel } from '@/utils/community-model'
import { goalLabel } from '@/utils/portfolio/attention'

type Community = {
  id: string
  name: string
  property_type: string | null
  address: { city?: string; state?: string } | null
  settings: { city?: string } | null
  stats: { leads: number | null; documents: number | null }
  draftUpdated: string | null
  onboarding_completed_at: string | null
  canDelete: boolean
}

export default function CommunitiesPage() {
  const { refreshProperties, currentProperty } = usePropertyContext()
  const [rows, setRows] = useState<Community[] | null>(null)
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [unknownDrafts, setUnknownDrafts] = useState(false)
  const [target, setTarget] = useState('')
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/properties?view=directory', { cache: 'no-store', signal })
      const data = await response.json()
      if (!response.ok || !Array.isArray(data.properties)) throw Error('Communities could not be loaded.')
      if (!signal?.aborted) {
        setError('')
        setRows(data.properties)
        setUnknownDrafts(!!data.draftStatusUnavailable)
      }
    } catch {
      if (!signal?.aborted) setError('Communities could not be loaded.')
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    queueMicrotask(() => { if (!controller.signal.aborted) void load(controller.signal) })
    return () => controller.abort()
  }, [load])
  async function remove(row: Community) {
    if (busy || row.id !== target || typed !== row.name) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/properties?id=' + encodeURIComponent(row.id), {
        method: 'DELETE',
        headers: { 'x-confirm-community': encodeURIComponent(row.name) },
      })
      if (!response.ok) throw Error()
      setTarget('')
      setTyped('')
      setRows((previous) => previous?.filter((r) => r.id !== row.id) ?? null)
      await refreshProperties()
    } catch {
      setError('Deletion could not be confirmed. Refresh the directory to check before trying again.')
    } finally {
      setBusy(false)
    }
  }
  const city = (r: Community) => [r.settings?.city || r.address?.city, r.address?.state].filter(Boolean).join(', ')
  const visible = rows?.filter((row) =>
    (row.name + ' ' + city(row)).toLowerCase().includes(search.trim().toLowerCase()),
  )
  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/dashboard/home" className="console-link">
            ← Portfolio
          </Link>
          <h1 className="mt-2 text-3xl">Manage communities</h1>
        </div>
        <Link href="/dashboard/properties/new" className="console-action console-action-primary">
          <Plus size={16} />
          Add community
        </Link>
      </header>
      <label className="pf-search max-w-sm">
        <Search size={16} />
        <input
          aria-label="Search communities"
          type="search"
          className="flex-1"
          placeholder="Community or city"
          value={search}
          disabled={busy}
          onChange={(event) => {
            setSearch(event.target.value)
            setTarget('')
            setTyped('')
          }}
        />
      </label>
      {error && (
        <p role="alert" className="console-error">
          {error}{' '}
          <button
            className="underline"
            onClick={() => {
              setTarget('')
              setTyped('')
              void load()
            }}
          >
            Refresh
          </button>
        </p>
      )}
      {unknownDrafts && (
        <p role="status">Saved draft dates could not be confirmed. Open setup to check your progress.</p>
      )}
      {!rows && !error && <p role="status">Loading communities…</p>}
      {visible?.length === 0 && (
        <p role="status">{search ? 'No communities match your search.' : 'Add a community to start setup.'}</p>
      )}
      <ul className="console-panel divide-y divide-border">
        {visible?.map((row) => {
          const resume = row.draftUpdated || !row.onboarding_completed_at
          return (
            <li key={row.id} className="p-4 md:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <Link
                    href={'/dashboard?propertyId=' + row.id}
                    className="break-words text-lg font-semibold hover:underline"
                  >
                    {row.name}
                  </Link>
                  {currentProperty.id === row.id && <span className="console-tag ml-2">Open</span>}
                  <p className="my-1 text-sm text-muted-foreground">
                    {[city(row), goalLabel[communityModel(row).transaction]].filter(Boolean).join(' · ')}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {row.stats?.leads ?? '—'} leads · {row.stats?.documents ?? '—'} documents
                    {row.draftUpdated ? ' · Draft saved ' + new Date(row.draftUpdated).toLocaleDateString() : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {resume && (
                    <Link className="console-action" href={'/dashboard/properties/new?resume=' + row.id}>
                      Resume setup
                    </Link>
                  )}
                  <Link
                    className="console-action"
                    aria-label={'Edit ' + row.name}
                    href={'/dashboard/properties/' + row.id + '/edit'}
                  >
                    Edit
                  </Link>
                  {row.canDelete && (
                    <button
                      type="button"
                      className="min-h-11 px-3 text-sm text-destructive"
                      aria-label={'Delete ' + row.name}
                      disabled={busy}
                      onClick={() => {
                        setTarget(row.id)
                        setTyped('')
                      }}
                    >
                      Delete
                    </button>
                  )}
                </div>
              </div>
              {target === row.id && (
                <section className="mt-4 space-y-3 rounded-lg border border-red-200 bg-red-50 p-4">
                  <h2 className="font-semibold">Permanently delete {row.name} and its related data?</h2>
                  <label className="block text-sm">
                    Type the community name to confirm. This cannot be undone.
                    <input
                      autoFocus
                      className="console-field mt-2 max-w-md"
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      disabled={busy}
                    />
                  </label>
                  <button
                    className="console-action mr-2"
                    disabled={busy}
                    onClick={() => {
                      setTarget('')
                      setTyped('')
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    className="console-action !text-destructive"
                    disabled={busy || typed !== row.name}
                    onClick={() => void remove(row)}
                  >
                    Delete permanently
                  </button>
                </section>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
