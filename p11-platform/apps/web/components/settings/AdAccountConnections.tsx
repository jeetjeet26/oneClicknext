'use client'
import { accountCoverage, displayAccountId, nextImportCheck, type recentImportIssues } from '@/utils/analytics/import-status'
import { formatWhen } from '@/utils/format/display'
import type { BiReport } from '@/utils/analytics/report-data'
import { confirmAction } from '@/components/ui/AppDialogs'

import { useEffect, useState } from 'react'
import Link from 'next/link'

type Platform = 'google_ads' | 'meta_ads' | 'ga4'
const platforms = [
  { id: 'google_ads', label: 'Google Ads', endpoint: '/api/integrations/google-ads/accounts' },
  { id: 'meta_ads', label: 'Meta Ads', endpoint: '/api/integrations/meta-ads/accounts' },
  { id: 'ga4', label: 'Google Analytics 4', endpoint: '/api/integrations/ga4/accounts' },
] as const

type AdConnection = {
  id: string
  property_id: string
  platform: string
  account_id: string
  account_name: string | null
  is_active: boolean | null
  last_imported_at: string | null
  last_synced_at: string | null
  last_sync_status: string | null
  campaign_scope?: string
}
function connectionName(connection: AdConnection) {
  return connection.account_name || displayAccountId(connection.platform, connection.account_id)
}

type ConnectionList = { connections: AdConnection[]; canManage: boolean; canLink: boolean }
type Account = { id: string; name: string }
type GoogleAccount = { customer_id: string; descriptive_name: string; linked: boolean }
type MetaAccount = Account & { linked: boolean }
type DiscoveryResponse = {
  accounts?: (GoogleAccount | MetaAccount)[]
  mcc_id?: string
  configured?: boolean
  error?: string
}
type Candidates = { accounts: Account[]; managerId?: string }

async function loadConnections(propertyId: string, signal: AbortSignal): Promise<ConnectionList> {
  const query = new URLSearchParams({ property_id: propertyId })
  const response = await fetch(`/api/integrations/ad-connections?${query}`, { signal, cache: 'no-store' })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Could not load advertising connections.')
  if (!Array.isArray(data.connections) || data.connections.some((row: AdConnection | null) => row?.property_id !== propertyId)) {
    throw new Error('Could not confirm advertising connections for this community.')
  }
  return data
}

async function discoverAccounts(endpoint: string, signal: AbortSignal): Promise<Candidates> {
  const response = await fetch(endpoint, { signal, cache: 'no-store' })
  const data: DiscoveryResponse = await response.json()
  if (!response.ok || data.configured !== true || !Array.isArray(data.accounts)) {
    throw new Error(data.error || 'Could not load available ad accounts.')
  }
  return {
    accounts: data.accounts.filter(account => !account.linked).map(account => 'customer_id' in account
      ? { id: account.customer_id, name: account.descriptive_name }
      : { id: account.id, name: account.name }),
    managerId: data.mcc_id,
  }
}

const outlineButton = 'rounded-lg border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50'

