'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { confirmAction } from '@/components/ui/AppDialogs'
import { leadStage } from '@/utils/leads/lead-queue'

type Step = { id: number; action: string; delay_hours: number; template_slug: string }
type Workflow = {
  id?: string
  name: string
  trigger_on: string
  steps: Step[]
  exit_conditions: string[]
  is_active: boolean
}
type Template = { slug: string; channel: string; subject?: string; body: string; is_active: boolean }
type Workspace = {
  propertyId: string
  revision: string
  canManage: boolean
  paused: boolean
  templates: Template[]
  workflows: Workflow[]
  defaults: { templates: Template[]; workflows: Workflow[] } | null
}
const audience: Record<string, string> = {
  lead_created: 'New leads when they enter follow-up',
  tour_no_show: 'People marked as missing a tour',
  tour_completed: 'People marked as completing a tour',
}
function delay(hours: number) {
  if (hours === 0) return 'Immediately'
  return hours < 1
    ? 'After ' + Math.round(hours * 60) + ' min'
    : 'After ' + hours + (hours === 1 ? ' hour' : ' hours')
}
function message(text: string, property: string) {
  return text
    .replaceAll('{first_name}', 'Jamie')
    .replaceAll('{last_name}', 'Lee')
    .replaceAll('{property_name}', property)
    .replaceAll('{tour_link}', '[tour link]')
}

export default function WorkflowsSettingsPage() {
  const { currentProperty } = usePropertyContext()
  return currentProperty.id ? (
    <Workflows
      key={currentProperty.id}
      id={currentProperty.id}
      name={currentProperty.name}
      transaction={currentProperty.model?.transaction}
    />
  ) : (
    <p>Select a community.</p>
  )
}

