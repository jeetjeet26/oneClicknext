'use client'

import { useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { addUtcDays, completedPeriod, isoDay } from '@/utils/analytics/reporting-period'
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog'

export type DateRange = { start: string; end: string; label: string }

function presets() {
  const today = isoDay(new Date())
  const month = today.slice(0, 7) + '-01'
  const lastMonthEnd = addUtcDays(month, -1)
  const quarterStart = Date.UTC(Number(today.slice(0, 4)), Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3, 1)
  const quarter = isoDay(new Date(quarterStart))
  const previousQuarter = new Date(quarter)
  previousQuarter.setUTCMonth(previousQuarter.getUTCMonth() - 3)
  return [
    ...[7, 14, 30, 90].map(days => ({ label: `Last ${days} completed days`, ...completedPeriod(days) })),
    { label: 'Last month', start: lastMonthEnd.slice(0, 7) + '-01', end: lastMonthEnd },
    { label: 'Last quarter', start: isoDay(previousQuarter), end: addUtcDays(quarter, -1) },
    { label: 'This month · live', start: month, end: today },
    { label: 'This quarter · live', start: quarter, end: today },
    { label: 'Year to date · live', start: today.slice(0, 4) + '-01', end: today },
    ...[7, 14, 30, 90].map(days => ({ label: `Last ${days} days · live`, start: addUtcDays(today, 1 - days), end: today })),
  ]
}

export function DateRangePicker({ value, onChange }: { value: DateRange; onChange: (range: DateRange) => void }) {
  const [open, setOpen] = useState(false)
  const [start, setStart] = useState(value.start)
  const [end, setEnd] = useState(value.end)
  const today = isoDay(new Date())
  const options = presets()
  const match = options.find(p => p.start === value.start && p.end === value.end)
  const valid = start && end && start <= end && end <= today && end <= addUtcDays(start, 365)
  const apply = (range: DateRange) => { onChange(range); setOpen(false) }

  return <>
    <button className="console-action" type="button" aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { setStart(value.start); setEnd(value.end); setOpen(true) }}>
      <CalendarDays size={16} aria-hidden />{match?.label ?? 'Custom dates'}
    </button>
    <Dialog open={open} onOpenChange={setOpen}>
    <DialogContent aria-label="Reporting dates" className="max-h-[90dvh] max-w-lg space-y-4 overflow-y-auto p-5">
      <div className="flex items-center justify-between gap-3"><DialogTitle>Reporting dates</DialogTitle>
        <button type="button" className="console-action" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      <DialogDescription>UTC calendar dates. Live periods include today’s partial results.</DialogDescription>
      <form className="space-y-3" onSubmit={event => { event.preventDefault(); if (valid) apply({ start, end, label: 'Custom dates' }) }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <label>From<input type="date" required className="mt-1 block w-full min-w-0 rounded-lg border bg-background p-2" value={start} max={today} onChange={e => setStart(e.target.value)} /></label>
          <label>Through<input type="date" required className="mt-1 block w-full min-w-0 rounded-lg border bg-background p-2" value={end} min={start} max={today} onChange={e => setEnd(e.target.value)} /></label>
        </div>
        {!valid && <p role="status" className="text-sm">Choose a period of 1–366 days ending today or earlier.</p>}
        <button type="submit" className="console-action-primary" disabled={!valid}>Apply dates</button>
      </form>
      <div className="grid gap-2 sm:grid-cols-2">{options.map(option =>
        <button type="button" key={option.label} className="rounded-lg border p-2 text-left text-sm hover:bg-muted aria-pressed:bg-accent"
          aria-pressed={option === match} onClick={() => apply(option)}>
          {option.label}<span className="block text-xs text-muted-foreground">{option.start} – {option.end}</span>
        </button>)}</div>
    </DialogContent>
  </Dialog></>
}
