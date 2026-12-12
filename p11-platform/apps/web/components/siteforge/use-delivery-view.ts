'use client'

import { useEffect, useState } from 'react'
import { type DeliveryView } from '@/utils/siteforge/packages/review-state'

export function useDeliveryView(propertyId: string, enabled: boolean) {
  const [view, setView] = useState<DeliveryView | null>(null)
  const [problem, setProblem] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      clearTimeout(timer)
      current?.abort()
      const request = new AbortController()
      current = request
      let pending = false
      try {
        const r = await fetch(
          '/api/siteforge/packages/delivery?propertyId=' + encodeURIComponent(propertyId),
          { signal: request.signal, cache: 'no-store' },
        )
        const data = await r.json()
        if (!r.ok || !Array.isArray(data.releases) || !Array.isArray(data.targets))
          throw Error(data.error || 'Delivery information is incomplete.')
        if (request.signal.aborted) return
        pending = data.releases.some((x: { state: string }) => x.state === 'running')
        setView(data)
        setProblem('')
      } catch (e) {
        if (request.signal.aborted) return
        setView(null)
        setProblem(e instanceof Error ? e.message : 'Delivery status unavailable.')
      }
      timer = setTimeout(load, pending ? 5000 : 30000)
    }
    void load()
    window.addEventListener('focus', load)
    return () => {
      current?.abort()
      clearTimeout(timer)
      window.removeEventListener('focus', load)
    }
  }, [propertyId, enabled, refresh])
  return {
    view,
    problem,
    reload: () => {
      setProblem('')
      setView(null)
      setRefresh((n) => n + 1)
    },
  }
}
