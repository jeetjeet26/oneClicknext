import type { CommunityModel } from "@/utils/community-model";

export type OutcomeScope = "for_sale" | "rental" | "commercial_lease" | "mixed" | "other";
// Intelligence uses this classification to select residential comparisons as
// well as outcomes. A commercial lease must never select apartment pricing.
export function outcomeScope(model?: CommunityModel): Exclude<OutcomeScope, "commercial_lease"> {
  const scope = reportOutcomeScope(model);
  return scope === "commercial_lease" ? "other" : scope;
}
export function reportOutcomeScope(model?: CommunityModel): OutcomeScope {
  if (!model || model.source === "legacy_property_type") return "other";
  switch (model.transaction) {
    case "for_sale":
    case "rental":
    case "commercial_lease":
      return model.transaction;
    default:
      return "other";
  }
}
export function tracksLeases(scope: OutcomeScope) {
  return scope === "rental" || scope === "commercial_lease";
}
export function supportsOutcome(scope: OutcomeScope, stage: string) {
  if (stage === "contract" || stage === "closing") return scope === "for_sale";
  if (stage === "lease" || stage === "application") return tracksLeases(scope);
  return stage === "booked" || stage === "attended";
}
export function combinedScope(scopes: OutcomeScope[]): OutcomeScope {
  return new Set(scopes).size > 1 ? "mixed" : (scopes[0] ?? "other");
}
export function outcomeLabels(scope: OutcomeScope) {
  return tracksLeases(scope)
    ? { booked: "Tours booked", attended: "Tours attended" }
    : scope === "for_sale"
      ? { booked: "Appointments booked", attended: "Appointments attended" }
      : { booked: "Bookings", attended: "Visits attended" };
}

export function inquiryOutcomesHref(propertyId: string, lead?: string) {
  const params = new URLSearchParams({ propertyId, tab: "outcomes" });
  if (lead) params.set("lead", lead);
  return "/dashboard/delivery?" + params;
}
