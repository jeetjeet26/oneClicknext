'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { confirmAction } from '@/components/ui/AppDialogs'

// Different editors may be mounted together. Closing one never silences the others.
const active = new Set<symbol>()
let asking = false
export async function mayLeaveEditor(destination: string) {
  if (!active.size) return true
  if (asking) return false
  asking = true
  try {
    return await confirmAction(
      'You have unsaved changes. Cancel to keep editing or discard the changes to ' + destination + '.',
      'Discard and continue',
    )
  } finally {
    asking = false
  }
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    const token = Symbol()
    active.add(token)
    function unload(e: BeforeUnloadEvent) {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', unload)
    return () => {
      active.delete(token)
      window.removeEventListener('beforeunload', unload)
    }
  }, [dirty])
}

export function useDashboardLinkGuard() {
  const router = useRouter()
  useEffect(() => {
    function intercept(e: MouseEvent) {
      if (!active.size || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
        return
      const link = e.target instanceof Element && e.target.closest<HTMLAnchorElement>('a[href]')
      if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return
      const target = new URL(link.href, location.href)
      if (target.origin !== location.origin || !/^\/dashboard(?:\/|$)/.test(target.pathname)) return
      if (target.pathname === location.pathname && target.search === location.search) return
      e.preventDefault()
      e.stopPropagation()
      void mayLeaveEditor('open another page').then((ok) => {
        if (ok) router.push(target.pathname + target.search + target.hash)
      })
    }
    document.addEventListener('click', intercept, true)
    return () => document.removeEventListener('click', intercept, true)
  }, [router])
}
