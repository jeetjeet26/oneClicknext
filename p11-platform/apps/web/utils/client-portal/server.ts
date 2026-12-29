import { publishedCoverage, propertyCoverage } from "./coverage";
import { completedPeriod } from "@/utils/analytics/reporting-period";
import { communityModel } from "@/utils/community-model";
import { combinedScope, reportOutcomeScope } from "@/utils/delivery/outcome-scope";
import { reportingRows } from "@/utils/analytics/report-quality";
import type { Funnel, Goal, ReportEvidence } from "@/utils/delivery/contracts";
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/admin";
import { InventoryError } from "@/utils/knowledge/inventory";
import { readMarketingFacts } from "@/utils/analytics/read-marketing-facts";
import { biChannelTrend, buildBiReport, type BiReport, type BiSource } from "@/utils/analytics/report-data";
import { normalizeMarketingChannelId } from "@/utils/analytics/channel-identity";
import type { PortalScope, PortalData, ClientReport } from "./contracts";
import { visibleProducts } from "./products";
export { InventoryError as PortalError };
const WEBSITE_ANALYTICS_CHANNELS = new Set(["ga4", "google_analytics", "google_analytics_4", "googleanalytics"]);
export function isWebsiteAnalyticsChannel(channel: string | null | undefined) {
  return WEBSITE_ANALYTICS_CHANNELS.has(normalizeMarketingChannelId(channel).replace(/[\s-]+/g, "_"));
}
/**
 * Daily portal trend. Legacy impressions/clicks/spend stay identical to
 * report.timeSeries; ad and website (GA4 sessions are stored as impressions)
 * metrics are split so the two are never summed together. Only dates present
 * in report.timeSeries are emitted, so missing days are not invented as zero.
 */
export function buildPortalTrend(report: BiReport): PortalData["trend"] {
  const byDate = new Map(biChannelTrend(report).map((day) => [day.date, day.channels]));
  return report.timeSeries.map((d) => {
    let adClicks = 0, adImpressions = 0, adCents = 0, websiteSessions = 0;
    let hasAds = false, hasWebsite = false, adSpendKnown = true;
    for (const [channel, totals] of Object.entries(byDate.get(d.date) ?? {})) {
      if (isWebsiteAnalyticsChannel(channel)) {
        hasWebsite = true;
        websiteSessions += totals.impressions;
        continue;
      }
      hasAds = true;
      adClicks += totals.clicks;
      adImpressions += totals.impressions;
      if (totals.spend === null) adSpendKnown = false;
      else adCents += Math.round(totals.spend * 100);
    }
    return {
      date: d.date,
      impressions: d.impressions,
      clicks: d.clicks,
      spend: d.spend,
      adSpend: hasAds && adSpendKnown ? adCents / 100 : null,
      adClicks,
      adImpressions,
      websiteSessions,
      hasAds,
      hasWebsite,
    };
  });
}
type AttributedSourceRow = NonNullable<Funnel["attributedSources"]>[number];
const ATTRIBUTED_METRICS = ["inquiries", "booked", "attended", "applications", "leases"] as const;
/**
 * Portfolio attribution. Emitted only when every funnel carries
 * attributedSources: a legacy or mixed portfolio returns undefined so partial
 * attribution is never presented as complete.
 */
