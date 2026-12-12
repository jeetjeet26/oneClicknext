export const staffLanding = "/dashboard/home";

// Carry UI scope through password and OAuth callbacks without forwarding auth
// parameters, opaque invitation fragments, nested redirects or arbitrary input.
const permitted = new Set([
  "section", "tab", "propertyId", "setupPanel", "lead", "campaignId", "channel",
  "account", "compare", "start", "end", "days", "reportOffset", "productPage",
  "conversation", "conversationId", "offset", "beforeId", "product", "finding", "eventId",
  "knowledgeGroup", "knowledgeFile", "knowledgeSource", "knowledgeVersion",
  "knowledgeCapture", "assistantFactVersion", "unitReview", "unitVersion",
  "deliveryRecordId", "deliveryPropertyId", "assetId", "runId", "briefId",
  "brandCompetitorId", "brandRequestId", "brandSearchId", "searchCompetitorId",
  "batchId", "status", "sentiment", "sort", "type", "platform",
]);

export function localAuthRedirect(value: string | null) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return staffLanding;
  try {
    const url = new URL(value, "https://local.invalid");
    const path = url.pathname;
    if (url.origin !== "https://local.invalid" || path.startsWith("//")) return staffLanding;
    if (path === "/join/team" || path === "/join/client" || path === "/account/security" || path === "/onboarding") return path;
    if (!/^\/(dashboard|client|book-tour|lumaleasing)(\/|$)/.test(path)) return staffLanding;
    const query = new URLSearchParams();
    for (const [key, val] of url.searchParams) {
      if (permitted.has(key) && val.length <= 200 && !query.has(key)) query.set(key, val);
    }
    return path + (query.size ? "?" + query.toString() : "");
  } catch {
    return staffLanding;
  }
}

export function accountAuthRedirect(value: string | null, hasOrganization: boolean) {
  const target = localAuthRedirect(value);
  return hasOrganization || ["/join/team", "/join/client", "/account/security"].includes(target) ? target : "/onboarding";
}
