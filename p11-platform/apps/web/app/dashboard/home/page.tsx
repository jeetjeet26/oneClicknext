'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Plus, Search } from 'lucide-react'
import { usePropertyContext } from '@/components/layout/PropertyContext'

type Row = { id: string; name: string; city: string | null; leads: number | null; previousLeads: number | null; spend: number | null; aiReplies: number | null; aiTokens: number | null }
type SortKey = 'name' | 'leads' | 'change' | 'spend' | 'cpl' | 'ai'
type Filter = 'all' | 'no-leads' | 'falling' | 'no-data'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
const cents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const change = (row: Row) => row.leads === null || row.previousLeads === null ? null : row.leads - row.previousLeads
const costPerLead = (row: Row) => row.spend !== null && row.leads ? row.spend / row.leads : null

export default function PortfolioHomePage() {
  const router = useRouter()
  const { setProperty, currentProperty } = usePropertyContext()
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState('')
  const [tokenRate, setTokenRate] = useState<number | null>(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'name', descending: false })

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch('/api/dashboard/portfolio', { cache: 'no-store', signal })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error ?? 'Communities could not be loaded.')
      setRows(body.communities)
      setTokenRate(typeof body.costPerMillionTokens === 'number' ? body.costPerMillionTokens : null)
    } catch (e) {
      if (signal?.aborted) return
      setError(e instanceof Error ? e.message : 'Communities could not be loaded.')
    }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  const totals = useMemo(() => {
    const list = rows ?? []
    const leads = list.reduce((sum, row) => sum + (row.leads ?? 0), 0)
    const withSpend = list.filter((row) => row.spend !== null)
    const spend = withSpend.reduce((sum, row) => sum + (row.spend ?? 0), 0)
    const comparable = withSpend.filter(row => row.leads !== null)
    const comparableSpend = comparable.reduce((sum, row) => sum + (row.spend ?? 0), 0)
    const spendLeads = comparable.reduce((sum, row) => sum + (row.leads ?? 0), 0)
    return {
      leads, spend, reporting: withSpend.length,
      cpl: spendLeads ? comparableSpend / spendLeads : null,
      noLeads: list.filter((row) => row.leads === 0).length,
      falling: list.filter((row) => (change(row) ?? 0) < 0).length,
      noData: list.filter((row) => row.spend === null).length,
    }
  }, [rows])

  const visible = useMemo(() => {
    const term = query.trim().toLowerCase()
    const value = (row: Row) => sort.key === 'name' ? row.name.toLowerCase()
      : sort.key === 'leads' ? row.leads : sort.key === 'change' ? change(row)
      : sort.key === 'spend' ? row.spend : sort.key === 'ai' ? row.aiTokens : costPerLead(row)
    return (rows ?? [])
      .filter((row) => !term || `${row.name} ${row.city ?? ''}`.toLowerCase().includes(term))
      .filter((row) => filter === 'all' || (filter === 'no-leads' ? row.leads === 0 : filter === 'falling' ? (change(row) ?? 0) < 0 : row.spend === null))
      .sort((a, b) => {
        const left = value(a), right = value(b)
        // Communities without a value stay at the bottom in either direction.
        if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1
        const order = left < right ? -1 : left > right ? 1 : 0
        return sort.descending ? -order : order
      })
  }, [rows, query, filter, sort])

  function open(id: string) {
    setProperty(id)
    router.push('/dashboard')
  }
  function header(key: SortKey, label: string, numeric = true) {
    const active = sort.key === key
    return (
      <th scope="col" aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined} className={numeric ? 'text-right' : undefined}>
        <button type="button" className="inline-flex items-center gap-1 uppercase" onClick={() => setSort({ key, descending: active ? !sort.descending : numeric })}>
          {label}
          {active && (sort.descending ? <ArrowDown size={12} aria-hidden="true" /> : <ArrowUp size={12} aria-hidden="true" />)}
        </button>
      </th>
    )
  }
  const filters: Array<[Filter, string, number | null]> = [
    ['all', 'All', rows?.length ?? null],
    ['no-leads', 'No leads in 30 days', totals.noLeads],
    ['falling', 'Leads down', totals.falling],
    ['no-data', 'No marketing data', totals.noData],
  ]

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold text-foreground">Portfolio</h1>
          <p className="mt-2 text-sm text-muted-foreground">Every community you can open, for the last 30 days.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/dashboard/properties" className="console-action">Manage communities</Link>
          <Link href="/dashboard/properties/new" className="console-action console-action-primary"><Plus size={16} aria-hidden="true" />Add community</Link>
        </div>
      </header>

      {error && (
        <div role="alert" className="console-error">
          {error} <button type="button" className="ml-2 underline" onClick={() => { setError(''); void load() }}>Try again</button>
        </div>
      )}

      <dl className="workspace-stat-grid">
        {[
          ['Communities', rows ? rows.length.toLocaleString() : '…', rows ? `${totals.reporting} with marketing data` : ''],
          ['New leads', rows ? (rows.every(row => row.leads !== null) ? totals.leads.toLocaleString() : '—') : '…', 'Last 30 days'],
          ['Ad spend', rows ? (totals.reporting ? currency.format(totals.spend) : '—') : '…', rows ? `Across ${totals.reporting} communities` : ''],
          ['Cost per lead', rows ? (totals.cpl === null ? '—' : currency.format(totals.cpl)) : '…', 'Communities with marketing data'],
        ].map(([label, value, note]) => (
          <div key={label} className="workspace-stat"><dt>{label}</dt><dd>{value}</dd><p className="mt-1 text-sm">{note}</p></div>
        ))}
      </dl>

      <section className="console-panel">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Filter communities">
            {filters.map(([id, label, count]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
                className={`rounded-full border px-3 py-1.5 text-sm ${filter === id ? 'border-transparent bg-accent font-medium text-accent-foreground' : 'border-border text-muted-foreground hover:bg-muted'}`}>
                {label}{count !== null && <span className="ml-1.5 tabular-nums opacity-80">{count}</span>}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2 text-muted-foreground">
            <Search size={15} aria-hidden="true" />
            <input type="search" aria-label="Search communities" placeholder="Search communities" value={query}
              onChange={(event) => setQuery(event.target.value)} className="w-48 bg-transparent text-foreground outline-none" />
          </label>
        </div>
        <div className="overflow-x-auto">
          <table className="console-table">
            <thead>
              <tr>
                {header('name', 'Community', false)}
                {header('leads', 'New leads')}
                {header('change', 'vs prior 30 days')}
                {header('spend', 'Ad spend')}
                {header('cpl', 'Cost per lead')}
                {header('ai', 'Assistant usage')}
              </tr>
            </thead>
            <tbody>
              {!rows && !error && <tr><td colSpan={6} role="status">Loading communities…</td></tr>}
              {rows && visible.length === 0 && <tr><td colSpan={6}>No communities match this view.</td></tr>}
              {visible.map((row) => {
                const delta = change(row), cpl = costPerLead(row)
                return (
                  <tr key={row.id}>
                    <td>
                      <button type="button" onClick={() => open(row.id)} className="text-left font-semibold text-foreground hover:underline">
                        {row.name}
                      </button>
                      <span className="block text-sm text-muted-foreground">
                        {row.city ?? 'No city set'}{row.id === currentProperty.id && ' · currently open'}
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{row.leads === null ? '—' : row.leads.toLocaleString()}</td>
                    <td className={`text-right tabular-nums ${delta === null || delta === 0 ? '' : delta > 0 ? '!text-success' : '!text-destructive'}`}>
                      {delta === null ? '—' : delta === 0 ? 'No change' : `${delta > 0 ? '+' : '−'}${Math.abs(delta).toLocaleString()}`}
                    </td>
                    <td className="text-right tabular-nums">{row.spend === null ? <span title="No marketing results were found for this period.">No data</span> : currency.format(row.spend)}</td>
                    <td className="text-right tabular-nums">{cpl === null ? '—' : currency.format(cpl)}</td>
                    <td className="text-right tabular-nums">
                      {row.aiTokens === null ? '—' : row.aiReplies ? <>{row.aiTokens.toLocaleString()} tokens<span className="block text-sm text-muted-foreground">{row.aiReplies.toLocaleString()} {row.aiReplies === 1 ? 'reply' : 'replies'}{tokenRate !== null && ` · about ${cents.format((row.aiTokens / 1_000_000) * tokenRate)}`}</span></> : 'None'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
