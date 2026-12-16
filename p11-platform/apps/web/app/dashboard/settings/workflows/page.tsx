'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePropertyContext } from '@/components/layout/PropertyContext'
import { confirmAction } from '@/components/ui/AppDialogs'
import { followUpEdits, formatFollowUpDelay, type FollowUpEdit } from '@/utils/services/follow-up-editor'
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
function message(text: string, property: string) {
  const tokens: Record<string, string> = {
    first_name: 'Jamie',
    last_name: 'Lee',
    property_name: property,
    tour_link: '[tour link]',
  }
  return text.replace(/\{\{(\w+)\}\}|\{(\w+)\}/g, (token, pair, single) =>
    Object.hasOwn(tokens, pair || single) ? tokens[pair || single] : token,
  )
}

function editableSteps(row: Workflow, templates: Template[]): FollowUpEdit[] | null {
  const result: FollowUpEdit[] = []
  if (!row.steps?.length) return null
  for (const step of row.steps) {
    const delayMinutes = Math.round(step.delay_hours * 60)
    if (step.action === 'wait') {
      result.push({ action: 'wait', delayMinutes })
      continue
    }
    const template = templates.find((t) => t.slug === step.template_slug && t.channel === step.action)
    if (!template?.is_active) return null
    const body = template.body
    if (step.action === 'sms') result.push({ action: 'sms', delayMinutes, body })
    else if (step.action === 'email')
      result.push({ action: 'email', delayMinutes, body, subject: template.subject || '' })
    else return null
  }
  return result
}