function AccountPicker({ endpoint, label, propertyName, onClose, onLink }: {
  endpoint: string
  label: string
  propertyName: string
  onClose: () => void
  onLink: (account: Account, managerId?: string) => Promise<void>
}) {
  const [load, setLoad] = useState<{ candidates?: Candidates; error?: string }>({})
  const [attempt, setAttempt] = useState(0)
  const [search, setSearch] = useState('')
  const [account, setAccount] = useState<Account | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void discoverAccounts(endpoint, controller.signal).then(candidates => {
      if (!controller.signal.aborted) setLoad({ candidates })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoad({ error: error instanceof Error ? error.message : 'Could not load available ad accounts.' })
    })
    return () => controller.abort()
  }, [endpoint, attempt])

  async function saveLink() {
    if (!account || saving) return
    setSaving(true)
    setSaveError(null)
    try {
      await onLink(account, load.candidates?.managerId)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not link the ad account.')
    } finally {
      setSaving(false)
    }
  }

  const filter = search.trim().toLowerCase()
  const accounts = load.candidates?.accounts.filter(candidate =>
    candidate.name.toLowerCase().includes(filter) || candidate.id.includes(filter),
  ) ?? []

  return <div className="space-y-3 rounded-lg border bg-muted/30 p-4" aria-label={`${label} account picker`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="font-medium">Link {label} to {propertyName}</h4>
      <button type="button" className={outlineButton} disabled={saving} onClick={onClose}>Cancel</button>
    </div>
    <p className="text-sm text-muted-foreground">Choose {endpoint.includes('/ga4/') ? 'an Analytics property' : 'an ad account'} dedicated to {propertyName}. All its {endpoint.includes('/ga4/') ? 'traffic channels' : 'campaigns'} will be imported.</p>
    {load.error ? <>
      <p role="alert" className="text-sm text-red-700">{load.error}</p>
      <div className="flex flex-wrap items-center gap-3">
        {endpoint !== '/api/integrations/meta-ads/accounts' && (
          <Link href="/dashboard/settings/advertising" className="text-sm underline">Open Agency advertising settings</Link>
        )}
        <button type="button" className={outlineButton} onClick={() => { setLoad({}); setAttempt(value => value + 1) }}>Retry loading accounts</button>
      </div>
    </> : !load.candidates ? <p role="status" className="text-sm">Loading available accounts…</p> : <>
      <label className="block text-sm">
        Search available accounts
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} disabled={saving} className="mt-1 block w-full rounded-lg border bg-background px-3 py-2" />
      </label>
      {accounts.length ? <ul className="max-h-64 space-y-2 overflow-y-auto" aria-label={endpoint.includes('/ga4/') ? 'Available Analytics properties' : 'Available ad accounts'}>
        {accounts.map(candidate => <li key={candidate.id}>
          <button type="button" aria-pressed={account?.id === candidate.id} disabled={saving} onClick={() => setAccount(candidate)} className={`w-full rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted ${account?.id === candidate.id ? 'border-indigo-500 bg-indigo-500/10' : 'bg-background'}`}>
            <span className="font-medium">{candidate.name}</span> <span className="text-muted-foreground">{candidate.id}</span>
          </button>
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">{filter ? 'No accounts match your search.' : 'No unlinked accounts are available.'}</p>}
      {account && <p className="text-sm">Selected account: <strong>{account.name}</strong></p>}
      {saveError && <p role="alert" className="text-sm text-red-700">{saveError}</p>}
      <button type="button" className={outlineButton} disabled={!account || saving} onClick={() => void saveLink()}>{saving ? 'Linking…' : 'Confirm link'}</button>
    </>}
  </div>
}

function GoogleAgencyStatus() {
  const [status, setStatus] = useState('Checking saved agency connections…')
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/integrations/google-ads/agency', { signal: controller.signal, cache:'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error()
        const {authorized, authorizedAt, legacyConfigured, analyticsAuthorizedAt, analyticsUnavailable} = await response.json()
        if (!controller.signal.aborted) setStatus((authorized
          ? 'Google Ads authorization saved' + (authorizedAt ? ' · ' + formatWhen(authorizedAt) : '')
          : legacyConfigured ? 'Google Ads uses the agency account' : 'Google Ads needs agency authorization') +
          ' · ' + (analyticsAuthorizedAt ? 'Analytics authorization saved ' + formatWhen(analyticsAuthorizedAt)
            : analyticsUnavailable ? 'Analytics setup unavailable' : 'Analytics needs agency authorization'))
      }).catch(() => {
        if (!controller.signal.aborted) setStatus('Google Ads authorization status unavailable')
      })
    return () => controller.abort()
  }, [])
  return <p><span role="status">{status}</span> · <Link href="/dashboard/settings/advertising" className="underline">Review authorization</Link></p>
}

function OperatorHandoff({ propertyId, propertyName, provider, recovery = false }: {
  propertyId: string; propertyName: string; provider: string; recovery?: boolean
}) {
  const [result, setResult] = useState<'copied' | 'manual'>()
  const request = 'Please ' + (recovery ? 'review authorization for ' : 'link ') + provider + ' for ' + propertyName +
    ' in P11 Console. ' + (typeof window === 'undefined' ? '' : window.location.origin) +
    '/dashboard/pipelines?propertyId=' + encodeURIComponent(propertyId) + '#connections'
  return <div className="mt-2 text-sm">
    <button className={outlineButton} onClick={async () => {
      try { await navigator.clipboard.writeText(request); setResult('copied') }
      catch { setResult('manual') }
    }} type="button">Copy request for a platform operator</button>
    {result === 'copied' && <p role="status">Copied. Share this request with your operator. Nothing was sent.</p>}
    {result === 'manual' && <textarea className="mt-2 block w-full rounded border p-2" aria-label="Setup request" readOnly value={request} onFocus={event => event.target.select()} />}
  </div>
}

