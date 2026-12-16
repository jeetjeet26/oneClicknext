'use client'
import { useEffect, useRef, type ReactNode } from 'react'

const labels: Record<string, string> = { organization: 'Organization', community: 'Community', contacts: 'Contacts', integrations: 'Goals', knowledge: 'Sources', review: 'Review' }

export function WizardLayout({ step, account = false, children, onReturn, busy }: {
  step: string; account?: boolean; children: ReactNode; onReturn?: (step: string) => void; busy?: boolean
}) {
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const heading = content.current?.querySelector('h1')
    if (heading) { heading.tabIndex = -1; heading.focus() }
  }, [step])
  const steps = Object.keys(labels).filter(key => account || key !== 'organization')
  return <div className="setup-shell min-h-screen bg-slate-50 px-4 py-8 text-slate-900"><div className="mx-auto max-w-4xl space-y-6">
    {step !== 'complete' && <nav aria-label="Setup progress">
      <ol className="flex flex-wrap gap-2 text-sm">{steps.map((key, index) => {
        const text = (index + 1) + '. ' + labels[key]
        const canReturn = onReturn && index < steps.indexOf(step)
        return <li key={key} aria-current={key === step ? 'step' : undefined}>
          {canReturn ? <button type="button" disabled={busy} onClick={() => onReturn(key)}
            className="rounded-lg border border-slate-300 px-3 py-2 underline underline-offset-4 disabled:opacity-50">{text}</button>
            : <span className={'block rounded-lg border px-3 py-2 ' + (key === step ? 'border-primary bg-white font-semibold text-primary' : 'border-transparent text-slate-600')}>{text}</span>}
        </li>
      })}</ol>
      {onReturn && steps.indexOf(step) > 0 && <p className="mt-2 text-sm">Select an earlier step to save your draft and return to it.</p>}
    </nav>}
    <div ref={content} className="space-y-4">{children}</div>
    <p className="text-center text-sm">P11 · Property operations and marketing</p>
  </div></div>
}