function DraftEditor({
  initial,
  busy,
  error,
  name,
  onSave,
  onCancel,
}: {
  initial: FollowUpEdit[]
  busy: boolean
  error: string
  name: string
  onSave: (edits: FollowUpEdit[]) => void
  onCancel: () => void
}) {
  const [edits, setEdits] = useState(initial)
  const parsed = followUpEdits.safeParse(edits)
  const changed = parsed.success && JSON.stringify(parsed.data) !== JSON.stringify(initial)
  const field = 'mt-1 block w-full rounded-md border border-border bg-background px-3 py-2'
  function update(index: number, next: FollowUpEdit) {
    setEdits((current) => current.map((step, i) => (i === index ? next : step)))
  }
  return (
    <form
      className="my-4 space-y-4 text-sm"
      onSubmit={(event) => {
        event.preventDefault()
        if (parsed.success && changed) onSave(parsed.data)
      }}
    >
      <p>Use any of these fields for personalization.</p>
      <p className="flex flex-wrap gap-2">
        {['{first_name}', '{last_name}', '{property_name}', '{tour_link}'].map((token) => (
          <code className="rounded bg-muted px-2 py-1" key={token}>
            {token}
          </code>
        ))}
      </p>
      {edits.map((step, i) => (
        <fieldset key={i} className="min-w-0 space-y-3 rounded-lg border border-border p-3" disabled={busy}>
          <legend className="px-1 font-semibold">
            {i + 1}. {step.action.toUpperCase()}
            {Number.isInteger(step.delayMinutes) && step.delayMinutes >= 0 && step.delayMinutes <= 43200
              ? ' · ' + formatFollowUpDelay(step.delayMinutes)
              : ''}
          </legend>
          <label className="block max-w-sm">
            Minutes after {i === 0 ? 'enrollment' : 'the previous step'}
            <input
              type="number"
              className={field}
              min={0}
              max={43200}
              step={1}
              required
              value={Number.isFinite(step.delayMinutes) ? step.delayMinutes : ''}
              onChange={(event) => update(i, { ...step, delayMinutes: event.currentTarget.valueAsNumber })}
            />
          </label>
          {step.action === 'email' && (
            <label className="block">
              Subject
              <input
                className={field}
                required
                maxLength={200}
                value={step.subject}
                onChange={(event) => update(i, { ...step, subject: event.target.value })}
              />
            </label>
          )}
          {step.action !== 'wait' && (
            <>
              <label className="block">
                Message
                <textarea
                  className={field}
                  required
                  maxLength={step.action === 'sms' ? 1600 : 10000}
                  rows={step.action === 'sms' ? 3 : 7}
                  value={step.body}
                  onChange={(event) => update(i, { ...step, body: event.target.value })}
                />
              </label>
              <div className="break-words rounded-md bg-muted p-3">
                <p className="mb-1 text-xs text-muted-foreground">Preview for Jamie Lee</p>
                {step.action === 'email' && <p className="font-semibold">{message(step.subject, name)}</p>}
                <p className="whitespace-pre-wrap">{message(step.body, name)}</p>
              </div>
            </>
          )}
        </fieldset>
      ))}
      {!parsed.success && (
        <p role="alert" className="text-amber-800">
          Step {Number(parsed.error.issues[0].path[0] ?? 0) + 1} ·{' '}
          {parsed.error.issues[0].path[1] === 'delayMinutes'
            ? 'Enter a whole number of minutes from 0 to 43,200.'
            : parsed.error.issues[0].message}
        </p>
      )}
      <p>Saving keeps this sequence inactive. Review and activate it separately to allow delivery.</p>
      {error && (
        <p role="alert" className="text-amber-800">
          {error} Cancel editing to refresh.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button className="console-action console-action-primary" disabled={busy || !!error || !changed}>
          Save draft
        </button>
        <button className="console-action" type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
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
  const [editing, setEditing] = useState<{ id: string; steps: FollowUpEdit[] } | null>(null)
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

  async function decide(
    action: 'draft' | 'edit' | 'activate' | 'pause',
    rows: Workflow[],
    edits?: FollowUpEdit[],
  ) {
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
            formatFollowUpDelay(Math.round((row.steps[0]?.delay_hours || 0) * 60)),
        )
        .join('\n')
      if (
        !draft &&
        action !== 'edit' &&
        !(await confirmAction(
          name +
            '\n\n' +
            summary +
            '\n\n' +
            (activate
              ? 'Eligible leads can receive the messages shown, subject to consent, delivery pauses and stop conditions. Pause a sequence here to stop further automated delivery.'
              : 'This stops new enrollment and further automated delivery. Messages already submitted cannot be recalled.'),
          activate
            ? 'Activate ' + rows.length + ' follow-up' + (rows.length === 1 ? '' : 's')
            : 'Pause follow-up',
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
          action === 'edit'
            ? { propertyId: id, workflowIds: [rows[0].id], revision: workspace.revision, edits }
            : draft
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
      setEditing(null)
      setNotice(
        draft || action === 'edit'
          ? 'Saved as inactive. Review the saved messages before activating follow-up.'
          : activate
            ? 'Activation saved. Check individual leads for delivery status.'
            : 'Follow-up paused.',
      )
      await load()
    } catch (err) {
      if (alive.current) {
        const reason = err instanceof Error ? err.message : 'Decision unconfirmed.'
        setError(action === 'edit' ? reason : reason + ' Refresh before continuing.')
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
  const disabled = busy || !!error || !!editing || !workspace?.canManage
  return (
    <div className="mx-auto max-w-4xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Follow-up workflows</h1>
          <p>{name} · Automated texts and emails</p>
        </div>
        <button
          className="console-action"
          disabled={busy || !!editing}
          onClick={() => {
            setBusy(true)
            setError('')
            void load()
          }}
        >
          Refresh
        </button>
      </header>
      {error && !editing && (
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
                : 'Pause a sequence before editing. Only inactive sequences without active or paused leads can be edited.'}{' '}
              Texts require recorded consent. Timing starts at enrollment, then after each preceding step.
            </p>
            <p className="text-muted-foreground">
              Example recipient Jamie Lee · Links use this community’s saved destination.
            </p>
          </div>
          {rows.map((row) => (
            <article
              key={row.id || row.trigger_on}
              className="rounded-xl border border-border bg-card p-4 sm:p-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold">{row.name}</h2>
                <span className="rounded-full bg-muted px-3 py-1 text-sm">
                  {defaults ? 'Example' : row.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>
              <p className="mt-1 text-sm">{audience[row.trigger_on] || row.trigger_on}</p>
              {row.id && editing?.id === row.id ? (
                <DraftEditor
                  error={error}
                  initial={editing.steps}
                  busy={busy}
                  name={name}
                  onSave={(edits) => void decide('edit', [row], edits)}
                  onCancel={() => setEditing(null)}
                />
              ) : (
                <ol className="my-4 divide-y divide-border">
                  {row.steps?.map((step, i) => {
                    const template = templates.find(
                      (t) => t.slug === step.template_slug && t.channel === step.action,
                    )
                    return (
                      <li key={step.id} className="space-y-2 py-3 text-sm">
                        <p className="font-medium">
                          {i + 1}. {formatFollowUpDelay(Math.round(step.delay_hours * 60))} ·{' '}
                          {step.action.toUpperCase()}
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
                            <p className="text-amber-800">
                              Message missing or inactive. Review before activation.
                            </p>
                          ))}
                      </li>
                    )
                  })}
                </ol>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm">
                  Stops at{' '}
                  {row.exit_conditions?.map((status) => leadStage(status, transaction)).join(', ') ||
                    'the final step'}
                  .
                </p>
                {!defaults && editing?.id !== row.id && (
                  <div className="flex flex-wrap gap-2">
                    {!row.is_active && workspace.canManage && (
                      <button
                        className="console-action"
                        disabled={disabled || !editableSteps(row, templates)}
                        onClick={() => {
                          const steps = editableSteps(row, templates)
                          if (!row.id || !steps) return
                          setNotice('')
                          setEditing({ id: row.id, steps })
                        }}
                      >
                        Edit messages and timing
                      </button>
                    )}
                    <button
                      className="console-action"
                      disabled={disabled}
                      onClick={() => void decide(row.is_active ? 'pause' : 'activate', [row])}
                    >
                      {row.is_active ? 'Pause follow-up' : 'Activate follow-up'}
                    </button>
                  </div>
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