export function AdAccountConnections({ propertyId, propertyName, onChanged, coverage, issues }: {
  issues?: ReturnType<typeof recentImportIssues>
  propertyId: string
  propertyName: string
  onChanged?: () => void
  coverage?: BiReport['coverage']
}) {
  const [nextCheck, setNextCheck] = useState(nextImportCheck)
  const [updating, setUpdating] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    const timer = window.setInterval(() => setNextCheck(nextImportCheck()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [load, setLoad] = useState<{ list?: ConnectionList; error?: string }>({})
  const [revision, setRevision] = useState(0)
  const [picker, setPicker] = useState<Platform | null>(null)
  const [unlinking, setUnlinking] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void loadConnections(propertyId, controller.signal).then(list => {
      if (!controller.signal.aborted) setLoad({ list })
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoad({ error: error instanceof Error ? error.message : 'Could not load advertising connections.' })
    })
    return () => controller.abort()
  }, [propertyId, revision])

  function reload() {
    setPicker(null)
    setActionError(null)
    setLoad({})
    setRevision(value => value + 1)
  }

  async function link(platform: Platform, account: Account, managerId?: string) {
    const response = await fetch('/api/integrations/ad-connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        property_id: propertyId, platform, account_id: account.id, account_name: account.name,
        manager_account_id: platform === 'google_ads' ? managerId : undefined,
      }),
    })
    if (!response.ok) {
      const data = await response.json()
      throw new Error(data.error || 'Could not link the ad account.')
    }
    setNotice(account.name + ' linked. It will be included in scheduled import checks.')
    reload()
    onChanged?.()
  }

  async function updateActive(connection: AdConnection) {
    const active = connection.is_active !== true
    const action = active ? 'Resume imports' : 'Pause imports'
    if (!(await confirmAction(action + ' for ' + connectionName(connection) + ' at ' + propertyName + '? ' +
      (active ? 'The next scheduled check will include this account.' : 'This keeps the account linked and preserves saved records.'), action))) return
    setUpdating(connection.id)
    setNotice('')
    setActionError(null)
    try {
      const response = await fetch('/api/integrations/ad-connections', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: connection.id, expectedPropertyId: propertyId, is_active: active }),
      })
      const result = await response.json()
      if (!response.ok || result.connection?.property_id !== propertyId || result.connection.id !== connection.id ||
          result.connection.is_active !== active) throw new Error(result.error || 'Refresh to confirm this account’s import status.')
      setNotice(connectionName(connection) + (active ? ' resumed.' : ' paused.'))
      reload()
      onChanged?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Refresh to confirm whether the change was saved.')
    } finally { setUpdating(null) }
  }

  async function unlink(connection: AdConnection) {
    if (!(await confirmAction(`Unlink ${connectionName(connection)} from ${propertyName}?`, 'Unlink'))) return
    setUnlinking(connection.id)
    setActionError(null)
    try {
      const query = new URLSearchParams({ id: connection.id, property_id: propertyId })
      const response = await fetch(`/api/integrations/ad-connections?${query}`, { method: 'DELETE' })
      if (!response.ok) {
        const data = await response.json()
        throw new Error(data.error || 'Could not unlink the ad account.')
      }
      setNotice(connectionName(connection) + ' unlinked.')
      reload()
      onChanged?.()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not unlink the ad account.')
    } finally {
      setUnlinking(null)
    }
  }

  const { list, error } = load
  const editing = !!updating || !!unlinking || !!picker
  return <section aria-label={`Advertising connections for ${propertyName}`} className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">Advertising connections for {propertyName}</h3>
      <button type="button" onClick={reload} disabled={!list && !error || editing} className={outlineButton} aria-label="Refresh connections">Refresh</button>
    </div>
    {list && <div className="space-y-1 text-sm text-muted-foreground">
      {list.canLink ? <GoogleAgencyStatus/> : <p>Only a platform operator can link accounts. {list.canManage ? 'You can import from linked accounts and pause or resume them.' : 'An administrator or manager can request imports.'}</p>}
      <p>Meta authorization is managed by a platform operator.</p>
      <p>Linked accounts use the last recorded status. Loading this page does not test provider access.</p>
      <p>Next scheduled check for active accounts · {nextCheck.toLocaleString(undefined, {dateStyle:'medium',timeStyle:'short'})} local time. Imports can finish later.</p>
    </div>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {error && <p role="alert"  className="text-sm text-red-700">{error}</p>}
    {actionError && <p role="alert" className="text-sm text-red-700">{actionError}</p>}
    {!list && !error && <p role="status" className="text-sm">Loading saved connections…</p>}
    {list && platforms.map(platform => {
      const connections = list.connections.filter(connection => connection.platform === platform.id)
      const issue = issues?.find(item => item.channel === platform.id)
      return <div key={platform.id} className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-medium">{platform.label}</h4>
          {list.canLink && !connections.length && picker !== platform.id && <button type="button" className={outlineButton} disabled={editing} onClick={() => setPicker(platform.id)}>Link {platform.label} {platform.id === 'ga4' ? 'property' : 'account'}</button>}
        </div>
        {issue && <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
          <strong>{platform.label} import {issue.partial ? 'partly completed' : 'failed'} · {formatWhen(issue.createdAt)}</strong>
          {issue.reauthorize && <p className="my-1">
            The last import requested new {platform.label} authorization. After reconnecting, the next scheduled check can recover up to 30 days. Check saved days afterward.{' '}
            {list.canLink ? <Link href="/dashboard/settings/advertising" className="underline">Review agency authorization</Link>
              : 'Ask a platform operator to review the agency connection.'}
          </p>}
          {!list.canLink && <OperatorHandoff provider={platform.label} propertyId={propertyId} propertyName={propertyName} recovery />}
          <a href="#import-history" className="block underline">Check the affected accounts in import history</a>
        </div>}
        {connections.length ? <ul className="space-y-2">
          {connections.map(connection => {
            const accountId = displayAccountId(connection.platform, connection.account_id)
            const observation = coverage && accountCoverage(coverage.accounts, connection.platform, connection.account_id)
            return <li key={connection.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-3 text-sm">
            <div>
              <p className="font-medium">{connection.account_name || `Account ${accountId}`}</p>
              <p>{accountId} · {connection.is_active === true ? 'Active' : connection.is_active === false ? 'Paused' : 'Status unknown'} · {connection.campaign_scope || 'Campaign scope unavailable'}</p>
              <p className="text-muted-foreground">Last successful sync · {connection.last_synced_at ? formatWhen(connection.last_synced_at) : connection.last_imported_at ? formatWhen(connection.last_imported_at) : 'None recorded'}</p>
              {coverage && platform.id !== 'ga4' && <p className="mt-1">{observation?.days ?? 0}/{coverage.requestedDays} days with saved rows{observation?.lastDate && ' · Latest ' + observation.lastDate}</p>}
              {connection.last_sync_status && <p>Last reported status · {connection.last_sync_status}</p>}
            </div>
            {list.canManage && <div className="flex flex-wrap gap-2">
              <button type="button" className={outlineButton} disabled={editing} onClick={() => void updateActive(connection)}>
                {updating===connection.id ? 'Updating…' : connection.is_active ? 'Pause imports' : 'Resume imports'}
              </button>
              <button type="button" className={outlineButton} disabled={editing} onClick={() => void unlink(connection)}>{unlinking === connection.id ? 'Unlinking…' : 'Unlink'}</button></div>}
          </li>})}
        </ul> : picker !== platform.id && <p className="text-sm text-muted-foreground">No {platform.label} {platform.id === 'ga4' ? 'property' : 'account'} is linked to this community.</p>}
        {!list.canLink && !connections.length && <OperatorHandoff provider={platform.label} propertyId={propertyId} propertyName={propertyName} />}
        {picker === platform.id && list.canLink && <AccountPicker
          endpoint={platform.endpoint} label={platform.label} propertyName={propertyName}
          onClose={() => setPicker(null)} onLink={(account, managerId) => link(platform.id, account, managerId)}
        />}
      </div>
    })}
  </section>
}
