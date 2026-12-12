'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Search, X } from 'lucide-react'
import { usePropertyContext } from './PropertyContext'
import { ConsoleSearchWorkbench } from '@/components/search/ConsoleSearchWorkbench'
import { navigationGroups } from './navigation'

export function GlobalSearch() {
  return <SearchLauncher key={usePathname()} />
}

function SearchLauncher() {
  const { currentProperty, properties, loading } = usePropertyContext()
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState('')
  const [term, setTerm] = useState('')
  const panel = useRef<HTMLElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const selected = properties.find((p) => p.id === scope) ?? currentProperty
  const matches =
    term.trim().length < 2
      ? []
      : navigationGroups
          .flatMap((group) =>
            group.items.map((item) => ({
              ...item,
              scope: group.scope,
            })),
          )
          .filter((item) =>
            (item.label + ' ' + item.description).toLowerCase().includes(term.trim().toLowerCase()),
          )
          .slice(0, 4)

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (document.querySelector('[role="alertdialog"],dialog[open]')) return
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setScope('')
        setTerm('')
        setOpen((v) => !v)
      }
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  useEffect(() => {
    if (!open) {
      previous.current?.focus()
      previous.current = null
      return
    }
    previous.current ??= document.activeElement as HTMLElement | null
    const input = panel.current?.querySelector<HTMLInputElement>('input[aria-label="Search text"]')
    ;(input ?? panel.current?.querySelector('button'))?.focus()
  }, [open, selected.id])
  return (
    <>
      <button
        type="button"
        aria-label="Search console"
        title="Search records and pages (⌘ or Ctrl K)"
        onClick={() => {
          setTerm('')
          setScope('')
          setOpen(true)
        }}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg bg-muted px-3 text-sm"
      >
        <Search size={17} />
        <span className="hidden sm:inline">Search records</span>
        <kbd className="hidden rounded border border-input px-1.5 text-xs text-muted-foreground xl:inline">
          ⌘ K
        </kbd>
      </button>
      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/45 p-2 pt-4 sm:p-8"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setOpen(false)
          }}
        >
          <section
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label="Search console"
            className="max-h-[90dvh] w-full max-w-2xl overflow-y-auto rounded-xl bg-background p-5 text-foreground shadow-xl"
            onKeyDown={(e) => {
              if (e.key !== 'Tab') return
              const nodes = Array.from(
                e.currentTarget.querySelectorAll<HTMLElement>(
                  'button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],summary',
                ),
              ).filter((n) => n.getClientRects().length > 0)
              const first = nodes[0],
                last = nodes[nodes.length - 1]
              if (e.shiftKey && document.activeElement === first) {
                e.preventDefault()
                last?.focus()
              } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault()
                first?.focus()
              }
            }}
          >
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold">Search records</h2>
              <button aria-label="Close search" onClick={() => setOpen(false)} className="rounded p-3">
                <X size={20} />
              </button>
            </div>
            <label className="mb-3 block text-sm">
              Search in
              <select
                aria-label="Search property"
                value={selected.id}
                disabled={loading}
                onChange={(e) => {
                  setTerm('')
                  setScope(e.target.value)
                }}
                className="console-field mt-1"
              >
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            {selected.id !== currentProperty.id && (
              <p role="status" className="mb-3 text-sm text-muted-foreground">
                Your workspace remains on {currentProperty.name} until you open a destination.
              </p>
            )}
            {selected.id ? (
              <ConsoleSearchWorkbench
                key={selected.id}
                propertyId={selected.id}
                onQuery={setTerm}
                shortcuts={
                  matches.length ? (
                    <nav aria-label="Matching pages" className="flex flex-wrap gap-2">
                      {matches.map((item) => (
                        <Link
                          className="console-action"
                          key={item.href}
                          onClick={() => setOpen(false)}
                          href={
                            item.scope === 'community'
                              ? item.href + '?propertyId=' + encodeURIComponent(selected.id)
                              : item.href
                          }
                        >
                          {item.label} <ArrowUpRight size={15} aria-hidden="true" />
                        </Link>
                      ))}
                    </nav>
                  ) : null
                }
              />
            ) : (
              <p>Choose a community to search its records.</p>
            )}
          </section>
        </div>
      )}
    </>
  )
}
