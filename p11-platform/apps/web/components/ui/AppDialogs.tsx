'use client'

import { useEffect, useRef, useSyncExternalStore } from 'react'

type Entry =
  | { id: number; kind: 'notice'; message: string }
  | { id: number; kind: 'confirm'; message: string; confirmLabel: string; resolve: (value: boolean) => void }

let entries: Entry[] = []
let nextId = 1
const listeners = new Set<() => void>()
function publish(next: Entry[]) {
  entries = next
  listeners.forEach((listener) => listener())
}
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const serverSnapshot: Entry[] = []

/** Shows a message in the console's own dialog. Replaces the browser's alert(). */
export function notify(message: string) {
  publish([...entries, { id: nextId++, kind: 'notice', message }])
}

/** Asks the person to confirm an action. Replaces the browser's confirm(). */
export function confirmAction(message: string, confirmLabel = 'Confirm'): Promise<boolean> {
  return new Promise((resolve) => {
    publish([...entries, { id: nextId++, kind: 'confirm', message, confirmLabel, resolve }])
  })
}

/** Mount once in the console layout. */
export function AppDialogHost() {
  const queue = useSyncExternalStore(subscribe, () => entries, () => serverSnapshot)
  const current = queue[0]
  const cancel = useRef<HTMLButtonElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const restore = useRef<HTMLElement | null>(null)

  function close(result: boolean) {
    if (!current) return
    if (current.kind === 'confirm') current.resolve(result)
    publish(entries.filter((entry) => entry.id !== current.id))
  }
  useEffect(() => {
    if (!current) { restore.current?.focus(); restore.current = null; return }
    if (!restore.current) restore.current = document.activeElement as HTMLElement | null
    if (current.kind === 'confirm') cancel.current?.focus()
    else primary.current?.focus()
  }, [current])

  if (!current) return null
  return (
    <div className="fixed inset-0 z-[80] grid place-items-center bg-black/40 p-4"
      onMouseDown={(event) => { if (event.target === event.currentTarget) close(false) }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') { event.preventDefault(); close(false) }
        if (event.key === 'Tab') {
          const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }
      }}>
      <section role="alertdialog" aria-describedby="console-dialog-body" aria-modal="true" aria-label={current.kind === 'confirm' ? 'Confirm' : 'Notice'}
        className="max-h-[90dvh] overflow-y-auto w-full max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xl">
        <p id="console-dialog-body" className="break-words whitespace-pre-wrap text-base leading-relaxed">{current.message}</p>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          {current.kind === 'confirm' && <button ref={cancel} type="button" className="console-action" onClick={() => close(false)}>Cancel</button>}
          <button ref={primary} type="button" className="console-action console-action-primary" onClick={() => close(true)}>
            {current.kind === 'confirm' ? current.confirmLabel : 'OK'}
          </button>
        </div>
      </section>
    </div>
  )
}
