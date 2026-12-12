'use client'

import Link from 'next/link'
import {
  ArrowRight,
  CalendarClock,
  Check,
  ChevronRight,
  Copy,
  Inbox,
  MessageSquareText,
  ChartNoAxesCombined,
  Cable,
  Star,
} from 'lucide-react'
import { useState } from 'react'
import {
  coverageLabel,
  goalLabel,
  money,
  portfolioDate,
  type CommunityRow,
  type Period,
  type Task,
  type TaskKind,
} from '@/utils/portfolio/attention'
import { reportHref } from '@/utils/analytics/reporting-period'

const icons = { inquiry: Inbox, reply: Star, tracking: Cable, data: Cable, decline: ChartNoAxesCombined }
const types: Record<TaskKind, string> = {
  inquiry: 'Lead follow-up',
  reply: 'Review replies',
  tracking: 'Tracking',
  data: 'Source check',
  decline: 'Performance',
}
export const taskId = (task: Task) => task.row.id + '.' + task.kind
const shortDate = (day: string) => portfolioDate(day, false)
export function portfolioLink(path: string) {
  const [route, hash] = path.split('#')
  return route + (route.includes('?') ? '&' : '?') + 'fromPortfolio=1' + (hash ? '#' + hash : '')
}
export function SourceList({ row }: { row: CommunityRow }) {
  return (
    <div className="space-y-2">
      {row.sources?.map((s) => (
        <div
          key={s.label}
          className="flex flex-wrap items-center justify-between gap-1 border-t border-border pt-2 text-sm"
        >
          <div>
            <span className="font-medium">{s.label}</span>
            {s.lastSync && (
              <span className="block text-xs text-muted-foreground">Last sync {portfolioDate(s.lastSync)} UTC</span>
            )}
          </div>
          <div className="text-right tabular-nums">
            {s.days}/30 days
            <span className="block text-xs text-muted-foreground">
              {s.failed ? 'Sync error' : s.lastDay ? 'Through ' + portfolioDate(s.lastDay) : 'No dates observed'}
            </span>
          </div>
        </div>
      ))}
      {(!row.sources?.length || row.coverage === 'unavailable' || row.coverage === 'currency') && (
        <p className="text-sm text-muted-foreground">{coverageLabel[row.coverage] ?? 'Coverage unavailable'}</p>
      )}
      {row.coverage === 'partial' && (
        <p className="text-xs text-muted-foreground">
          Days without activity may be omitted by the provider. Check the import before assuming a failure.
        </p>
      )}
    </div>
  )
}
function Evidence({ task, period, onLater }: { task: Task; period: Period; onLater: (() => void) | null }) {
  const [copy, setCopy] = useState<'idle' | 'ready' | 'manual'>('idle')
  const { row } = task
  const live = task.kind === 'inquiry' || task.kind === 'reply'
  const title = row.name + ' · ' + task.title
  const href = portfolioLink(task.href)
  const summary = [
    title,
    live ? 'Current work' : period.start + ' – ' + period.end + ' UTC',
    task.detail,
    task.done,
  ].join('\n')
  const campaign = reportHref('campaigns', { propertyId: row.id, ...period })
  const handoff = () => summary + '\n' + new URL(task.href, window.location.origin).href
  const [showPlan, setShowPlan] = useState(false)
  return (
    <article className="pf-evidence">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <Link
          href={portfolioLink('/dashboard?propertyId=' + row.id)}
          className="font-semibold underline-offset-4 hover:underline"
        >
          {row.name} <ChevronRight className="inline" size={15} />
        </Link>
        <span className="text-muted-foreground">{goalLabel[row.goal] ?? 'Community'}</span>
      </div>
      <h2 className="mt-3 text-xl font-semibold leading-tight">{task.title}</h2>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{task.detail}</p>
      {live ? (
        <p className="mt-4 inline-flex items-center gap-2 text-sm">
          <CalendarClock size={16} />
          {task.since
            ? 'Oldest record · ' + portfolioDate(task.since) + ' at ' +
              new Date(task.since).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })
            : 'Current queue'}{' '}
        </p>
      ) : (
        <div className="my-4">
          <dl className="mb-4 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
            {[
              [shortDate(period.start) + ' – ' + shortDate(period.end), row.leads],
              [shortDate(period.priorStart) + ' – ' + shortDate(period.priorEnd), row.previousLeads],
              ['Recorded spend', row.spend === null ? '—' : money.format(row.spend)],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd className="mt-1 text-base font-semibold text-foreground tabular-nums">
                  {value ?? '—'}
                  {typeof value === 'number' ? (value === 1 ? ' lead' : ' leads') : ''}
                </dd>
              </div>
            ))}
          </dl>
          <SourceList row={row} />
        </div>
      )}
      <div className="my-4 flex flex-wrap gap-2">
        <Link className="console-action console-action-primary" href={href}>
          {task.action} <ArrowRight size={15} />
        </Link>
        {!live && (
          <Link
            className="console-action"
            href={portfolioLink(
              task.href === campaign ? '/dashboard/pipelines?propertyId=' + row.id + '#connections' : campaign,
            )}
          >
            {task.href === campaign ? 'Check sources' : 'View campaigns'}
          </Link>
        )}
      </div>
      <div className="border-t border-border pt-3 text-sm">
        <button
          className="flex min-h-10 w-full items-center justify-between text-left font-semibold"
          aria-expanded={showPlan}
          onClick={() => setShowPlan(!showPlan)}
        >
          <span>
            <MessageSquareText className="mr-2 inline" size={16} /> Plan follow-up
          </span>
          <ChevronRight size={16} className={showPlan ? 'rotate-90' : ''} />
        </button>
        {showPlan && (
          <div className="mb-2 space-y-3">
            <p>Suggested team · {task.owner}</p>
            <p className="text-muted-foreground">{task.done}</p>
            <button
              type="button"
              className="console-action"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(handoff())
                  setCopy('ready')
                } catch {
                  setCopy('manual')
                }
              }}
            >
              {copy === 'ready' ? <Check size={15} /> : <Copy size={15} />}
              {copy === 'ready' ? 'Copied for follow-up' : 'Copy task and link'}
            </button>
            {copy === 'manual' && (
              <textarea
                readOnly
                aria-label="Follow-up text"
                rows={6}
                className="console-field"
                value={handoff()}
                onFocus={(event) => event.currentTarget.select()}
              />
            )}
            <Link
              className="console-action ml-1"
              href={portfolioLink(
                '/dashboard/agency/plans?propertyId=' +
                  row.id +
                  '&product=' +
                  {
                    inquiry: 'tourspark',
                    reply: 'reviewflow',
                    data: 'pipelines',
                    tracking: 'integrations',
                    decline: 'bi',
                  }[task.kind],
              )}
            >
              Open agency plan
            </Link>
            <p className="text-xs text-muted-foreground">
              Paste into an authorized team task. Nothing is assigned or sent automatically.
            </p>
          </div>
        )}
      </div>
      {onLater && (
        <button
          className="mt-1 min-h-10 text-sm font-medium text-muted-foreground underline underline-offset-4"
          onClick={onLater}
        >
          Set aside for today on this tab
        </button>
      )}
    </article>
  )
}

