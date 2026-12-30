// Pure race guard for client-side narrative drafting. A generated draft is applied only to the
// exact report revision, editing session and request generation that asked for it.

export const REPLACE_EDITS_PROMPT = 'Replace your unsaved edits with a generated draft?'

export type DraftTicket = { gen: number; reportId: string; revision: number }
export type DraftContext = { gen: number; reportId: string; revision: number; editing: string | null }

/** Starts a new request generation; every earlier ticket becomes stale. */
export function startDraft(currentGen: number, reportId: string, revision: number): DraftTicket {
  return { gen: currentGen + 1, reportId, revision }
}

/** Generation after an invalidating event (discard, review, typing, revision or report switch, unmount). */
export function invalidateDraft(currentGen: number): number {
  return currentGen + 1
}

/** True only when a response still belongs to the current request, report revision and editing session. */
export function isDraftCurrent(ticket: DraftTicket, context: DraftContext): boolean {
  return ticket.gen === context.gen && ticket.reportId === context.reportId && ticket.revision === context.revision &&
    (context.editing === null || context.editing === context.reportId)
}

/** Unsaved edits are never overwritten without explicit confirmation. */
export function draftRequestAction(dirty: boolean, confirmed: boolean): 'confirm' | 'fetch' {
  return dirty && !confirmed ? 'confirm' : 'fetch'
}
