import { createServiceClient } from '@/utils/supabase/admin'

// Typed wrappers for the Wave 2B SMS ledger RPCs. They are invoked through an
// untyped rpc view (like portalRpc/schedulingDb) until types/supabase.ts is
// regenerated from the migrated database.
export type SmsSourceKind = 'manual_sms' | 'workflow_sms' | 'tour_reminder_sms' | 'notice_sms'
export type SmsAttemptOutcome = 'accepted' | 'failed' | 'uncertain'

export type BeginSmsOutboundAttemptArgs = {
  dispatchId: string
  propertyId: string
  leadId: string
  sender: string
  recipient: string
  sourceKind: SmsSourceKind
}

export type FinishSmsOutboundAttemptArgs = {
  dispatchId: string
  state: SmsAttemptOutcome
  providerId?: string | null
  /** The assistant message an accepted manual send was logged as. */
  messageId?: string | null
}

export type RecordInboundSmsReplyArgs = {
  senders: string[]
  recipient: string
  messageId: string
  text: string
}

export type InboundSmsReplyResult =
  | { state: 'invalid' }
  | { state: 'replayed' }
  | { state: 'routed'; replyId: string }
  | { state: 'quarantined'; replyId: string; matchCount: number; blockerCount: number }

type RpcResult<T> = { data: T | null; error: { message?: string; code?: string } | null }
type SmsLedgerClient = {
  rpc: <T>(name: string, args: Record<string, unknown>) => PromiseLike<RpcResult<T>>
}

const smsLedgerDb = (db: unknown = createServiceClient()) => db as SmsLedgerClient

function callSmsRpc<T>(fn: string, args: Record<string, unknown>, db?: unknown) {
  return smsLedgerDb(db).rpc<T>(fn, args)
}

/** Records the pre-transport intent; call before the provider is contacted. */
export function beginSmsOutboundAttempt(args: BeginSmsOutboundAttemptArgs, db?: unknown) {
  return callSmsRpc<null>('begin_sms_outbound_attempt', {
    p_dispatch_id: args.dispatchId,
    p_property_id: args.propertyId,
    p_lead_id: args.leadId,
    p_sender: args.sender,
    p_recipient: args.recipient,
    p_source_kind: args.sourceKind,
  }, db)
}

/** Settles an attempt; 'accepted' requires the provider message id. */
export function finishSmsOutboundAttempt(args: FinishSmsOutboundAttemptArgs, db?: unknown) {
  return callSmsRpc<null>('finish_sms_outbound_attempt', {
    p_dispatch_id: args.dispatchId,
    p_state: args.state,
    p_provider_id: args.providerId ?? null,
    p_message_id: args.messageId ?? null,
  }, db)
}

/** Captures one inbound provider message across all of its destinations. */
export function recordInboundSmsReply(args: RecordInboundSmsReplyArgs, db?: unknown) {
  return callSmsRpc<InboundSmsReplyResult>('record_inbound_sms_reply', {
    p_senders: args.senders,
    p_recipient: args.recipient,
    p_message_id: args.messageId,
    p_text: args.text,
  }, db)
}