export function WorkQueue({
  tasks,
  taskKind,
  onKind,
  period,
  selected,
  onSelect,
  later,
  onLater,
  showLater,
  onShowLater,
  hasFilter,
  unavailable,
  onShowAll,
}: {
  tasks: Task[]
  taskKind: string
  onKind: (kind: string) => void
  period: Period
  selected: string
  onSelect: (id: string) => void
  later: string[]
  onLater: (ids: string[]) => void
  showLater: boolean
  onShowLater: (v: boolean) => void
  hasFilter: boolean
  unavailable: number
  onShowAll: () => void
}) {
  const visible = tasks.filter((task) => !later.includes(taskId(task)))
  const deferred = tasks.filter((task) => later.includes(taskId(task)))
  const available = showLater ? deferred : visible
  const groups = (Object.keys(types) as TaskKind[]).map(kind => ({
    kind, count: available.filter(t => t.kind === kind).length,
  })).filter(group => group.count > 0)
  const active = groups.some(group => group.kind === taskKind) ? taskKind : 'all'
  const list = active === 'all' ? available : available.filter(t => t.kind === active)
  const current = list.find((task) => taskId(task) === selected) ?? list[0]
  function defer() {
    const key = taskId(current)
    onLater(showLater ? later.filter((id) => id !== key) : [...later, key])
    if (showLater && available.length === 1) onShowLater(false)
    if (list.length === 1) onKind('all')
    onSelect('')
  }
  return (
    <>
      <div className="pf-queue-bar">
        {groups.length > 1 && (
          <select
            aria-label="Filter portfolio tasks"
            className="min-h-10 max-w-[65%] cursor-pointer rounded-lg border border-border bg-white px-2 text-sm text-foreground"
            value={active}
            onChange={(event) => onKind(event.target.value)}
          >
            <option value="all">All tasks ({available.length})</option>
            {groups.map(({ kind, count }) => (
              <option key={kind} value={kind}>{types[kind]} ({count})</option>
            ))}
          </select>
        )}
        <span role="status" className={groups.length > 1 ? 'sr-only' : undefined}>
          {list.length} {showLater ? 'set aside' : list.length === 1 ? 'item to check' : 'items to check'}
        </span>
        <button
          className="min-h-9 font-medium underline-offset-4 hover:underline"
          onClick={() => {
            onShowLater(!showLater)
            onKind('all')
            onSelect('')
          }}
        >
          {showLater ? 'Return to queue' : 'Later (' + deferred.length + ')'}
        </button>
      </div>
      {unavailable > 0 && (
        <p role="status" className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
          Some lead or review counts are unavailable for {unavailable}{' '}
          {unavailable === 1 ? 'community' : 'communities'}. Refresh to check again.
        </p>
      )}
      {list.length ? (
        <div className={'pf-work' + (selected === taskId(current) ? ' pf-open' : '')}>
          <ul aria-label="Portfolio tasks" className="min-w-0">
            {list.map((task) => {
              const key = taskId(task),
                isCurrent = taskId(current) === key,
                Icon = icons[task.kind]
              return (
                <li className="pf-item" key={key}>
                  <button
                    type="button"
                    className="pf-task"
                    id={'pf-' + key}
                    aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => {
                      onSelect(key)
                      if (window.matchMedia('(max-width: 899px)').matches)
                        requestAnimationFrame(() => {
                          const detail = document.getElementById('task-detail')
                          detail?.focus({ preventScroll: true })
                          detail?.scrollIntoView({ block: 'start' })
                        })
                    }}
                  >
                    <span className={'pf-icon pf-' + task.kind}>
                      <Icon size={17} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <strong className="min-w-0 [overflow-wrap:anywhere]">{task.row.name}</strong>
                        <span className="shrink-0 text-xs text-muted-foreground">
                          {task.since ? 'Oldest ' + portfolioDate(task.since) : types[task.kind]}
                        </span>
                      </span>
                      <span className="mt-1 block text-sm text-muted-foreground">{task.title}</span>
                    </span>
                    <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                  </button>
                </li>
              )
            })}
          </ul>
          <div id="task-detail" tabIndex={-1} className="pf-detail" aria-live="polite">
            <button
              className="pf-back console-action"
              onClick={() => {
                onSelect('')
                requestAnimationFrame(() => document.getElementById('pf-' + taskId(current))?.focus())
              }}
            >
              Back to list
            </button>
            {showLater && (
              <button className="console-action" onClick={defer}>
                Restore to queue
              </button>
            )}
            <Evidence key={taskId(current)} task={current} period={period} onLater={showLater ? null : defer} />
          </div>
        </div>
      ) : (
        <section className="console-empty">
          <strong>
            {showLater
              ? 'No items set aside'
              : hasFilter
                ? 'No matching tasks'
                : unavailable
                  ? 'No tasks in available results'
                  : deferred.length
                    ? 'Remaining tasks are in Later'
                    : 'No open tasks in these checks'}
          </strong>
          <p>Checks cover new leads, review drafts, ad data and changes in recorded leads.</p>
          <button type="button" className="console-action" onClick={onShowAll}>
            View all communities
          </button>
        </section>
      )}
    </>
  )
}
