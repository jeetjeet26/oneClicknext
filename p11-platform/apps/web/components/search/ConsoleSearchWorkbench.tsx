'use client'
import { saveSearchDecision, SearchRequestError } from '@/utils/search/recovery'
import { formatWhen, humanize } from '@/utils/format/display'
import { useCallback, useEffect, useRef, useState } from 'react'
type Item = { key: string; id: string; kind: string; title: string; sourceHash: string }
type Source = {
  name?: string
  title?: string
  email?: string | null
  phone?: string | null
  status?: string | null
  publication?: string
  content?: string
  messages?: Array<{ id: string; role: string; content: string | null; created_at: string | null }>
  lead?: { first_name?: string; last_name?: string; email?: string } | null
}
type SourceItem = Item & { source: Source }
type Result = {
  id: string
  propertyId: string
  actorId: string
  status: string
  count?: number
  atLeast?: number
  reason?: string
  searchId?: string
  key?: string
  current?: boolean
  available?: boolean
  url?: string
}
type Command = {
  id: string
  input: { operation: string; query?: string; filter?: string }
  result: Result
  created_at: string
}
type Page<T> = {
  actorId: string
  complete: true
  items: T[]
  total: number
  offset: number
  hash: string
  search?: { id: string; input: { query: string; filter: string }; createdAt: string }
}
type HistoryItem = { id: string; input: Command['input']; status: string; createdAt: string }
const button = 'rounded-lg border px-3 py-2 text-sm disabled:opacity-40',
  field = 'mt-1 block w-full rounded-lg border bg-background p-2',
  labels: Record<string, string> = {
    lead: 'Lead',
    property: 'Property',
    material: 'Knowledge source',
    document: 'Stored knowledge text',
    conversation: 'Conversation',
  }