export function sumAttributedSources(funnels: Funnel[]): Funnel["attributedSources"] {
  if (!funnels.length || !funnels.every((f) => Array.isArray(f.attributedSources))) return undefined;
  const totals = new Map<string, AttributedSourceRow>();
  for (const f of funnels) {
    for (const row of f.attributedSources!) {
      // Case-insensitive: 'Google_Ads' and 'google_ads' are one source.
      const source = (row.source ?? "").trim().toLowerCase() || "unattributed";
      const key = `${row.attributed}:${source}`;
      let entry = totals.get(key);
      if (!entry) {
        entry = { source, attributed: row.attributed, inquiries: 0, booked: 0, attended: 0, applications: 0, leases: 0, contracts: 0, closings: 0 };
        totals.set(key, entry);
      }
      for (const metric of ATTRIBUTED_METRICS) entry[metric] += row[metric] ?? 0;
      // Contracts and closings stay unknown once any contributing row lacks them.
      for (const metric of ["contracts", "closings"] as const)
        entry[metric] = entry[metric] === undefined || row[metric] === undefined ? undefined : entry[metric]! + row[metric]!;
    }
  }
  return [...totals.values()]
    .map((row) => {
      const out = { ...row };
      if (out.contracts === undefined) delete out.contracts;
      if (out.closings === undefined) delete out.closings;
      return out;
    })
    .sort((a, b) => Number(b.attributed) - Number(a.attributed) || (a.source < b.source ? -1 : a.source > b.source ? 1 : 0));
}
export type IlsPackageRow = {
  id?: string;
  source: string;
  label: string;
  monthly_spend: number | string | null;
  effective_start: string;
  effective_end: string | null;
};
/** Canonical ILS source key, consistent with ils-comparison's ilsSourceKey. */
const ilsPackageSource = (value: string) =>
  normalizeMarketingChannelId((value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_"));
const DAY_MS = 86_400_000;
/** UTC calendar day number for a YYYY-MM-DD date (time parts ignored), or NaN. */
function utcDay(value: string | null | undefined): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  if (!match) return NaN;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return NaN;
  return date.getTime() / DAY_MS;
}
const PRORATION_DAYS = 30;
/**
 * ILS package spend for the reporting period by normalized source. Each
 * package contributes its monthly spend prorated by the inclusive UTC calendar
 * days it overlaps the period (a 30-day month equivalent). Spend sums in integer
 * cents; any overlapping package with unknown (null or invalid) spend keeps the
 * source's spend unknown rather than reporting $0.
 */
export function aggregateIlsPackages(
  rows: IlsPackageRow[],
  period: { start: string; end: string },
): NonNullable<PortalData["ilsPackages"]> {
  const periodStart = utcDay(period.start);
  const periodEnd = utcDay(period.end);
  if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd) || periodEnd < periodStart) return [];
  type Total = { label: string; labelStart: number; periodCents: number; monthlyCents: number; known: boolean; prorated: boolean };
  const totals = new Map<string, Total>();
  for (const row of rows) {
    const rowStart = utcDay(row.effective_start);
    const rowEnd = row.effective_end === null || row.effective_end === undefined ? periodEnd : utcDay(row.effective_end);
    const source = ilsPackageSource(row.source);
    const datesValid = Number.isFinite(rowStart) && Number.isFinite(rowEnd);
    const overlapDays = datesValid ? Math.min(rowEnd, periodEnd) - Math.max(rowStart, periodStart) + 1 : NaN;
    if (datesValid && overlapDays <= 0) continue;
    let entry = totals.get(source);
    if (!entry) {
      entry = { label: "", labelStart: -Infinity, periodCents: 0, monthlyCents: 0, known: true, prorated: false };
      totals.set(source, entry);
    }
    // The label of the most recently started package wins; ties break on label text.
    const label = (row.label ?? "").trim();
    const start = Number.isFinite(rowStart) ? rowStart : -Infinity;
    if (label && (!entry.label || start > entry.labelStart || (start === entry.labelStart && label < entry.label))) {
      entry.label = label;
      entry.labelStart = start;
    }
    if (!datesValid) {
      entry.known = false;
      continue;
    }
    if (overlapDays !== PRORATION_DAYS) entry.prorated = true;
    const raw = row.monthly_spend;
    const spend = raw === null || raw === undefined || (typeof raw === "string" && raw.trim() === "") ? NaN : Number(raw);
    if (!Number.isFinite(spend) || spend < 0) {
      entry.known = false;
      continue;
    }
    const monthlyCents = Math.round(spend * 100);
    const proratedCents = overlapDays === PRORATION_DAYS ? monthlyCents : Math.round((monthlyCents * overlapDays) / PRORATION_DAYS);
    const nextPeriod = entry.periodCents + proratedCents;
    const nextMonthly = entry.monthlyCents + monthlyCents;
    if (!Number.isSafeInteger(monthlyCents) || !Number.isSafeInteger(proratedCents) || !Number.isSafeInteger(nextPeriod) || !Number.isSafeInteger(nextMonthly)) {
      entry.known = false;
      continue;
    }
    entry.periodCents = nextPeriod;
    entry.monthlyCents = nextMonthly;
  }
  return [...totals.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([source, t]) => ({
      source,
      label: t.label || source,
      periodSpend: t.known ? t.periodCents / 100 : null,
      monthlySpend: t.known ? t.monthlyCents / 100 : null,
      prorated: t.prorated,
    }));
}
type IlsPage = { data: (IlsPackageRow & { id: string })[] | null; error: unknown; count?: number | null };
type IlsPackagesQuery = {
  eq: (column: string, value: string) => IlsPackagesQuery;
  in: (column: string, values: string[]) => IlsPackagesQuery;
  lte: (column: string, value: string) => IlsPackagesQuery;
  or: (filter: string) => IlsPackagesQuery;
  order: (column: string, options: { ascending: boolean }) => IlsPackagesQuery;
  range: (from: number, to: number) => PromiseLike<IlsPage>;
};
type IlsPackagesDb = {
  from: (table: "community_ils_packages") => {
    select: (columns: string, options?: { count: "exact" }) => IlsPackagesQuery;
  };
};
export const ILS_PACKAGE_PAGE_SIZE = 500;
const ILS_PACKAGE_COLUMNS = "id,source,label,monthly_spend,effective_start,effective_end";
/**
 * Packages overlapping [start, end] for the selected communities, read in
 * id-ordered pages and verified against the exact count. A failed, truncated
 * or inconsistent read returns undefined (spend unavailable) rather than a
 * partial or empty list that would read as "no ILS spend".
 */
