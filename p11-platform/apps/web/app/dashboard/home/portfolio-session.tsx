'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { PortfolioSummary } from '@/utils/portfolio/attention'

type Recent = PortfolioSummary | null
const Session = createContext<[Recent, (next: Recent) => void]>([null, () => {}])
export const usePortfolioSession = () => useContext(Session)

// A short-lived view for soft navigation within the same authenticated layout.
// Never persist results in browser storage or share them across requests.
export function PortfolioSession({ children }: { children: ReactNode }) {
  const state = useState<Recent>(null)
  const [recent, remember] = state
  useEffect(() => {
    if (!recent) return
    const timer = window.setTimeout(() => remember(null), 120_000)
    return () => window.clearTimeout(timer)
  }, [recent, remember])
  return <Session.Provider value={state}>{children}</Session.Provider>
}
