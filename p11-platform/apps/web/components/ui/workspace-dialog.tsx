'use client'

import { useLayoutEffect, useRef, type ReactNode } from 'react'

/** Native modality makes the rest of the console inert and restores the opener on close. */
export function WorkspaceDialog({label, children, onDismiss, className = ''}: {
  label: string
  children: ReactNode
  onDismiss: () => void
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const first = dialog.querySelector<HTMLElement>('h2, h3')
    if (first) {
      first.tabIndex = -1
      first.focus({preventScroll:true})
    }
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={label} onCancel={event => {event.preventDefault(); onDismiss()}}
    className={'border-0 bg-white text-slate-900 shadow-2xl backdrop:bg-black/40 ' + className}>
    {children}
  </dialog>
}