export async function readIlsPackages(
  db: unknown,
  input: { orgId: string; propertyIds: string[]; start: string; end: string },
): Promise<PortalData["ilsPackages"]> {
  if (!input.propertyIds.length) return [];
  try {
    const page = (from: number) =>
      (db as IlsPackagesDb)
        .from("community_ils_packages")
        .select(ILS_PACKAGE_COLUMNS, { count: "exact" })
        .eq("org_id", input.orgId)
        .in("property_id", input.propertyIds)
        .lte("effective_start", input.end)
        .or(`effective_end.is.null,effective_end.gte.${input.start}`)
        .order("id", { ascending: true })
        .range(from, from + ILS_PACKAGE_PAGE_SIZE - 1);
    const rows: IlsPackageRow[] = [];
    const ids = new Set<string>();
    let expected: number | null = null;
    for (let from = 0; ; from += ILS_PACKAGE_PAGE_SIZE) {
      const { data, error, count } = await page(from);
      if (error || !Array.isArray(data)) {
        console.error("[client-portal] ILS packages unavailable", error);
        return undefined;
      }
      // Every page carries its own exact count; a missing count or one that
      // moved between pages (a concurrent insert or delete) means the pages
      // are not one consistent snapshot, so spend is reported as unavailable.
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        console.error("[client-portal] ILS packages unavailable: missing exact count");
        return undefined;
      }
      if (expected === null) expected = count;
      else if (count !== expected) {
        console.error("[client-portal] ILS packages unavailable: count changed between pages", { expected, count });
        return undefined;
      }
      for (const row of data) {
        if (!row?.id || ids.has(row.id)) {
          console.error("[client-portal] ILS packages unavailable: duplicate or missing id");
          return undefined;
        }
        ids.add(row.id);
        rows.push(row);
      }
      if (rows.length > expected!) break;
      if (data.length < ILS_PACKAGE_PAGE_SIZE || rows.length === expected) break;
    }
    if (rows.length !== expected) {
      console.error("[client-portal] ILS packages unavailable: count mismatch", { expected, fetched: rows.length });
      return undefined;
    }
    return aggregateIlsPackages(rows, { start: input.start, end: input.end });
  } catch (error) {
    console.error("[client-portal] ILS packages unavailable", error);
    return undefined;
  }
}
export type SavedPortalReportRow = {
  id: string;
  label: string;
  property_name: string;
  published_at: string;
  source: BiSource;
  summary: string;
  next_steps: string;
  evidence: ReportEvidence;
};
export function buildSavedClientReport(
  row: SavedPortalReportRow,
  outcomeScope: ClientReport["outcomeScope"],
): ClientReport {
  const built = buildBiReport(row.source);
  return {
    id: row.id,
    outcomeScope,
    name: row.label ?? "Monthly marketing report",
    propertyName: row.property_name,
    createdAt: row.published_at,
    start: built.dateRange.start,
    end: built.dateRange.end,
    totals: built.totals,
    records: built.coverage.records,
    summary: row.summary,
    nextSteps: row.next_steps,
    evidence: row.evidence,
    comparison: built.comparison,
    coverage: publishedCoverage(built.coverage),
    channels: built.channels,
  };
}
export const tokenHash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export async function portalActor() {
  const {
    data: { user },
    error,
  } = await (await createClient()).auth.getUser();
  if (error || !user)
    throw new InventoryError("Please sign in to continue.", 401);
  return user;
}
export async function portalRpc(name: string, args: Record<string, unknown>) {
  const db = createServiceClient() as unknown as {
    rpc: (
      n: string,
      a: Record<string, unknown>,
    ) => Promise<{ data: Record<string, unknown> | null; error: unknown }>;
  };
  const { data, error } = await db.rpc(name, args);
  if (error || !data)
    throw new InventoryError(
      "We couldn’t confirm this request. Refresh and try again.",
    );
  const messages: Record<string, string> = {
    forbidden: "This view is not available to your account.",
    recipient_required:
      "Sign in with the verified email address this invitation was created for.",
    unavailable:
      "This invitation is no longer available. Please ask your P11 team for a new link.",
    account_conflict:
      "Use a separate client account. This account already has workspace access.",
    already_exists:
      "This client already has access or a pending invitation. Review their entry below.",
    changed:
      "Access changed since you opened this page. Refresh before saving.",
    invalid_properties: "Choose properties that belong to your workspace.",
    request_conflict:
      "This request has already been used for a different decision.",
  };
  if (!["ready", "saved", "replayed", "joined"].includes(String(data.state)))
    throw new InventoryError(
      messages[String(data.state)] ||
        "Please review the details and try again.",
      ["forbidden", "recipient_required"].includes(String(data.state))
        ? 403
        : 409,
    );
  return data;
}
export async function clientScope(actor: string) {
  return (await portalRpc("read_client_portal_scope", {
    p_actor_id: actor,
  })) as unknown as PortalScope;
}
export async function clientLumaProperties(scope: PortalScope) {
  if (!visibleProducts(scope).includes("lumaleasing") || !scope.properties.length) return [];
  const { data, error } = await createServiceClient()
    .from("lumaleasing_config")
    .select("property_id,is_active")
    .in(
      "property_id",
      scope.properties.map((p) => p.id),
    );
  if (error || !data)
    throw new InventoryError(
      "Your chatbot access could not be loaded. Please try again.",
    );
  return scope.properties.flatMap((p) => {
    const config = data.find((c) => c.property_id === p.id);
    return config ? [{ ...p, active: config.is_active === true }] : [];
  });
}
export async function decideAccess(
  actor: string,
  command: Record<string, unknown>,
) {
  const { requestId, ...input } = command,
    token =
      command.operation === "invite" ? randomBytes(32).toString("hex") : null;
  const result = await portalRpc("decide_client_access", {
    p_id: requestId,
    p_actor_id: actor,
    p_input: input,
    ...(token ? { p_token_hash: tokenHash(token) } : {}),
  });
  return result.state === "saved" && token
    ? { ...result, invitationToken: token }
    : result;
}
export async function readPortal(
  actor: string,
  query: { propertyId?: string; days: number; reportOffset: number },
): Promise<PortalData> {
  const scope = await clientScope(actor);
  if (
    query.propertyId &&
    !scope.properties.some((p) => p.id === query.propertyId)
  )
    throw new InventoryError(
      "This property is not available to your account.",
      403,
    );
  const reporting = visibleProducts(scope).includes("reporting");
  const selected = scope.properties.filter(
    (p) => reporting && (!query.propertyId || p.id === query.propertyId),
  );
  const { start, end, priorStart, priorEnd } = completedPeriod(query.days);
  const db = createServiceClient();
  const [sources, published, chatbotProperties, models, ilsPackages] = await Promise.all([
    Promise.all(
      selected.map(async (p) => {
        const [current, previous, delivery] = await Promise.all([
          readMarketingFacts(db, {
            propertyId: p.id,
            startDate: start,
            endDate: end,
          }),
          readMarketingFacts(db, {
            propertyId: p.id,
            startDate: priorStart,
            endDate: priorEnd,
          }),
          portalRpc("read_client_delivery", {
            p_actor_id: actor,
            p_property_id: p.id,
            p_start: start,
            p_end: end,
          }),
        ]);
        if (delivery.propertyId !== p.id)
          throw new InventoryError(
            "Your results could not be matched to this property.",
          );
        return {
          property: p,
          current,
          previous,
          delivery: delivery as unknown as {
            funnel: Funnel;
            previousFunnel: Funnel;
            goals: Goal[];
          },
        };
      }),
    ),
    reporting ? portalRpc("read_published_delivery_reports", {
      p_actor_id: actor,
      p_property_id: query.propertyId ?? null,
      p_offset: query.reportOffset,
    }) : Promise.resolve({ reports: [] }),
    clientLumaProperties(scope),
    selected.length ? db.from("properties").select("id, property_type, settings")
      .eq("org_id",scope.orgId).in("id", selected.map(p => p.id)) : Promise.resolve({data:[]}),
    readIlsPackages(db, { orgId: scope.orgId, propertyIds: selected.map(p => p.id), start, end }),
  ]);
  const scopes = new Map((models.data ?? []).map(p => [p.id, reportOutcomeScope(communityModel(p))]));
  const outcome = combinedScope(selected.map(p => scopes.get(p.id) ?? "other"));
  const coverage = sources.map(s => propertyCoverage(s, query.days));
  const covered = coverage.length > 0 && coverage.every(c => c.sources.length > 0 &&
    c.sources.every(s => s.days === query.days && s.previousDays === query.days));
  const normalize = reportingRows;
  const facts = sources.flatMap((s) => s.current);
  const source: BiSource = {
    version: "bi-v1",
    propertyId: query.propertyId ?? "portfolio",
    propertyName: "Your properties",
    filters: {
      startDate: start,
      endDate: end,
      compare: true,
      channel: null,
      account: null,
    },
    currentRows: normalize(facts),
    previousRows: normalize(sources.flatMap((s) => s.previous)),
    previousPeriod: { start: priorStart, end: priorEnd },
  };
  const report = buildBiReport(source);
  const sumFunnel = (key: "funnel" | "previousFunnel"): Funnel => {
    const values = sources.map((s) => s.delivery[key]);
    const result: Funnel = {
      definition: "inquiry-cohort-v1",
      start: key === "funnel" ? start : priorStart,
      end: key === "funnel" ? end : priorEnd,
      inquiries: 0,
      booked: 0,
      attended: 0,
      applications: 0,
      leases: 0,
      sources: [],
      reportedRecords: 0,
      lastOutcomeUpdate: null,
      limitations:
        "Recorded inquiry cohorts; cross-system duplicate people and unreported outcomes may remain.",
    };
    if (values.length && values.every(f => f.visitActivity && f.salesActivity && f.definition === "inquiry-cohort-v2")) {
      result.definition = "inquiry-cohort-v2";
      result.visitActivity = { bookings: 0, scheduled: 0, attended: 0 };
      result.salesActivity = { contracts: 0, closings: 0 };
      result.contracts = 0;
      result.closings = 0;
      for (const f of values) {
        for (const metric of ["bookings","scheduled","attended"] as const)
          result.visitActivity[metric] += f.visitActivity![metric];
        for (const metric of ["contracts","closings"] as const) {
          result.salesActivity[metric] += f.salesActivity![metric];
          result[metric] = (result[metric] ?? 0) + (f[metric] ?? 0);
        }
      }
    }
    const campaignTotals = new Map<string, NonNullable<Funnel["campaigns"]>[number]>();
    const bookingTotals = new Map<string, NonNullable<Funnel["bookingCampaigns"]>[number]>();
    for (const f of values) {
      for (const row of f.bookingCampaigns ?? []) {
        const key = JSON.stringify([row.source,row.medium,row.campaign]);
        const prior = bookingTotals.get(key);
        if (prior) prior.bookings += row.bookings;
        else bookingTotals.set(key,{...row});
      }
      for (const row of f.campaigns ?? []) {
        const key = JSON.stringify([row.captureSource,row.source,row.medium,row.campaign]);
        const prior = campaignTotals.get(key);
        if (prior) {
          prior.inquiries += row.inquiries;
          prior.booked += row.booked;
        } else campaignTotals.set(key,{...row});
      }
      for (const metric of [
        "inquiries",
        "booked",
        "attended",
        "applications",
        "leases",
        "reportedRecords",
      ] as const)
        result[metric] += f[metric];
      if (
        f.lastOutcomeUpdate &&
        (!result.lastOutcomeUpdate ||
          f.lastOutcomeUpdate > result.lastOutcomeUpdate)
      )
        result.lastOutcomeUpdate = f.lastOutcomeUpdate;
      for (const row of f.sources) {
        let entry = result.sources.find((s) => s.source === row.source);
        if (!entry) {
          entry = {
            source: row.source,
            inquiries: 0,
            booked: 0,
            attended: 0,
            applications: 0,
            leases: 0,
          };
          result.sources.push(entry);
        }
        for (const metric of [
          "inquiries",
          "booked",
          "attended",
          "applications",
          "leases",
        ] as const)
          entry[metric] += row[metric];
        if (result.definition === "inquiry-cohort-v2") {
          entry.contracts = (entry.contracts ?? 0) + (row.contracts ?? 0);
          entry.closings = (entry.closings ?? 0) + (row.closings ?? 0);
        }
      }
    }
    const attributedSources = sumAttributedSources(values);
    if (attributedSources) result.attributedSources = attributedSources;
    result.bookingCampaigns = [...bookingTotals.values()].sort((a,b) => b.bookings-a.bookings);
    result.campaigns = [...campaignTotals.values()].sort((a,b) => b.inquiries-a.inquiries);
    return result;
  };
  const saved = published.reports as SavedPortalReportRow[];
  const reports: ClientReport[] = saved.slice(0, 20).map((row) =>
    buildSavedClientReport(row, scopes.get(row.source.propertyId) ?? outcome),
  );
  const current = await clientScope(actor);
  if (
    current.orgId !== scope.orgId ||
    current.revision !== scope.revision ||
    JSON.stringify(current.products) !== JSON.stringify(scope.products) ||
    JSON.stringify(current.properties) !== JSON.stringify(scope.properties)
  )
    throw new InventoryError(
      "Your property access changed. Refresh to see the latest view.",
      409,
    );
  const funnel = sumFunnel("funnel");
  return {
    products: visibleProducts(scope),
    name: scope.name,
    hasLumaLeasing: chatbotProperties.length > 0,
    chatbotProperties: chatbotProperties.map(p => p.id),
    outcomeScope: outcome,
    properties: scope.properties,
    selectedProperty: query.propertyId ?? null,
    period: { start, end, days: query.days },
    inquiries: funnel.inquiries,
    tours: funnel.booked,
    marketing: report.totals,
    hasMarketingData: source.currentRows.length > 0,
    incompleteMarketingRows: facts.length - source.currentRows.length,
    channels: report.channels,
    trend: buildPortalTrend(report),
    reports,
    nextReportOffset: saved.length > 20 ? query.reportOffset + 20 : null,
    updatedAt: new Date().toISOString(),
    funnel,
    previousFunnel: sumFunnel("previousFunnel"),
    comparison: covered && report.coverage.comparable && facts.length === source.currentRows.length && sources.flatMap(s => s.previous).length === source.previousRows.length ? report.comparison : null,
    coverage,
    goals: sources.flatMap((s) =>
      s.delivery.goals.map((g) => ({ ...g, propertyName: s.property.name })),
    ),
    brandName: scope.brandName ?? null,
    brandLogoUrl: scope.brandLogoUrl ?? null,
    ilsPackages,
  };
}
