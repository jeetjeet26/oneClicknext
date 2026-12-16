'use client'

import Link from 'next/link'
import { Suspense, useEffect, useState, type FormEvent } from 'react'
import { useSearchParams } from 'next/navigation'

const endpoint = '/api/integrations/google-ads/agency'
const inputClass = 'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm'
const buttonClass = 'rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50'

type Setup = {
  googleProjectNumber: string | null
  analyticsAuthorizedAt: string | null
  analyticsUnavailable: boolean
  appConfigured: boolean
  authorized: boolean
  legacyConfigured: boolean
  managerId: string | null
  callbackUrl: string
  revision: number
}

const callbackMessages: Record<string, string> = {
  connected: 'Google Ads is authorized. You can now link advertisers in Data imports.',
  manager: 'Google did not confirm access to that manager. Check the manager ID and choose a Google account with access.',
  declined: 'Google Ads authorization was declined. You can try again here.',
  invalid: 'This authorization request expired or was already used. Start a new one here.',
  changed: 'The Google Ads configuration changed during authorization. Start a new authorization.',
  scope: 'Google did not grant ongoing Google Ads access. Try again and approve Google Ads access.',
  failed: 'Google Ads authorization could not be completed. Check the Google Cloud app and the manager account access, then try again.',
}

const analyticsMessages: Record<string, string> = {
  connected: 'Google Analytics is connected. Link a property in Data imports.',
  empty: 'Google returned no Analytics properties. Choose an account that can view the properties you manage.',
  admin_disabled: 'Google reports that the Analytics Admin API is disabled. Enable it in the project below, wait a few minutes, then authorize Analytics again.',
  denied: 'Google refused access to the Analytics property list. Check the account’s Analytics permissions and your organization’s Google app restrictions.',
  quota: 'Google temporarily limited Analytics requests. Wait a few minutes before trying again.',
  timeout: 'Google Analytics verification timed out. Try again in a few minutes.',
  exchange: 'P11 could not exchange the Google sign-in code. Start a new Analytics authorization. If this repeats, check the Google app credentials and redirect URI.',
  discovery: 'P11 could not read the Analytics property list. Check the Admin API in the Google Cloud project below.',
  save: 'Google confirmed access, but P11 could not save the connection. Ask a platform operator to check credential storage.',
  declined: 'Google did not grant Analytics access. Choose an account and allow read-only Analytics access to connect.',
  invalid: 'The Analytics request expired or could not be matched to this browser. Start again from this page.',
  changed: 'The Google app or the authorization request changed. Refresh this page and start again.',
  scope: 'Google did not grant ongoing read-only Analytics access. Allow Analytics access when prompted.',
  failed: 'P11 could not complete Analytics authorization. Check the Google Cloud project and account permissions below.',
}

async function requestSetup<T>(options: RequestInit = {}): Promise<T> {
  const response = await fetch(endpoint, { cache: 'no-store', ...options })
  const result = await response.json()
  if (response.status === 403) throw new Error('Only a platform operator can authorize shared providers.')
  if (!response.ok) throw new Error(result.error || 'Google Ads setup could not be loaded.')
  return result
}

