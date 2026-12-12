'use client'
import styles from './inbox.module.css'
import { draftKey, recipientMatches, type Draft } from '@/utils/lumaleasing/inbox'
import { HistoryNote } from '@/components/ui/decision-note'
import { useCallback, useEffect, useRef, useState } from 'react'
import { EmptyState, Pager, StatusChip } from '@/components/ui/list'
import { EngineerOnly } from '@/components/layout/EngineerView'
import { formatWhen, label, timeAgo } from '@/utils/format/display'
type Message = { id: string; role: string | null; content: string | null; created_at: string | null }
type Conversation = {
  id: string
  is_human_mode: boolean | null
  mode_revision: number
  inbox_archived_at: string | null
  channel: string | null
}
type Source = {
  conversation: Conversation
  lead: { first_name?: string; last_name?: string; email?: string; phone?: string } | null
  messages: Message[]
}
type Command = {
  id: string
  actor_id: string
  conversation_id: string | null
  created_at: string
  input: Record<string, unknown>
  source: Source | null
  result: Result
}
type Result = {
  id: string
  status: string
  conversationId?: string
  artifact?: string
  artifactHash?: string
  outcome?: string
}
type Item = {
  id: string
  needsReply?: boolean
  latestAt?: string | null
  channel?: string
  createdAt: string | null
  humanMode?: boolean
  archivedAt?: string | null
  lead?: { name: string; email: string } | null
  messageCount?: number
  lastMessage?: { content: string } | null
  operation?: string
  actorName?: string
  status?: string
}
type PageData = {
  propertyId: string
  actorId: string
  canManage: boolean
  items: Item[]
  count: number
  offset: number
  hash: string
  complete: true
}
type Transcript = Omit<PageData, 'items'> & {
  items: Message[]
  conversation: { conversation: Conversation; lead: Source['lead'] }
}
const field = 'w-full rounded-lg border bg-transparent p-2 text-sm'
async function json(response: Response) {
  const data = await response.json()
  if (!response.ok)
    throw Object.assign(new Error(data.error || 'That did not go through. Try again.'), {
      status: response.status,
    })
  return data
}
export function LumaConversationInbox({
  propertyId,
  initialConversationId,
  leadId,
  initialWaiting = false,
}: {
  propertyId: string
  initialConversationId?: string | null
  leadId?: string
  initialWaiting?: boolean
}) {
  const [waiting, setWaiting] = useState(initialWaiting)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [showThread, setShowThread] = useState(false)
  const listRef = useRef<HTMLUListElement>(null),
    scroll = useRef(0),
    openTicket = useRef(0)
  const lastRow = useRef<HTMLButtonElement | null>(null)
  const inFlight = useRef(false),
    initialOpened = useRef('')
  function back() {
    setShowThread(false)
    requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = scroll.current
      lastRow.current?.focus({ preventScroll: true })
    })
  }
  const [list, setList] = useState<PageData | null>(null),
    [transcript, setTranscript] = useState<Transcript | null>(null),
    [selected, setSelected] = useState(initialConversationId || ''),
    [archived, setArchived] = useState(false),
    [history, setHistory] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [pending, setPending] = useState<string | null>(null),
    [saved, setSaved] = useState<Command | null>(null),
    [savedOffset, setSavedOffset] = useState(0),
    [prepared, setPrepared] = useState<Result | null>(null)
  const conversationHeading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (transcript) {
      conversationHeading.current?.focus({ preventScroll: true })
      conversationHeading.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [transcript])
  const actor = useRef(''),
    storage = useRef(''),
    epoch = useRef(0),
    mounted = useRef(true)
  const read = useCallback(
    async (params: Record<string, string>) =>
      json(
        await fetch(
          '/api/lumaleasing/admin/conversation-work?' +
            new URLSearchParams({ propertyId, ...(leadId ? { leadId } : {}), ...params }),
          { cache: 'no-store' },
        ),
      ),
    [propertyId, leadId],
  )
  const load = useCallback(
    async (offset = 0, hash?: string) => {
      const ticket = ++epoch.current
      setBusy(true)
      setError('')
      try {
        const data = await read({
          kind: history ? 'history' : 'list',
          ...(!history ? { view: waiting ? 'needs-reply' : 'activity' } : {}),
          archived: String(archived),
          offset: String(offset),
          ...(hash ? { hash } : {}),
        })
        if (!mounted.current || ticket !== epoch.current) return
        if (data.propertyId !== propertyId || data.complete !== true)
          throw new Error('The complete conversation page could not be confirmed.')
        if (actor.current && actor.current !== data.actorId) {
          setDrafts({})
          setSelected('')
          setTranscript(null)
          setSaved(null)
          setShowThread(false)
        }
        actor.current = data.actorId
        storage.current = `p11.luma-conversations.v1:${data.actorId}:${propertyId}`
        setList(data)
        const id = sessionStorage.getItem(storage.current)
        setPending(id && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id) ? id : null)
      } catch (e) {
        if (mounted.current && ticket === epoch.current)
          setError(e instanceof Error ? e.message : 'Conversations could not be loaded. Try again.')
      } finally {
        if (mounted.current && ticket === epoch.current) setBusy(false)
      }
    },
    [read, history, archived, propertyId, waiting],
  )
  useEffect(() => {
    mounted.current = true
    const timer = window.setTimeout(() => void load(), 0)
    return () => {
      window.clearTimeout(timer)
      mounted.current = false
    }
  }, [load])
  const readTranscript = useCallback(
    async (id: string, offset?: number, hash?: string): Promise<Transcript> => {
      const page = async (start: number, signature?: string) => {
        const data = await read({
          kind: 'messages',
          conversationId: id,
          offset: String(start),
          ...(signature ? { hash: signature } : {}),
        })
        if (data.complete !== true || !recipientMatches(actor.current, propertyId, id, data))
          throw new Error('This conversation could not be loaded. Try again.')
        return data as Transcript
      }
      const first = await page(offset ?? 0, hash)
      // The transcript RPC pages oldest-first. Land on the latest question and
      // bind the second read to the same transcript revision.
      return offset === undefined && first.count > 25
        ? page(Math.floor((first.count - 1) / 25) * 25, first.hash)
        : first
    },
    [read, propertyId],
  )
  const open = useCallback(
    async (id: string, offset?: number, hash?: string) => {
      const ticket = ++openTicket.current
      setNotice('')
      setBusy(true)
      setError('')
      setSaved(null)
      setPrepared(null)
      try {
        const data = await readTranscript(id, offset, hash)
        if (mounted.current && openTicket.current === ticket) {
          setSelected(id)
          setTranscript(data)
          setShowThread(true)
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'This conversation could not be loaded. Try again.')
      } finally {
        if (mounted.current && ticket === openTicket.current) setBusy(false)
      }
    },
    [readTranscript],
  )
  useEffect(() => {
    if (!initialConversationId || !list?.actorId || initialOpened.current === initialConversationId) return
    const timer = window.setTimeout(() => {
      initialOpened.current = initialConversationId
      void open(initialConversationId)
    }, 0)
    return () => window.clearTimeout(timer)
  }, [initialConversationId, list?.actorId, open])
  const current = transcript?.conversation.conversation
  const matches = recipientMatches(list?.actorId || '', propertyId, selected, transcript)
  const channel = current?.channel || 'unknown'
  const isWidget = channel === 'widget'
  const earlier = !!transcript && transcript.offset + transcript.items.length < transcript.count
  const key = matches ? draftKey(transcript!.actorId, propertyId, channel, selected) : ''
  const { reply, reason } = drafts[key] || { reply: '', reason: '' }
  function edit(change: Partial<Draft>) {
    if (!key) return
    setDrafts((old) => ({ ...old, [key]: { ...(old[key] || { reply: '', reason: '' }), ...change } }))
  }
  function clearPending() {
    sessionStorage.removeItem(storage.current)
    setPending(null)
  }
  async function inspect(id: string, recovery = false) {
    setBusy(true)
    setError('')
    try {
      const data = await read({ kind: 'command', commandId: id }),
        command: Command = data.command
      if (recovery) {
        clearPending()
        if (command.input.operation === 'reply' && command.conversation_id) {
          const id = draftKey(
            actor.current,
            propertyId,
            command.source?.conversation?.channel || 'unknown',
            command.conversation_id,
          )
          setDrafts((old) =>
            old[id]?.reply.trim() === String(command.input.content || '').trim()
              ? { ...old, [id]: { ...old[id], reply: '' } }
              : old,
          )
        }
      }
      setShowThread(true)
      setSaved(command)
      setSavedOffset(0)
      if (command.conversation_id) setSelected(command.conversation_id)
      if (command.input.operation === 'export' && command.actor_id === actor.current) setPrepared(command.result)
      else setPrepared(null)
      if (recovery) {
        setNotice(command.result.status === 'cancelled' ? 'Dismissed.' : 'Your last action went through.')
        await load()
        if (command.conversation_id) {
          const current = await readTranscript(command.conversation_id)
          setTranscript(current)
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This item could not be loaded. Try again.')
    } finally {
      setBusy(false)
    }
  }
  async function send(input: Record<string, unknown>, existing?: string) {
    if (!actor.current || inFlight.current) return
    if (['takeover', 'release', 'archive', 'restore', 'reply', 'review'].includes(String(input.operation))) {
      if (
        !matches ||
        !key ||
        actor.current !== transcript?.actorId ||
        selected !== input.conversationId ||
        input.sourceHash !== transcript?.hash
      ) {
        setError('The recipient changed. Open the conversation again before continuing.')
        return
      }
      if (
        input.operation === 'reply' &&
        (earlier ||
          !isWidget ||
          !current?.is_human_mode ||
          !!current.inbox_archived_at ||
          !reply.trim() ||
          input.content !== reply)
      )
        return
    }
    const id = existing || crypto.randomUUID()
    sessionStorage.setItem(storage.current, id)
    setPending(id)
    setBusy(true)
    setError('')
    setNotice('')
    inFlight.current = true
    try {
      const result: Result = await json(
        await fetch('/api/lumaleasing/admin/conversation-work', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, propertyId, expectedActorId: actor.current, ...input }),
        }),
      )
      if (input.operation === 'reply' && result.status === 'reply_saved') edit({ reply: '' })
      if ('reason' in input) edit({ reason: '' })
      if (result.status === 'export_prepared') setPrepared(result)
      else setPrepared(null)
      const details = await read({ kind: 'command', commandId: id })
      setSaved(details.command)
      setSavedOffset(0)
      if (result.conversationId) {
        setSelected(result.conversationId)
        setTranscript(await readTranscript(result.conversationId))
      }
      clearPending()
      await load()
      setNotice(
        result.status === 'cancelled'
          ? 'Dismissed.'
          : result.status === 'reply_saved'
            ? 'Reply sent to the visitor’s chat window.'
            : result.status === 'reported'
              ? result.outcome === 'failed'
                ? 'The download did not start. Try again.'
                : 'Download started.'
              : result.status === 'export_prepared'
                ? 'Transcript ready to download.'
                : 'Saved.',
      )
    } catch (e) {
      if ([400, 403, 404, 409].includes((e as { status?: number }).status || 0)) clearPending()
      setError(e instanceof Error ? e.message : 'That did not go through. Try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function download() {
    if (!prepared?.artifact || !prepared.artifactHash) return
    let outcome = 'download_initiated',
      url: string | undefined
    try {
      url = URL.createObjectURL(new Blob([prepared.artifact], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url
      a.download = 'lumaleasing-transcript.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
    } catch {
      outcome = 'failed'
    } finally {
      if (url) URL.revokeObjectURL(url)
    }
    await send({ operation: 'report', preparationId: prepared.id, artifactHash: prepared.artifactHash, outcome })
  }
  const locked = busy || !!pending,
    canManage = matches && !!list?.canManage && !locked,
    source = { conversationId: selected, sourceHash: transcript?.hash }
  const messages = (items: Message[]) =>
    items.map((m) => (
      <li
        key={m.id}
        className="console-bubble"
        data-side={m.role === 'user' ? 'visitor' : m.role === 'system' ? 'notice' : 'staff'}
      >
        <p className="whitespace-pre-wrap break-words">{m.content ?? 'This message has no saved text.'}</p>
        <small>
          {m.role === 'user' ? 'Visitor' : m.role === 'system' ? 'System' : 'Assistant or team'} ·{' '}
          {formatWhen(m.created_at)}
        </small>
      </li>
    ))
  const person = transcript
    ? [transcript.conversation.lead?.first_name, transcript.conversation.lead?.last_name]
        .filter(Boolean)
        .join(' ') ||
      transcript.conversation.lead?.email ||
      'Website visitor'
    : ''
  const conversationPanel = matches && transcript && current && (
    <section aria-label="Current conversation" className="console-inbox-pane">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3
            ref={conversationHeading}
            tabIndex={-1}
            className="scroll-mt-24 text-lg font-semibold focus:outline-none"
          >
            {person}
          </h3>
          <p className="text-sm font-medium">{isWidget ? 'Website chat' : channel.toUpperCase()}</p>
          <p className="break-words text-sm text-muted-foreground">
            {[transcript.conversation.lead?.email, transcript.conversation.lead?.phone]
              .filter(Boolean)
              .join(' · ') || 'No contact details yet'}
          </p>
          <p className="mt-2 flex flex-wrap gap-2">
            <StatusChip tone={current.is_human_mode ? 'attention' : 'good'}>
              {isWidget
                ? current.is_human_mode
                  ? 'Team is replying'
                  : 'Assistant is replying'
                : 'Message history'}
            </StatusChip>
            {current.inbox_archived_at && <StatusChip>Archived</StatusChip>}
          </p>
        </div>
        {list?.canManage && (
          <div className="flex flex-wrap gap-2">
            {isWidget && (
              <button
                className="console-action console-action-primary"
                disabled={!canManage}
                onClick={() =>
                  void send({
                    operation: current.is_human_mode ? 'release' : 'takeover',
                    ...source,
                    reason: reason.trim(),
                  })
                }
              >
                {current.is_human_mode ? 'Hand back to assistant' : 'Take over'}
              </button>
            )}
            <button
              className="console-action"
              disabled={!canManage}
              title={
                current.inbox_archived_at
                  ? undefined
                  : 'Archived conversations come back to the inbox when the visitor writes again.'
              }
              onClick={() =>
                void send({
                  operation: current.inbox_archived_at ? 'restore' : 'archive',
                  ...source,
                  reason: reason.trim(),
                })
              }
            >
              {current.inbox_archived_at ? 'Move to inbox' : 'Archive'}
            </button>
          </div>
        )}
      </div>
      {earlier && (
        <p className="text-sm">
          Viewing older messages.{' '}
          <button disabled={busy} className="underline" onClick={() => void open(selected)}>
            Read the latest messages before replying
          </button>
        </p>
      )}
      <Pager
        label="Messages"
        offset={transcript.offset}
        pageSize={25}
        count={transcript.count}
        disabled={busy}
        onChange={(offset) => void open(selected, offset, transcript.hash)}
      />
      <EngineerOnly>
        <p className="font-mono text-xs text-muted-foreground">
          conversation {current.id} · mode revision {current.mode_revision} · {transcript.count} messages · offset{' '}
          {transcript.offset} · list hash {transcript.hash.slice(0, 12)}
        </p>
      </EngineerOnly>
      {transcript.count ? (
        <ol className="console-bubbles">{messages(transcript.items)}</ol>
      ) : (
        <EmptyState title="No messages yet" />
      )}
      {list?.canManage ? (
        <>
          {!isWidget && (
            <p className="text-sm">
              To send an email or text, open the lead and choose Send message. Replies here are for website chat
              only.
            </p>
          )}
          {isWidget && !earlier && current.is_human_mode && !current.inbox_archived_at && (
            <div className="space-y-2">
              <label className="block text-sm font-medium">
                Reply to visitor
                <textarea
                  className={field + ' mt-1'}
                  rows={3}
                  disabled={locked}
                  maxLength={10000}
                  value={reply}
                  onChange={(e) => edit({ reply: e.target.value })}
                  placeholder="Your reply appears in the visitor’s chat window"
                />
              </label>
              <button
                className="console-action console-action-primary"
                disabled={!canManage || !reply.trim()}
                onClick={() => void send({ operation: 'reply', ...source, content: reply })}
              >
                Send to {person}
              </button>
            </div>
          )}
          {isWidget && !current.is_human_mode && !current.inbox_archived_at && (
            <p className="text-sm text-muted-foreground">
              The assistant is answering this visitor. Take over to reply yourself.
            </p>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">More options</summary>
            <div className="mt-3 space-y-3">
              <label className="block text-sm">
                Team note for handoff or archive (optional)
                <textarea
                  disabled={locked}
                  className={field}
                  maxLength={2000}
                  value={reason}
                  onChange={(e) => edit({ reason: e.target.value })}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  className="console-action"
                  disabled={locked}
                  onClick={() => void send({ operation: 'review', ...source })}
                >
                  Save a copy of this transcript
                </button>
                <button
                  className="console-action"
                  disabled={busy}
                  onClick={() => void open(selected)}
                  aria-label="Reload messages"
                >
                  Refresh
                </button>
              </div>
            </div>
          </details>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          Only a property manager or administrator can take over, reply or archive.
        </p>
      )}
    </section>
  )
  const savedPanel = saved && (
    <section aria-label="Saved transcript copy" className="console-inbox-pane border-t border-border">
      <h3 className="font-semibold">{history ? 'Team action' : 'Saved transcript copy'}</h3>
      <p className="text-sm text-muted-foreground">
        {label(saved.result.status)} · {formatWhen(saved.created_at)}
      </p>
      {typeof saved.input.reason === 'string' && <HistoryNote value={saved.input.reason} />}
      {typeof saved.input.content === 'string' && (
        <p className="whitespace-pre-wrap text-sm">Reply: {saved.input.content}</p>
      )}
      {saved.source && (
        <>
          <p className="text-sm text-muted-foreground">
            {saved.source.messages.length} messages at the time of this action.
          </p>
          <ol className="console-bubbles">
            {messages(saved.source.messages.slice(savedOffset, savedOffset + 25))}
          </ol>
          <Pager
            label="Saved messages"
            offset={savedOffset}
            pageSize={25}
            count={saved.source.messages.length}
            onChange={setSavedOffset}
          />
          {saved.input.operation === 'review' && (
            <div>
              <button
                className="console-action"
                disabled={locked}
                onClick={() =>
                  void send({ operation: 'export', conversationId: saved.conversation_id, reviewId: saved.id })
                }
              >
                Prepare download
              </button>
            </div>
          )}
        </>
      )}
      {prepared?.artifact && (
        <div>
          <button
            className="console-action console-action-primary"
            disabled={locked}
            onClick={() => void download()}
          >
            Download transcript
          </button>
        </div>
      )}
    </section>
  )
  return (
    <section aria-label="Conversation inbox" className={styles.workspace + ' space-y-4'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="workspace-tabs w-fit" role="group" aria-label="Show">
          {(
            [
              ['open', 'Inbox'],
              ['waiting', 'Needs reply'],
              ['all', 'Inbox and archived'],
              ['activity', 'Team activity'],
            ] as const
          ).map(([id, label]) => {
            const active =
              id === 'activity'
                ? history
                : !history && (waiting ? id === 'waiting' : archived ? id === 'all' : id === 'open')
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                disabled={busy}
                onClick={() => {
                  if (active) {
                    void load()
                    return
                  }
                  setHistory(id === 'activity')
                  setWaiting(id === 'waiting')
                  setArchived(id === 'all')
                  setShowThread(false)
                  setSelected('')
                  setSaved(null)
                  setTranscript(null)
                  setList(null)
                  setNotice('')
                }}
              >
                {label}
              </button>
            )
          })}
        </div>
        <p className="text-sm text-muted-foreground">
          {busy
            ? 'Updating…'
            : list
              ? `${list.count} ${history ? (list.count === 1 ? 'action' : 'actions') : list.count === 1 ? 'conversation' : 'conversations'}`
              : ''}{' '}
          <button type="button" className="ml-2 underline" disabled={busy} onClick={() => void load()}>
            Refresh
          </button>
        </p>
      </div>
      {error && (
        <p role="alert" className="console-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">
          {notice}
        </p>
      )}
      {pending && (
        <div role="status" className="workspace-notice">
          <div>
            <p className="font-semibold">Your last action may not have gone through</p>
            <p className="mt-1 text-sm">Check it before making another change.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="console-action" disabled={busy} onClick={() => void inspect(pending, true)}>
              Check
            </button>
            <button
              className="console-action"
              disabled={busy}
              onClick={() => void send({ operation: 'cancel' }, pending)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
      <div data-open={showThread} className={styles.layout + ' console-inbox'}>
        <div
          role="region"
          className={styles.list + ' console-inbox-list'}
          aria-label={history ? 'Team activity' : 'Conversations'}
        >
          <ul ref={listRef} className="console-inbox-rows">
            {list?.items.map((item) => {
              const active = history ? saved?.id === item.id : !!transcript && selected === item.id
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    className="console-inbox-row"
                    disabled={busy}
                    aria-current={active || undefined}
                    onClick={(event) => {
                      lastRow.current = event.currentTarget
                      scroll.current = listRef.current?.scrollTop || 0
                      if (history) void inspect(item.id)
                      else void open(item.id)
                    }}
                  >
                    <span className="console-inbox-row-top">
                      <strong>
                        {history ? label(item.status) : item.lead?.name || item.lead?.email || 'Website visitor'}
                      </strong>
                      <span title={formatWhen(item.latestAt || item.createdAt)}>
                        {timeAgo(item.latestAt || item.createdAt)}
                      </span>
                    </span>
                    {history ? (
                      <span className="console-inbox-preview">{item.actorName}</span>
                    ) : (
                      <>
                        <span className="console-inbox-preview">
                          {item.lastMessage?.content || 'No messages yet'}
                        </span>
                        <span className="flex flex-wrap gap-1.5">
                          <StatusChip>
                            {item.channel === 'widget'
                              ? 'Website chat'
                              : item.channel?.toUpperCase() || 'Unknown channel'}
                          </StatusChip>
                          {item.needsReply && (
                            <StatusChip tone="attention">Waiting · {timeAgo(item.latestAt)}</StatusChip>
                          )}
                          {item.channel === 'widget' && (
                            <StatusChip>{item.humanMode ? 'Team' : 'Assistant'}</StatusChip>
                          )}
                          {item.archivedAt && <StatusChip>Archived</StatusChip>}
                          <EngineerOnly>
                            <span className="font-mono text-xs text-muted-foreground">
                              {item.id.slice(0, 8)} · {item.channel ?? 'widget'}
                            </span>
                          </EngineerOnly>
                        </span>
                      </>
                    )}
                  </button>
                </li>
              )
            })}
            {list && !list.items.length && (
              <li>
                <EmptyState
                  title={
                    history ? 'No team actions yet' : waiting ? 'No unanswered messages' : 'No conversations yet'
                  }
                >
                  {history
                    ? 'Takeovers, replies and archives will be listed here.'
                    : 'Chats from your website assistant will appear here.'}
                </EmptyState>
              </li>
            )}
          </ul>
          {list && (
            <div className="console-inbox-foot">
              <Pager
                label="Conversations"
                offset={list.offset}
                pageSize={25}
                count={list.count}
                disabled={busy}
                onChange={(offset) => void load(offset, list.hash)}
              />
            </div>
          )}
        </div>
        <div className={styles.thread + ' min-w-0'}>
          <button disabled={busy} className={styles.back + ' console-action'} onClick={back}>
            Back to inbox
          </button>
          {history ? (
            savedPanel || (
              <EmptyState title="Select an action">Choose an item on the left to see what changed.</EmptyState>
            )
          ) : (
            <>
              {conversationPanel || (
                <EmptyState title="Select a conversation">
                  Choose a conversation on the left to read it and reply.
                </EmptyState>
              )}
              {savedPanel}
            </>
          )}
        </div>
      </div>
    </section>
  )
}
