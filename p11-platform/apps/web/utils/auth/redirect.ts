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

const recordId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

// Only restore each workflow's recognized filters on its own page.
function isWorkflowParameter(path: string, key: string, value: string) {
  if (key === "fromPortfolio") return path.startsWith("/dashboard") && value === "1";
  switch (path) {
    case "/dashboard/leads":
      return key === "queue" && value === "new";
    case "/dashboard/lumaleasing":
      return key === "filter" && value === "needs-reply";
    case "/dashboard/properties/new":
      return key === "resume" && recordId.test(value);
    case "/dashboard/portfolio":
      return key === "source" && value === "campaigns";
    case "/dashboard/community":
      if (key === "sourceView") return ["text", "websites", "files", "uses"].includes(value);
      if (key === "reviewMaterial" && value === "all") return true;
      return ["knowledgeExtraction", "reviewMaterial", "reviewVersion"].includes(key) && recordId.test(value);
    default:
      return false;
  }
}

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
      if (val.length > 200 || query.has(key)) continue;
      if (permitted.has(key) || isWorkflowParameter(path, key, val)) query.set(key, val);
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