export function ConsoleSearchWorkbench({
  propertyId,
  onQuery,
  shortcuts,
}: {
  propertyId: string
  onQuery?: (value: string) => void
  shortcuts?: React.ReactNode
}) {
  const [query, setQuery] = useState(''),
    [filter, setFilter] = useState('all'),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [actor, setActor] = useState(''),
    [pending, setPending] = useState<string | null>(null),
    [history, setHistory] = useState<Page<HistoryItem> | null>(null),
    [results, setResults] = useState<Page<Item> | null>(null),
    [command, setCommand] = useState<Command | null>(null),
    [source, setSource] = useState<SourceItem | null>(null),
    [messagePage, setMessagePage] = useState(0)
  const actorRef = useRef(''),
    active = useRef(false),
    life = useRef<AbortController | null>(null),
    storage = useRef('')
  const request = useCallback(
    async (input: Record<string, unknown>, method: 'GET' | 'POST' = 'GET') => {
      const response = await fetch(
        '/api/search' +
          (method === 'GET'
            ? '?' +
              new URLSearchParams(
                Object.entries({ propertyId, ...input })
                  .filter(([, v]) => v !== undefined)
                  .map(([k, v]) => [k, String(v)]),
              )
            : ''),
        {
          method,
          cache: 'no-store',
          signal: AbortSignal.any([life.current!.signal, AbortSignal.timeout(20000)]),
          ...(method === 'POST'
            ? {
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ propertyId, expectedActorId: actorRef.current, ...input }),
              }
            : {}),
        },
      )
      const data = await response.json()
      if (!response.ok) throw new SearchRequestError(data.error || 'Search could not be confirmed. Check its saved request.', response.status)
      return data
    },
    [propertyId],
  )
  const loadHistory = useCallback(
    async (offset = 0, hash?: string) => {
      const page = await request({ kind: 'history', offset, hash })
      if (!active.current) return
      if (page.complete !== true) throw new Error('Complete search history unavailable.')
      actorRef.current = page.actorId
      setActor(page.actorId)
      storage.current = `p11.search.v1:${page.actorId}:${propertyId}`
      setHistory(page)
      const value = sessionStorage.getItem(storage.current)
      setPending(value && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : null)
    },
    [request, propertyId],
  )
  // The first read discovers the current actor. Later decisions retain that actor until remount.
  useEffect(() => {
    active.current = true
    life.current = new AbortController()
    void loadHistory()
      .catch((e) => {
        if (active.current) setError(e instanceof Error ? e.message : 'Search unavailable.')
      })
      .finally(() => {
        if (active.current) setBusy(false)
      })
    return () => {
      active.current = false
      life.current?.abort()
    }
  }, [propertyId, loadHistory])
  async function work(fn: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await fn()
    } catch (e) {
      if (active.current) setError(e instanceof Error ? e.message : 'Search could not be confirmed.')
    } finally {
      if (active.current) setBusy(false)
    }
  }
  async function loadResults(id: string, offset = 0, hash?: string) {
    const page = await request({ kind: 'results', id, offset, hash })
    if (active.current) {
      if (page.complete !== true) throw new Error('Complete search results unavailable.')
      setResults(page)
    }
  }
  function settle() {
    sessionStorage.removeItem(storage.current)
    setPending(null)
  }
  async function inspect(id: string, recovery = false) {
    const data = await request({ kind: 'command', id })
    if (!active.current) return
    const saved: Command = data.command
    if (!saved || saved.id !== id || saved.result.actorId !== actorRef.current || saved.result.propertyId !== propertyId)
      throw new Error('This search belongs to another account or community. Reload to refresh access.')
    if (recovery) settle()
    setCommand(saved)
    setSource(data.source)
    setMessagePage(0)
    if (saved.result.status === 'searched') await loadResults(id)
    else if (saved.input.operation === 'search' || saved.result.status === 'cancelled') setResults(null)
    if (recovery) {
      setNotice('Saved search request recovered.')
      await loadHistory()
    }
  }
  async function decide(input: Record<string, unknown>, existingId?: string) {
    const id = existingId || crypto.randomUUID()
    sessionStorage.setItem(storage.current, id)
    setPending(id)
    const result = await saveSearchDecision<Result>(
      () => request({ id, ...input }, 'POST'),
      () => inspect(id, true),
      () => { if (active.current) settle() },
      !!existingId,
    )
    if (!result || !active.current) return
    await inspect(id)
    if (!active.current) return
    await loadHistory()
    if (result.status === 'narrow_query')
      setNotice(result.reason || 'More than 2,000 records match. Narrow the query or choose a search type.')
    else if (result.status === 'cancelled') setNotice('Unused search request closed.')
    else if (result.status === 'searched') setNotice('Exact search results saved.')
    if (input.operation === 'navigate' && result.url && active.current) navigate(result.url)
  }
  function navigate(url: string) {
    if (!/^\/dashboard(?:\/|\?|$)/.test(url)) throw new Error('The saved destination is unavailable.')
    const target = new URL(url, window.location.origin)
    if (
      target.origin !== window.location.origin ||
      (target.searchParams.has('propertyId') && target.searchParams.get('propertyId') !== propertyId)
    )
      throw new Error('This destination belongs to a different community.')
    target.searchParams.set('propertyId', propertyId)
    window.location.assign(target.pathname + target.search + target.hash)
  }
  const locked = busy || !!pending || !actor
  const pages = (page: Page<unknown>, load: (offset: number, hash: string) => Promise<void>, name: string) => (
    <div className="flex flex-wrap items-center gap-3">
      <button
        className={button}
        disabled={busy || page.offset === 0}
        onClick={() => void work(() => load(Math.max(0, page.offset - 20), page.hash))}
      >
        Previous {name}
      </button>
      <span className="text-sm">
        {page.total ? page.offset + 1 : 0}–{Math.min(page.offset + 20, page.total)} of {page.total}
      </span>
      <button
        className={button}
        disabled={busy || page.offset + 20 >= page.total}
        onClick={() => void work(() => load(page.offset + 20, page.hash))}
      >
        Next {name}
      </button>
    </div>
  )
  return (
    <section aria-label="Recorded console search" className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Find contacts, conversations, community names and saved knowledge by exact text. Page shortcuts appear as
        you type.
      </p>
      <p className="text-xs text-muted-foreground">Search history is private to your account.</p>
      {error && (
        <div role="alert" className="rounded border border-red-300 p-3 text-sm">
          <p>{error}</p>
          <button className={button} disabled={busy} onClick={() => void work(() => loadHistory())}>
            Retry search access
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="text-sm">
          {notice}
        </p>
      )}
      {pending && (
        <div className="space-y-2 rounded border border-amber-300 p-3">
          <p>We couldn’t confirm the last request. Check its status before starting another search.</p>
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              disabled={busy}
              onClick={() => void work(() => inspect(pending, true))}
              aria-label="Check saved search request"
            >
              Check
            </button>
            <button
              className={button}
              disabled={busy || !actor}
              onClick={() => void work(() => decide({ operation: 'cancel' }, pending))}
            >
              Cancel unused search request
            </button>
          </div>
        </div>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (!locked && query.trim().length >= 2)
            void work(() => decide({ operation: 'search', query: query.trim(), filter }))
        }}
      >
        <label className="block text-sm">
          Search text
          <input
            aria-label="Search text"
            className={field}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              onQuery?.(e.target.value)
            }}
            minLength={2}
            maxLength={200}
            placeholder="Name, contact, fact, conversation or page"
            readOnly={busy && !!actor}
          />
        </label>
        {shortcuts}
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex-1 text-sm">
            Search type
            <select
              className={field}
              aria-label="Search type"
              value={filter}
              disabled={busy}
              onChange={(e) => setFilter(e.target.value)}
            >
              {[
                ['all', 'All supported records'],
                ['lead', 'Lead contacts'],
                ['property', 'Property name'],
                ['knowledge', 'Knowledge text'],
                ['conversation', 'Conversations'],
              ].map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className={button} disabled={locked || query.trim().length < 2}>
            Search records
          </button>
        </div>
      </form>
      {results && (
        <section aria-label="Saved search results" className="space-y-3 border-t pt-4">
          <h3 className="font-semibold">{results.total} matching records</h3>
          <p className="text-sm">
            Saved query: {results.search?.input.query} · {results.search?.input.filter} ·{' '}
            {results.search && formatWhen(results.search.createdAt)}. These results retain their original source;
            run a new search for current records.
          </p>
          {!results.total && <p>No matching records in this property and search type.</p>}
          <ul className="divide-y">
            {results.items.map((item) => (
              <li key={item.key}>
                <button
                  className="w-full space-y-1 p-3 text-left disabled:opacity-40"
                  disabled={locked}
                  onClick={() =>
                    void work(() => decide({ operation: 'select', searchId: results.search!.id, key: item.key }))
                  }
                >
                  <span className="block font-medium">{item.title}</span>
                  <span className="text-xs text-muted-foreground">
                    {labels[item.kind] || item.kind} · View saved source
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {pages(results, (offset, hash) => loadResults(results.search!.id, offset, hash), 'results')}
        </section>
      )}
      {source && command && (
        <section aria-label="Selected saved search source" className="space-y-3 rounded border p-4">
          <h3 className="font-semibold">{source.title}</h3>
          <p className="text-sm">
            {command.result.current
              ? 'The current source matched when this selection was saved.'
              : 'The current source changed or is unavailable; this is the retained original.'}
          </p>
          {source.source.publication && <p className="text-sm">Source status: {source.source.publication}</p>}
          {source.source.content !== undefined ? (
            <p className="whitespace-pre-wrap break-words text-sm">{source.source.content}</p>
          ) : (
            <div className="space-y-1 text-sm">
              {[
                source.source.name,
                source.source.email,
                source.source.phone,
                source.source.status,
                source.source.publication,
              ]
                .filter(Boolean)
                .map((value, i) => (
                  <p key={i}>{value}</p>
                ))}
            </div>
          )}
          {source.source.messages && (
            <>
              <p className="text-sm">{source.source.messages.length} saved messages</p>
              <ol className="space-y-2">
                {source.source.messages.slice(messagePage, messagePage + 25).map((m) => (
                  <li key={m.id} className="rounded border p-2">
                    <p className="text-xs text-muted-foreground">
                      {m.role === 'user'
                        ? 'Visitor'
                        : m.role === 'system'
                          ? 'Conversation notice'
                          : 'Assistant or staff'}
                    </p>
                    <p className="whitespace-pre-wrap break-words text-sm">
                      {m.content ?? 'Content not recorded'}
                    </p>
                  </li>
                ))}
              </ol>
              <div className="flex gap-2">
                <button
                  className={button}
                  disabled={messagePage === 0}
                  onClick={() => setMessagePage((v) => Math.max(0, v - 25))}
                  aria-label="Previous saved messages"
                >
                  Previous
                </button>
                <button
                  className={button}
                  disabled={messagePage + 25 >= source.source.messages.length}
                  onClick={() => setMessagePage((v) => v + 25)}
                  aria-label="Next saved messages"
                >
                  Next
                </button>
              </div>
            </>
          )}
          {command.result.available && (
            <button
              className={button}
              disabled={locked}
              onClick={() =>
                void work(() =>
                  decide({ operation: 'navigate', searchId: command.result.searchId, key: source.key }),
                )
              }
            >
              Open {labels[source.kind]?.toLowerCase() || 'resource'}
            </button>
          )}
          {command.result.url && (
            <button className={button} disabled={busy} onClick={() => navigate(command.result.url!)}>
              Go to prepared destination
            </button>
          )}
        </section>
      )}
      <details className="space-y-3 border-t pt-4">
        <summary className="cursor-pointer font-medium">Your saved search history</summary>
        <button
          className={button}
          disabled={busy}
          onClick={() => void work(() => loadHistory())}
          aria-label="Refresh search history"
        >
          Refresh
        </button>
        {history && (
          <>
            <ul className="divide-y">
              {history.items.map((item) => (
                <li key={item.id}>
                  <button
                    className="w-full break-words p-3 text-left text-sm"
                    disabled={busy}
                    onClick={() => void work(() => inspect(item.id))}
                  >
                    {item.input.query || humanize(item.status)} · {formatWhen(item.createdAt)}
                  </button>
                </li>
              ))}
            </ul>
            {pages(history, loadHistory, 'history')}
          </>
        )}
      </details>
    </section>
  )
}
