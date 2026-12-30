import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";
import {
  validatePropertyAccess,
  validatePropertyManagerAccess,
} from "@/utils/services/auth-guard";
import {
  payloadSchemas,
  factUsable,
  type Command,
  type Document,
  type Kind,
  type Recommendation,
} from "./contracts";
export const REQUEST_CONFLICT_MESSAGE = "This request already belongs to another decision.";
export class IntelligenceError extends Error {
  constructor(
    message: string,
    readonly status = 503,
  ) {
    super(message);
  }
}
// Strict domain projection of the generated tables; SQL constraints and payload schemas enforce these unions.
type Domain = {
  public: {
    Tables: {
      property_intelligence_documents: {
        Row: Document & {
          org_id: string;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      property_intelligence_changes: {
        Row: {
          id: string;
          property_id: string;
          org_id: string;
          actor_id: string;
          input: unknown;
          before_value: unknown;
          after_value: unknown;
          created_at: string;
        };
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
};
export const intelligenceDb = () =>
  createServiceClient() as unknown as SupabaseClient<Domain>;
export async function intelligenceActor(propertyId: string, manage = false) {
  const {
    data: { user },
    error,
  } = await (await createClient()).auth.getUser();
  if (error || !user) throw new IntelligenceError("Please sign in.", 401);
  const membership = await createServiceClient().rpc("team_member_view", {
    p_id: user.id,
  });
  if (
    membership.error ||
    !membership.data ||
    typeof membership.data !== "object" ||
    Array.isArray(membership.data) ||
    membership.data.accessBlocked !== false
  )
    throw new IntelligenceError("Workspace access is unavailable.", 403);
  const access = await (
    manage ? validatePropertyManagerAccess : validatePropertyAccess
  )(user.id, propertyId);
  if (!access.authorized)
    throw new IntelligenceError(
      "This property is not available to your account.",
      403,
    );
  return user.id;
}
/** Resolves the owning organization of a property from the service-role source of truth. */
export async function readPropertyOrgId(propertyId: string): Promise<string> {
  const r = await createServiceClient()
    .from("properties")
    .select("org_id")
    .eq("id", propertyId)
    .maybeSingle();
  const orgId = (r.data as { org_id?: unknown } | null)?.org_id;
  if (r.error || typeof orgId !== "string" || !orgId)
    throw new IntelligenceError("This property is not available.", 404);
  return orgId;
}
/** Service-role read, always bound to both the property and its verified organization. */
export async function readDocuments(propertyId: string, kinds?: Kind[], orgId?: string) {
  const verifiedOrgId = orgId ?? (await readPropertyOrgId(propertyId));
  let q = intelligenceDb()
    .from("property_intelligence_documents")
    .select("*")
    .eq("property_id", propertyId)
    .eq("org_id", verifiedOrgId);
  q = q.order("updated_at", { ascending: false }).limit(1001);
  if (kinds) q = q.in("kind", kinds);
  const r = await q;
  if (r.error)
    throw new IntelligenceError("Property intelligence could not be loaded.");
  if ((r.data?.length ?? 0) > 1000)
    throw new IntelligenceError(
      "This property exceeds the current workspace limit. Narrow the archive before continuing.",
      422,
    );
  // Defense in depth: never return a row outside the verified property and organization.
  return (r.data ?? []).filter(
    (d) => d.property_id === propertyId && d.org_id === verifiedOrgId,
  );
}
// Key-order-independent comparison for saved JSON provenance (jsonb does not keep key order).
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
const protectedRecommendationFields = [
  'title', 'rationale', 'targetMetric', 'executionType', 'confidence', 'evidence', 'sourceAnalysis', 'decision',
] as const satisfies ReadonlyArray<keyof Recommendation>;
async function priorDecisionPayload(propertyId: string, key: string, orgId: string) {
  const existing = (await readDocuments(propertyId, ['recommendation'], orgId)).find(
    (d) => d.kind === 'recommendation' && d.key === key && d.property_id === propertyId && d.org_id === orgId,
  );
  if (!existing) throw new IntelligenceError('Create recommendation decisions from an AI analysis card.', 409);
  const prior = payloadSchemas.recommendation.safeParse(existing.payload);
  if (!prior.success || !prior.data.sourceAnalysis || !prior.data.decision)
    throw new IntelligenceError('Saved AI provenance cannot be altered.', 409);
  return { status: existing.status, data: prior.data as Recommendation & Required<Pick<Recommendation, 'sourceAnalysis' | 'decision'>> };
}
// A manual save or approval whose response was lost must replay under its original id even after
// the decision has moved on. Returns true when this actor already recorded exactly this command for
// this property; a different command under the same id is a conflict. decide_property_intelligence
// still performs the authoritative replay under its advisory lock.
async function recordedManualRequest(requestId: string, propertyId: string, orgId: string, actor: string, command: Omit<Command, 'requestId' | 'propertyId'>) {
  const r = await intelligenceDb().from('property_intelligence_changes')
    .select('id,property_id,org_id,actor_id,input').eq('id', requestId).eq('property_id', propertyId)
    .eq('org_id', orgId).eq('actor_id', actor).maybeSingle();
  if (r.error)
    throw new IntelligenceError('The save could not be confirmed. Retry the same request to retrieve its result.');
  // Defense in depth: a row outside this property, organization or actor is never a replay.
  if (!r.data || r.data.property_id !== propertyId || r.data.org_id !== orgId || r.data.actor_id !== actor) return false;
  // Compare as serialized JSON, the shape the change ledger stores.
  if (canonical(r.data.input) !== canonical(JSON.parse(JSON.stringify(command))))
    throw new IntelligenceError(REQUEST_CONFLICT_MESSAGE, 409);
  return true;
}
export async function saveDocument(actor: string, input: Command, options?: { aiGeneration?: true; allowDecisionRecord?: true }) {
  const { requestId, propertyId, ...command } = input;
  // Generated analysis snapshots are immutable evidence: no manual save or lifecycle change.
  if (command.kind === 'recommendation' && !options?.aiGeneration && command.key.startsWith('ai-recommendations:'))
    throw new IntelligenceError('Refresh AI recommendations to create a new analysis. Generated snapshots cannot be modified manually.', 409);
  const manualDecisionRequest = command.kind === 'recommendation' && !options?.allowDecisionRecord &&
    command.key.startsWith('rec-decision:') && (command.operation === 'save' || command.operation === 'approve');
  let replayingManualRequest = false;
  // Resolve the owning organization once so every replay and prior-decision read is org-scoped.
  const manualOrgId = manualDecisionRequest ? await readPropertyOrgId(propertyId) : null;
  if (command.operation === "save") {
    const manualPayload = command.payload && typeof command.payload === 'object' ? command.payload : null;
    if (command.kind === 'recommendation' && !options?.aiGeneration && manualPayload && 'generation' in manualPayload) {
      throw new IntelligenceError('Refresh AI recommendations to create a new analysis. Generated evidence cannot be edited manually.', 409);
    }
    const parsed = payloadSchemas[command.kind].safeParse(command.payload);
    if (!parsed.success)
      throw new IntelligenceError(
        parsed.error.issues.map((i) => i.message).join(" "),
        400,
      );
    command.payload = parsed.data;
    // Outcome direction is reserved for a verified measure transition, never a manual or decision save.
    if (command.kind === 'recommendation' && !options?.aiGeneration && (parsed.data as Recommendation).outcomeDirection != null)
      throw new IntelligenceError('Record an outcome direction only with a measured result.', 409);
    if (command.kind === 'recommendation' && 'outcomeDirection' in (parsed.data as Recommendation)) {
      const { outcomeDirection: _omit, ...rest } = parsed.data as Recommendation;
      void _omit;
      command.payload = rest;
    }
    if (manualDecisionRequest)
      replayingManualRequest = await recordedManualRequest(requestId, propertyId, manualOrgId!, actor, command);
    if (command.kind === 'recommendation' && !options?.allowDecisionRecord && !replayingManualRequest) {
      const value = parsed.data as Recommendation;
      if (command.key.startsWith('rec-decision:')) {
        // Manual edits may update only the allowlisted plan fields of proposed work. The
        // payload is rebuilt on the server from the saved decision, never trusted from the client.
        const prior = await priorDecisionPayload(propertyId, command.key, manualOrgId ?? await readPropertyOrgId(propertyId));
        if (!['draft', 'approved'].includes(prior.status) || prior.data.decision.disposition !== 'proposed_work')
          throw new IntelligenceError('Only adopted proposed work can be edited. Record a new decision from the AI analysis card.', 409);
        if (protectedRecommendationFields.some((field) => canonical(value[field]) !== canonical(prior.data[field])))
          throw new IntelligenceError('Saved AI provenance cannot be altered.', 409);
        if (value.result.trim() !== '' || value.measurementEvent !== null)
          throw new IntelligenceError('Record a measured result only after implementation.', 409);
        const { outcomeDirection: _priorOutcome, ...priorData } = prior.data;
        void _priorOutcome;
        command.payload = {
          ...priorData,
          owner: value.owner, basecampUrl: value.basecampUrl, releaseEvent: value.releaseEvent,
          expectedImpact: value.expectedImpact, rollback: value.rollback,
          result: '', measurementEvent: null,
        };
      } else if (value.sourceAnalysis || value.decision) {
        throw new IntelligenceError('Recommendation provenance can only be created from an AI analysis card.', 409);
      }
    }
    if (
      command.kind === "fact" &&
      "field" in parsed.data &&
      command.key !== parsed.data.field
    )
      throw new IntelligenceError(
        "The fact identity does not match its field.",
        400,
      );
  }
  if (command.kind === 'recommendation' && !options?.allowDecisionRecord && command.key.startsWith('rec-decision:')) {
    if (command.operation === 'dismiss')
      throw new IntelligenceError('Record recommendation rejections through the decision action so the rejection reason is saved.', 409);
    if (command.operation === 'approve' && manualDecisionRequest)
      replayingManualRequest = await recordedManualRequest(requestId, propertyId, manualOrgId!, actor, command);
    if (command.operation === 'approve' && !replayingManualRequest) {
      const prior = await priorDecisionPayload(propertyId, command.key, manualOrgId ?? await readPropertyOrgId(propertyId)).catch(() => null);
      if (!prior || prior.status !== 'draft' || prior.data.decision.disposition !== 'proposed_work')
        throw new IntelligenceError('Adopt this recommendation as proposed work before approving it.', 409);
    }
  }
  if (command.operation === "measure") {
    const docs = await readDocuments(propertyId);
    const doc = docs.find(
      (d) => d.kind === command.kind && d.key === command.key,
    );
    if (!doc) throw new IntelligenceError("Saved item not found.", 404);
    if (command.kind === "experiment") {
      const { evaluateExperiment, approvedObservations } =
        await import("./analysis");
      const result = evaluateExperiment(doc, approvedObservations(docs));
      if (!result.ready)
        throw new IntelligenceError(
          "Complete the registered period and minimum sample before recording a result.",
          409,
        );
      command.payload = { evaluation: result };
    } else if (command.kind === "recommendation") {
      const p = payloadSchemas.recommendation.parse(command.payload);
      if (!p.result.trim() || !p.measurementEvent)
        throw new IntelligenceError(
          "Describe the observed result and select its confirmed measurement action.",
          400,
        );
      command.payload = {
        result: p.result,
        measurementEvent: p.measurementEvent,
        ...(p.outcomeDirection ? { outcomeDirection: p.outcomeDirection } : {}),
      };
    }
  }
  const rpc = createServiceClient() as unknown as {
    rpc: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{
      data: {
        state: string;
        document: Document;
      } | null;
      error: unknown;
    }>;
  };
  const r = await rpc.rpc("decide_property_intelligence", {
    p_id: requestId,
    p_actor_id: actor,
    p_property_id: propertyId,
    p_input: command,
  });
  if (r.error || !r.data)
    throw new IntelligenceError(
      "The save could not be confirmed. Retry the same request to retrieve its result.",
    );
  const messages: Record<string, string> = {
    changed: "This item changed. Refresh before saving.",
    locked: "Unlock this approved fact before editing it.",
    frozen:
      "This approved experiment or completed recommendation is frozen. Create a new version.",
    forbidden: "Manager access is required.",
    request_conflict: REQUEST_CONFLICT_MESSAGE,
    preregister_required:
      "Register the experiment before its measurement period begins.",
    invalid_evidence: "Select a confirmed action from this property.",
    invalid_transition: "This item is not at the required review step.",
  };
  if (!["saved", "replayed"].includes(r.data.state))
    throw new IntelligenceError(
      messages[r.data.state] ?? "Review the required fields.",
      r.data.state === "forbidden" ? 403 : 409,
    );
  const verifiedOrgId = manualOrgId ?? await readPropertyOrgId(propertyId);
  const returnedDoc = r.data.document as (Document & { org_id?: unknown }) | undefined;
  if (!returnedDoc || returnedDoc.property_id !== propertyId || returnedDoc.org_id !== verifiedOrgId)
    throw new IntelligenceError(REQUEST_CONFLICT_MESSAGE, 409);
  return r.data;
}
export async function canonicalInformation(
  propertyId: string,
  audience: "public" | "portal" = "public",
) {
  const docs = await readDocuments(propertyId, ["fact", "creative"]);
  const facts = docs.filter(
    (d) => d.kind === "fact" && factUsable(d, audience),
  );
  const creative =
    docs.find((d) => d.kind === "creative" && d.status === "approved") ?? null;
  return {
    facts: facts.map((d) => ({
      id: d.id,
      revision: d.revision,
      ...payloadSchemas.fact.parse(d.payload),
      locked: d.locked,
    })),
    creative: audience === "public" ? creative : null,
    excludedFacts: docs.filter(
      (d) => d.kind === "fact" && !factUsable(d, audience),
    ).length,
  };
}