function Workflows({ id, name, transaction }: { id: string; name: string; transaction?: string }) {
  const [workspace, setWorkspace] = useState<Workspace | null>(null),
    [busy, setBusy] = useState(true)
  const [error, setError] = useState(''),
    [notice, setNotice] = useState('')
  const alive = useRef(false),
    locked = useRef(false)
  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/workflows/templates?propertyId=' + id, { cache: 'no-store' })
      const data = await response.json()
      if (!response.ok || data.propertyId !== id || !Array.isArray(data.workflows))
        throw new Error('Could not load follow-ups. Refresh to try again.')
      if (alive.current) setWorkspace(data)
    } catch (err) {
      if (alive.current) {
        setWorkspace(null)
        setError(err instanceof Error ? err.message : 'Could not load follow-ups.')
      }
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [id])
  useEffect(() => {
    alive.current = true
    const timer = window.setTimeout(() => void load(), 0)
    return () => {
      window.clearTimeout(timer)
      alive.current = false
    }
  }, [load])

  async function decide(action: 'draft' | 'activate' | 'pause', rows: Workflow[]) {
    if (!workspace?.canManage || busy || locked.current || !rows.length) return
    locked.current = true
    try {
      const activate = action === 'activate',
        draft = action === 'draft'
      const summary = rows
        .map(
          (row) =>
            row.name +
            ' · ' +
            (audience[row.trigger_on] || row.trigger_on) +
            ' · ' +
            delay(row.steps[0]?.delay_hours || 0),
        )
        .join('\n')
      if (
        !draft &&
        !(await confirmAction(
          name +
            '\n\n' +
            summary +
            '\n\n' +
            (activate
              ? 'Eligible leads can receive the messages shown, subject to consent, delivery pauses and stop conditions. Pause a sequence here to stop further automated delivery.'
              : 'This stops new enrollment and further automated delivery. Messages already submitted cannot be recalled.'),
          activate ? 'Activate ' + rows.length + ' follow-up' + (rows.length === 1 ? '' : 's') : 'Pause follow-up',
        ))
      )
        return
      if (!alive.current) return
      setBusy(true)
      setError('')
      setNotice('')
      const response = await fetch('/api/workflows/templates', {
        method: draft ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          draft
            ? { propertyId: id, seedDefaults: true }
            : {
                propertyId: id,
                workflowIds: rows.map((row) => row.id),
                revision: workspace.revision,
                is_active: activate,
                activateReviewed: activate,
              },
        ),
      })
      if (!response.ok) throw new Error((await response.json()).error || 'Could not confirm the decision.')
      if (!alive.current) return
      setNotice(
        draft
          ? 'Drafts saved. Review the saved messages before activating follow-up.'
          : activate
            ? 'Activation saved. Check individual leads for delivery status.'
            : 'Follow-up paused.',
      )
      await load()
    } catch (err) {
      if (alive.current) {
        setError((err instanceof Error ? err.message : 'Decision unconfirmed.') + ' Refresh before continuing.')
        setBusy(false)
      }
    } finally {
      locked.current = false
    }
  }
  const defaults = workspace?.defaults
  const rows = defaults?.workflows || workspace?.workflows || []
  const templates = [...(workspace?.templates || []), ...(defaults?.templates || [])]
  const drafts = rows.filter((row) => !row.is_active)
  const disabled = busy || !!error || !workspace?.canManage
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Follow-up workflows</h1>
          <p>{name} · Automated texts and emails</p>
        </div>
        <button
          className="console-action"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setError('')
            void load()
          }}
        >
          Refresh
        </button>
      </header>
      {error && (
        <p role="alert" className="rounded-lg border border-amber-300 p-3">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!workspace && busy && <p role="status">Checking follow-ups…</p>}
      {workspace && (
        <>
          <div className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
            {workspace.paused && (
              <p className="font-medium text-amber-800">
                Outbound delivery is paused. Active sequences can still enroll leads.
              </p>
            )}
            {!workspace.canManage && <p>A manager or administrator can change these sequences.</p>}
            <p>
              {defaults
                ? 'No saved workflows. Saving the examples as drafts will leave them inactive.'
                : 'Review the exact steps below. Pause a sequence to stop future automated delivery.'}{' '}
              Texts require recorded consent. Timing starts at enrollment, then after each preceding step.
            </p>
            <p className="text-muted-foreground">
              Example recipient Jamie Lee · Links use this community’s saved destination.
            </p>
          </div>
          {rows.map((row) => (
            <article key={row.id || row.trigger_on} className="rounded-xl border border-border bg-card p-4 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{row.name}</h2>
                <span className="rounded-full bg-muted px-3 py-1 text-sm">
                  {defaults ? 'Example' : row.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <p className="mt-1 text-sm">{audience[row.trigger_on] || row.trigger_on}</p>
              <ol className="my-4 divide-y divide-border">
                {row.steps?.map((step, i) => {
                  const template = templates.find(
                    (t) => t.slug === step.template_slug && t.channel === step.action,
                  )
                  return (
                    <li key={step.id} className="space-y-2 py-3 text-sm">
                      <p className="font-medium">
                        {i + 1}. {delay(step.delay_hours)} · {step.action.toUpperCase()}
                      </p>
                      {step.action !== 'wait' &&
                        (template?.is_active ? (
                          <div className="break-words rounded-lg bg-muted p-3">
                            {template.subject && (
                              <p className="mb-1 font-semibold">{message(template.subject, name)}</p>
                            )}
                            <p className="whitespace-pre-wrap">{message(template.body, name)}</p>
                          </div>
                        ) : (
                          <p className="text-amber-800">Message missing or inactive. Review before activation.</p>
                        ))}
                    </li>
                  )
                })}
              </ol>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">
                  Stops at{' '}
                  {row.exit_conditions?.map((status) => leadStage(status, transaction)).join(', ') ||
                    'the final step'}
                  .
                </p>
                {!defaults && (
                  <button
                    className="console-action"
                    disabled={disabled}
                    onClick={() => void decide(row.is_active ? 'pause' : 'activate', [row])}
                  >
                    {row.is_active ? 'Pause follow-up' : 'Activate follow-up'}
                  </button>
                )}
              </div>
            </article>
          ))}
          {defaults ? (
            <button
              className="console-action console-action-primary"
              disabled={disabled}
              onClick={() => void decide('draft', rows)}
            >
              Save as drafts
            </button>
          ) : (
            drafts.length > 1 && (
              <button
                className="console-action console-action-primary"
                disabled={disabled}
                onClick={() => void decide('activate', drafts)}
              >
                Activate {drafts.length} follow-ups
              </button>
            )
          )}
        </>
      )}
    </div>
  )
}
