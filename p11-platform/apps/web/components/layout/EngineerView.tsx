'use client'

import { createContext, useContext, type ReactNode } from 'react'

const EngineerViewContext = createContext(false)

/**
 * Engineer view shows the system's internal details: request logs, versions,
 * references and limits. It is switched on per account by an administrator-controlled
 * flag (`engineer_view` in the account's app metadata), never by role, so every
 * other team member keeps full product access without seeing these notes.
 */
export function EngineerViewProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  return <EngineerViewContext.Provider value={enabled}>{children}</EngineerViewContext.Provider>
}

export function useEngineerView() {
  return useContext(EngineerViewContext)
}

/** Renders its children only for an account with engineer view. */
export function EngineerOnly({ children }: { children: ReactNode }) {
  return useEngineerView() ? <>{children}</> : null
}
