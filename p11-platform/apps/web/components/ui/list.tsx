'use client'

import type { ReactNode } from 'react'
import { useEngineerView } from '@/components/layout/EngineerView'

type Tone = 'neutral' | 'attention' | 'good' | 'bad' | 'info'
const tones: Record<Tone, string> = {
  neutral: 'bg-muted text-muted-foreground',
  attention: 'bg-amber-100 text-amber-900',
  good: 'bg-emerald-100 text-emerald-900',
  bad: 'bg-red-100 text-red-900',
  info: 'bg-blue-100 text-blue-900',
}

/** One short status word per row. Color carries meaning only: attention, good, bad, info. */
export function StatusChip({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
}

/** The one pager for every list: "1–25 of 40" with Previous and Next. Hidden when everything fits. */
export function Pager({ offset, pageSize, count, disabled, onChange, label = 'Pages' }: {
  offset: number; pageSize: number; count: number; disabled?: boolean; onChange: (offset: number) => void; label?: string
}) {
  if (count <= pageSize) return null
  const last = Math.min(offset + pageSize, count)
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-3 text-sm text-muted-foreground">
      <span className="tabular-nums">{offset + 1}–{last} of {count}</span>
      <span className="flex gap-2">
        <button type="button" className="console-action" disabled={disabled || offset === 0} onClick={() => onChange(Math.max(0, offset - pageSize))}>Previous</button>
        <button type="button" className="console-action" disabled={disabled || last >= count} onClick={() => onChange(offset + pageSize)}>Next</button>
      </span>
    </nav>
  )
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="console-empty"><strong>{title}</strong>{children && <p>{children}</p>}</div>
}

/** System diagnostics. Shown only to an account with engineer view, and closed by default. */
export function Troubleshooting({ title = 'Engineer notes', children }: { title?: string; children: ReactNode }) {
  const engineer = useEngineerView()
  if (!engineer) return null
  return (
    <details className="workspace-disclosure">
      <summary><span>{title}</span><span className="workspace-disclosure-description">System logs and checks, visible to engineer accounts only</span></summary>
      <div className="workspace-disclosure-body space-y-4">{children}</div>
    </details>
  )
}
