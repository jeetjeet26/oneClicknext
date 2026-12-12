'use client'

import { useEffect, useRef, type ReactNode } from 'react'

/** Keep the editor mounted while hidden so changing tabs doesn't throw away work. */
export function CreativeDialog({
  label,
  open = true,
  onDismiss,
  children,
}: {
  label: string
  open?: boolean
  onDismiss: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog || !open) return
    const focus = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (focus instanceof HTMLElement && focus.isConnected) focus.focus()
    }
  }, [open])
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault()
        onDismiss()
      }}
      className="m-auto max-h-[94dvh] w-[96vw] max-w-5xl overflow-y-auto rounded-2xl bg-white text-slate-900 shadow-xl backdrop:bg-black/50"
    >
      {children}
    </dialog>
  )
}