function AgencyAdvertisingPanel() {
  const params = useSearchParams()
  const callback = params.get('googleAds')
  const analytics = params.get('analytics')
  const [verification, setVerification] = useState('')
  const [restricted, setRestricted] = useState(false)
  const [setup, setSetup] = useState<Setup>()
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    requestSetup<Setup>({ signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setSetup(data)
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) {
        setRestricted(failure.message.startsWith('Only a platform operator'))
        setError(failure.message)
      }
    })
    return () => controller.abort()
  }, [attempt])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!setup || busy) return
    const form = event.currentTarget
    const values = new FormData(form)
    setBusy(true)
    setError('')
    try {
      await requestSetup({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'configure', revision: setup.revision,
          app: { clientId: values.get('clientId'), clientSecret: values.get('clientSecret'), managerId: values.get('managerId') },
        }),
      })
      form.reset()
      setEditing(false)
      setSetup(await requestSetup<Setup>())
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the Google app.')
    } finally {
      setBusy(false)
    }
  }

  async function verifyManager() {
    setBusy(true)
    setVerification('')
    try {
      const response = await fetch('/api/integrations/google-ads/accounts', { cache: 'no-store' })
      const data = await response.json()
      if (!response.ok || !data.configured || !Array.isArray(data.accounts)) throw Error()
      setVerification('Google Ads responded. Available advertisers · ' + data.accounts.length + '. Check the latest import for each community.')
    } catch {
      setVerification('Could not verify access. Reauthorize the agency manager, then check access again.')
    } finally {
      setBusy(false)
    }
  }

  async function authorize(provider: 'ads' | 'analytics' = 'ads') {
    setBusy(true)
    setError('')
    try {
      const { authorizationUrl } = await requestSetup<{ authorizationUrl: string }>({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: provider === 'analytics' ? 'authorizeAnalytics' : 'authorize' }),
      })
      window.location.assign(authorizationUrl)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not start Google Ads authorization.')
      setBusy(false)
    }
  }

  const message = callback && Object.hasOwn(callbackMessages, callback) ? callbackMessages[callback] : undefined
  if (restricted) return <section className="mx-auto max-w-4xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Agency advertising</h1>
    <p>{error} Open Data imports to check this community’s accounts or copy a setup request for your operator.</p>
    <Link href="/dashboard/pipelines#connections" className="underline">Open Data imports</Link>
  </section>
  return (
    <div className="mx-auto max-w-4xl space-y-5 p-4 sm:p-6">
      <h1 className="text-2xl font-semibold">Agency advertising</h1>
      <section aria-labelledby="agency-google-ads" className="space-y-4 rounded-xl border border-border bg-card p-5">
        <h2 id="agency-google-ads" className="text-xl font-semibold">Google Ads</h2>
        <p className="text-sm text-muted-foreground">
          Authorize the agency manager once. In Data imports, link each community to its dedicated advertiser account.
        </p>
        {message && <p role={callback === 'connected' ? 'status' : 'alert'} className="text-sm">{message}</p>}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {!setup && !error && <p role="status" className="text-sm">Loading Google Ads setup…</p>}
        {!setup && error && <button type="button" className={buttonClass} onClick={() => {
          setError('')
          setAttempt(value => value + 1)
        }}>Retry</button>}
        {setup && <>
          {setup.authorized ? (
            <p className="text-sm font-medium">Saved Google Ads manager {setup.managerId}. Check access to confirm Google still accepts this connection.</p>
          ) : setup.appConfigured ? (
            <p className="text-sm">Manager {setup.managerId} is ready to authorize.</p>
          ) : setup.legacyConfigured ? (
            <p className="text-sm">Using the server connection for manager {setup.managerId}.</p>
          ) : null}
          {!setup.authorized && (!setup.appConfigured || editing) && (
            <form className="max-w-xl space-y-3" onSubmit={save}>
              <p className="text-sm text-muted-foreground">
                Use a Web application OAuth client from a Google Cloud project with access to production Google Ads accounts. Register this redirect URI in that client.
              </p>
              <label className="block space-y-1 text-sm">Authorized redirect URI
                <input className={inputClass} readOnly value={setup.callbackUrl} onFocus={event => event.currentTarget.select()} />
              </label>
              <label className="block space-y-1 text-sm">Google OAuth client ID
                <input name="clientId" className={inputClass} required autoComplete="off" />
              </label>
              <label className="block space-y-1 text-sm">Google OAuth client secret
                <input name="clientSecret" className={inputClass} type="password" required autoComplete="off" />
              </label>
              <label className="block space-y-1 text-sm">Google Ads manager ID
                <input name="managerId" className={inputClass} required defaultValue={setup.managerId ?? ''} placeholder="123-456-7890" />
              </label>
              <button type="submit" className={buttonClass} disabled={busy}>Save Google app</button>
            </form>
          )}
          {(setup.authorized || setup.legacyConfigured) && <div className="space-y-2">
            <button type="button" disabled={busy} onClick={() => void verifyManager()} className="text-sm underline">Check Google Ads access</button>
            {verification && <p role="status" className="text-sm">{verification}</p>}
            <p className="text-sm text-muted-foreground">If authorization expired, reconnect once for all linked communities. Active accounts resume on the next scheduled check with up to 30 days of catch-up. Check the dates saved for each community to identify remaining gaps.</p>
          </div>}
          {setup.appConfigured && !editing && <div className="flex flex-wrap items-center gap-4">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void authorize()}>
              {setup.authorized ? 'Reauthorize Google Ads' : 'Authorize Google Ads'}
            </button>
            {!setup.authorized && <button type="button" className="text-sm underline" onClick={() => setEditing(true)} disabled={busy}>Edit Google app</button>}
            {setup.authorized && <Link className="text-sm underline" href="/dashboard/pipelines#connections">Link a community account</Link>}
          </div>}
        </>}
      </section>
      {setup && <section id="analytics" aria-labelledby="agency-ga4" className="space-y-4 rounded-xl border border-border bg-card p-5">
        <h2 id="agency-ga4" className="text-xl font-semibold">Google Analytics 4</h2>
        <p className="text-sm">Connect an account with access to your GA4 properties. Analytics uses separate read-only access for website traffic. Your Google Ads connection stays in place.</p>
        {analytics && <p role={analytics === 'connected' && setup.analyticsAuthorizedAt ? 'status' : 'alert'} className="text-sm">
          {analytics === 'connected' && !setup.analyticsAuthorizedAt
            ? 'P11 could not confirm a saved Analytics connection. Refresh to check its status.'
            : Object.hasOwn(analyticsMessages, analytics) ? analyticsMessages[analytics] : analyticsMessages.failed}
        </p>}
        {setup.appConfigured && <p className="text-sm text-muted-foreground">
          The Google Cloud project for this app{setup.googleProjectNumber && <> (<strong>{setup.googleProjectNumber}</strong>)</>} needs the{' '}
          <a className="underline" href={'https://console.cloud.google.com/apis/library/analyticsadmin.googleapis.com' + (setup.googleProjectNumber ? '?project=' + setup.googleProjectNumber : '')} target="_blank" rel="noopener noreferrer">Analytics Admin API</a> to list properties and the{' '}
          <a className="underline" href={'https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com' + (setup.googleProjectNumber ? '?project=' + setup.googleProjectNumber : '')} target="_blank" rel="noopener noreferrer">Analytics Data API</a> to read reports.
        </p>}
        {!setup.appConfigured ? <p>Save the agency Google app above first.</p> : <>
          {setup.analyticsUnavailable && <p role="alert">The saved Analytics status is unavailable. Refresh this page before reconnecting.</p>}
          {setup.analyticsAuthorizedAt && <p className="text-sm">Saved authorization · {new Date(setup.analyticsAuthorizedAt).toLocaleString()}. Reconnecting updates all linked Analytics properties.</p>}
          <div className="flex flex-wrap items-center gap-4">
            <button type="button" className={buttonClass} disabled={busy || setup.analyticsUnavailable} onClick={() => void authorize('analytics')}>
              {setup.analyticsAuthorizedAt ? 'Reauthorize Google Analytics' : 'Authorize Google Analytics'}
            </button>
            {setup.analyticsAuthorizedAt && <Link className="text-sm underline" href="/dashboard/pipelines#connections">Link an Analytics property</Link>}
          </div>
        </>}
      </section>}
    </div>
  )
}

export default function AgencyAdvertisingPage() {
  return <Suspense fallback={<p role="status" className="p-6">Loading agency advertising…</p>}>
    <AgencyAdvertisingPanel />
  </Suspense>
}
