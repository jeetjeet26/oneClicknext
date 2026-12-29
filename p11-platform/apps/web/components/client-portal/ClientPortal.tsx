"use client";
import { outcomeLabels, tracksLeases } from "@/utils/delivery/outcome-scope";
import { portalProducts, type PortalProduct } from "@/utils/client-portal/products";
import { clientPortalHref, propertyDestination } from "@/utils/client-portal/navigation";
import { ClientProgress } from "./ClientProgress";
import { FunnelSummary } from "./FunnelSummary";
import { ClientPortalHeader } from "./ClientPortalHeader";
import { IlsComparisonCard } from "./IlsComparisonCard";
import { channelsIn, isWebsiteChannel, reportFigures, type ChannelGroup } from "./marketing-channels";
import { useCallback, useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  ArrowDownToLine,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  FileText,
  Globe,
  MapPin,
  RefreshCw,
  Users,
  X,
} from "lucide-react";
import { getMarketingChannelLabel } from "@/utils/analytics/channel-identity";
import { buildIlsComparison, IlsComparisonInputError, type IlsComparisonSummary } from "@/utils/analytics/ils-comparison";
import type { PortalData, ClientReport } from "@/utils/client-portal/contracts";
const count = (n: number) =>
  n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const money = (n: number | null) =>
  n === null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 0,
      }).format(n);
const date = (s: string) =>
  new Date(s + "T12:00:00Z").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
const defaultBrand = "P11";
/** Blank text counts as not supplied, so it never replaces a real value. */
const nonBlank = (value?: string | null) => (typeof value === "string" && value.trim() ? value.trim() : null);
/** The agency name clients see. P11 stands in when no agency brand is supplied. */
export const displayBrand = (brandName?: string | null) => nonBlank(brandName) ?? defaultBrand;
export const pageTitles = (brand = defaultBrand): Record<string, { title: string; description: string }> => ({
  overview: {
    title: "Your properties at a glance",
    description: "Your latest results, together in one place.",
  },
  performance: {
    title: "Performance",
    description:
      "Understand how your marketing is reaching people and generating interest.",
  },
  properties: {
    title: "Your property portfolio.",
    description: `The properties your ${brand} team is looking after.`,
  },
  reports: {
    title: "Your reporting library.",
    description: `Reviewed monthly reports from your ${brand} team.`,
  },
});
type CsvValue = string | number | null | undefined;
/**
 * One metric per row under fixed names. A value we do not have is left blank and marked
 * not_available, so numeric cells only ever hold numbers.
 */
export function reportCsv(report: ClientReport): string {
  const figures = reportFigures(report);
  const funnel = report.evidence?.funnel;
  const rows: [string, CsvValue][] = [
    ["Report", report.name],
    ["Property", report.propertyName],
    ["Period start", report.start],
    ["Period end", report.end],
    ["Ad spend (USD)", figures.spend],
    ["Ad impressions", figures.adImpressions],
    ["Ad clicks", figures.adClicks],
    ["Website sessions", figures.websiteSessions],
    ["Ad impressions and website sessions combined", figures.combinedImpressions],
    ["Ad clicks and website activity combined", figures.combinedClicks],
    ["Reported conversions", figures.conversions],
    ["Source records", report.records],
    ["Client summary", report.summary],
    ["Next steps", report.nextSteps],
    ["New inquiries with a booking", funnel?.booked],
    ["Bookings made", funnel?.visitActivity?.bookings],
    ["Visits scheduled", funnel?.visitActivity?.scheduled],
    ["Visits attended", funnel?.visitActivity?.attended],
    ...(report.outcomeScope === "for_sale" ? [
      ["Contracts signed", funnel?.salesActivity?.contracts],
      ["Sales closed", funnel?.salesActivity?.closings],
    ] as [string, CsvValue][] : []),
    ...(report.outcomeScope === "rental" ? [
      ["Reported cohort applications", funnel?.applications],
      ["Reported cohort leases", funnel?.leases],
    ] as [string, CsvValue][] : []),
    [
      "Note",
      "Reported conversions are actions attributed by marketing platforms. Business outcomes are tracked separately. Combined rows add ad results and Google Analytics activity when a report covers both.",
    ],
  ];
  // Spreadsheets skip leading whitespace (\s includes non-breaking spaces) before they read a formula.
  const cell = (value: string | number) =>
    '"' + String(value).replace(/^(?=[\t\r\n]|\s*[=+@-])/, "'").replaceAll('"', '""') + '"';
  return [
    ["Metric", "Value", "Availability"],
    ...rows.map(([metric, value]) => {
      const known = value !== null && value !== undefined && value !== "";
      return [metric, known ? value : "", known ? "available" : "not_available"];
    }),
  ]
    .map((row) => row.map(cell).join(","))
    .join("\r\n");
}
/** File names keep only lowercase letters, numbers and hyphens from an agency name. */
export function reportFilename(report: ClientReport, brandName?: string | null): string {
  const brand = displayBrand(brandName);
  const slug = brand
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return `${brand === defaultBrand || !slug ? defaultBrand : slug}-report-${report.start}.csv`;
}
function download(report: ClientReport, brandName?: string | null) {
  const url = URL.createObjectURL(
    new Blob([reportCsv(report)], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = reportFilename(report, brandName);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
type TrendPoint = PortalData["trend"][number];
const dayHas = (p: TrendPoint, group: ChannelGroup) =>
  group === "ads" ? (p.hasAds ?? p.adClicks !== undefined) : (p.hasWebsite ?? p.websiteSessions !== undefined);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
type PlottedPoint = { date: string; value: number };

/** Splits points into runs of consecutive calendar days, so a missing date is never drawn over. */
function contiguousRuns(points: PlottedPoint[]): PlottedPoint[][] {
  const runs: PlottedPoint[][] = [];
  for (const point of points) {
    const run = runs.at(-1);
    if (run && Date.parse(point.date) - Date.parse(run.at(-1)!.date) === 86_400_000) run.push(point);
    else runs.push([point]);
  }
  return runs;
}

/**
 * Daily figures for one kind of source. Days without that source or its figure are left out, because
 * no record is not the same as zero. Older data arrives already added together, so it is labeled as combined.
 */
export function trendSeries(data: PortalData, choice: ChannelGroup = "ads") {
  const separated = data.trend.some((p) => p.adClicks !== undefined || p.websiteSessions !== undefined);
  const flagged = separated && data.trend.some((p) => p.hasAds !== undefined || p.hasWebsite !== undefined);
  const has = (group: ChannelGroup) =>
    flagged ? data.trend.some((p) => dayHas(p, group)) : channelsIn(data, group).length > 0;
  const hasAds = has("ads");
  const hasWebsite = has("website");
  const websiteOnly = hasWebsite && !hasAds;
  const canSwitch = separated && hasAds && hasWebsite;
  const group: ChannelGroup = websiteOnly || (canSwitch && choice === "website") ? "website" : "ads";
  const combined = !separated && hasAds && hasWebsite;
  const metric = (p: TrendPoint) =>
    separated
      ? dayHas(p, group) ? (group === "ads" ? p.adClicks : p.websiteSessions) : undefined
      : // Google Analytics stores its sessions in the impressions column.
        websiteOnly ? p.impressions : p.clicks;
  const points = data.trend.flatMap((p): PlottedPoint[] => {
    const value = metric(p);
    return finite(value) ? [{ date: p.date, value }] : [];
  });
  return { separated, canSwitch, combined, websiteOnly, group, points };
}

export function Trend({ data }: { data: PortalData }) {
  const [choice, setChoice] = useState<ChannelGroup>("ads");
  const { separated, canSwitch, combined, websiteOnly, group, points } = trendSeries(data, choice);
  const words = combined
    ? {
        about: "Ad clicks and website activity, added together. See each source in the channel overview.",
        short: "Combined activity",
        chart: "Combined ad clicks and website activity",
      }
    : group === "website"
      ? {
          about: "Website sessions from Google Analytics",
          short: separated ? "Website sessions" : "Sessions",
          chart: "Website sessions",
        }
      : { about: "Clicks reported by ad platforms", short: "Ad clicks", chart: "Ad clicks" };
  type Column = { label: string; value: (p: TrendPoint) => number | null | undefined };
  const adColumns: Column[] = [
    { label: "Ad clicks", value: (p) => (dayHas(p, "ads") ? p.adClicks : null) },
    { label: "Ad impressions", value: (p) => (dayHas(p, "ads") ? p.adImpressions : null) },
  ];
  const websiteColumn: Column = {
    label: "Website sessions",
    value: (p) => (dayHas(p, "website") ? p.websiteSessions : null),
  };
  const columns: Column[] = separated
    ? canSwitch
      ? [...adColumns, websiteColumn]
      : websiteOnly
        ? [websiteColumn]
        : adColumns
    : websiteOnly
      ? [{ label: words.short, value: (p) => p.impressions }]
      : [
          { label: words.short, value: (p) => p.clicks },
          { label: combined ? "Ad impressions and website sessions" : "Ad impressions", value: (p) => p.impressions },
        ];
  const maximum = Math.max(...points.map((p) => p.value), 1),
    width = 720,
    height = 180;
  const x = (day: string) =>
    ((Date.parse(day) - Date.parse(data.period.start)) /
      Math.max(
        86400000,
        Date.parse(data.period.end) - Date.parse(data.period.start),
      )) *
    width;
  const y = (value: number) => height - (value / maximum) * (height - 15);
  return (
    <section className="console-panel">
      <div className="console-panel-heading flex-wrap">
        <div>
          <h2>Interest over time</h2>
          <p>{words.about}</p>
        </div>
        {canSwitch ? (
          <div role="group" aria-label="Chart metric" className="workspace-tabs">
            {([["ads", "Ad clicks"], ["website", "Website sessions"]] as const).map(([value, label]) => (
              <button key={value} type="button" aria-pressed={group === value} onClick={() => setChoice(value)}>
                {label}
              </button>
            ))}
          </div>
        ) : (
          <span className="console-tag">
            <span className="h-1.5 w-1.5 rounded-full bg-[#df461b]" />
            {words.short}
          </span>
        )}
      </div>
      {points.length ? (
        <div className="p-6">
          <div className="flex gap-4">
            <div className="flex w-8 flex-col justify-between pb-1 text-xs text-slate-400">
              <span>{count(maximum)}</span>
              <span>{count(maximum / 2)}</span>
              <span>0</span>
            </div>
            <svg
              viewBox={`0 0 ${width} ${height + 5}`}
              className="w-full overflow-visible"
              role="img"
              aria-label={`${words.chart} across ${points.length} days with recorded data`}
            >
              <defs>
                <linearGradient
                  id="portal-trend-fill"
                  // Chart coordinates give every run the same shading, whatever its height.
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1="0"
                  x2="0"
                  y2={height}
                >
                  <stop offset="0%" stopColor="#fa4616" stopOpacity=".28" />
                  <stop offset="100%" stopColor="#fa4616" stopOpacity=".01" />
                </linearGradient>
              </defs>
              {[0, 0.5, 1].map((n) => (
                <line
                  key={n}
                  x1="0"
                  y1={height * n}
                  x2={width}
                  y2={height * n}
                  stroke="#e9eef1"
                  strokeDasharray="3 5"
                />
              ))}
              {contiguousRuns(points).map((run) => {
                const first = run[0];
                if (run.length === 1)
                  return <circle key={first.date} cx={x(first.date)} cy={y(first.value)} r="4" fill="#df461b" />;
                const line = run.map((p) => `${x(p.date)},${y(p.value)}`).join(" ");
                return (
                  <g key={first.date}>
                    <polygon
                      points={`${x(first.date)},${height} ${line} ${x(run.at(-1)!.date)},${height}`}
                      fill="url(#portal-trend-fill)"
                    />
                    <polyline
                      points={line}
                      fill="none"
                      stroke="#df461b"
                      strokeWidth="2.5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="ml-12 mt-4 flex justify-between text-xs text-slate-400">
            <span>{date(data.period.start)}</span>
            <span>{date(data.period.end)}</span>
          </div>
          <details className="mt-5 text-xs text-slate-500">
            <summary className="cursor-pointer">View daily figures</summary>
            <div className="relative mt-3 max-h-56 overflow-auto">
              <table className="console-table">
                <caption className="sr-only">
                  {canSwitch ? "Ad results and website sessions" : words.chart} by day. Dates without records are omitted.
                </caption>
                <thead>
                  <tr>
                    <th>Date</th>
                    {columns.map((column) => (
                      <th key={column.label}>{column.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.trend.map((p) => (
                    <tr key={p.date}>
                      <td className="whitespace-nowrap">{date(p.date)}</td>
                      {columns.map((column) => {
                        const value = column.value(p);
                        return <td key={column.label}>{finite(value) ? count(value) : "—"}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      ) : (
        <div className="console-empty">
          <BarChart3 size={29} strokeWidth={1.2} />
          <strong>Your performance story starts here</strong>
          <p>
            Results will appear once your team connects marketing data for this
            period.
          </p>
        </div>
      )}
    </section>
  );
}
const hasCoverageGap = (row: PortalData["coverage"][number]) =>
  !row.sources?.length || row.sources.some((source) => source.days < row.requestedDays);

/** Partial marketing records can support "at least this much", but they cannot support "none". */
const hasPartialMarketing = (data: PortalData) => {
  const rows = data.coverage ?? [];
  return !rows.length || rows.some(hasCoverageGap) || !!data.incompleteMarketingRows;
};

/** What the ad platforms actually reported. A null means unknown, which is never the same as zero. */
function marketingFigures(data: PortalData) {
  const ads = channelsIn(data, "ads");
  const analytics = channelsIn(data, "website");
  const partial = hasPartialMarketing(data);
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const known = (value: number | null) => (value === null || (value === 0 && partial) ? null : value);
  const reported = data.hasMarketingData && ads.length > 0;
  return {
    partial,
    hasAds: reported,
    currencyKnown: data.marketing.spend !== null,
    spend: reported ? known(data.marketing.spend) : null,
    clicks: reported ? known(total(ads.map((c) => c.clicks))) : null,
    conversions: reported ? known(total(ads.map((c) => c.conversions))) : null,
    impressions: reported ? known(total(ads.map((c) => c.impressions))) : null,
    hasWebsite: analytics.length > 0,
    // Google Analytics stores its sessions in the impressions column.
    websiteSessions: analytics.length ? known(total(analytics.map((c) => c.impressions))) : null,
  };
}

/**
 * Compares listing sites with paid media using acquisition sources only. `funnel.sources` records where
 * someone made contact, not what brought them in, so it is never used here. Returns null when there is
 * nothing trustworthy to compare: older data saved without acquisition sources, or packages that could
 * not be read. An empty list is different. It confirms there are none.
 */
export function portalIlsComparison(data: PortalData): IlsComparisonSummary | null {
  const attributedSources = data.funnel?.attributedSources;
  const ilsPackages = data.ilsPackages;
  if (!Array.isArray(attributedSources) || !Array.isArray(ilsPackages)) return null;
  const rows = data.coverage ?? [];
  const missingRequiredCoverage = !rows.length || rows.some((row) => !row.sources?.length) || !!data.incompleteMarketingRows;
  const partial = hasPartialMarketing(data);
  const scope = data.outcomeScope;
  try {
    const summary = buildIlsComparison({
      outcomeScope: tracksLeases(scope) ? "rental" : scope === "for_sale" ? "for_sale" : "other",
      periodDays: data.period.days,
      ilsPackages: ilsPackages.map(({ source, label, periodSpend }) => ({ source, label, periodSpend })),
      paidChannels: channelsIn(data, "ads").map(({ channel, spend, clicks, impressions }) => ({
        channel,
        spend: spend === 0 && partial ? null : spend,
        clicks,
        impressions,
      })),
      outcomesBySource: attributedSources.map(({ attributed, ...row }) => ({
        ...row,
        // Never sent as "verified": the engine still rejects contact points and placeholder names.
        attributionStatus: attributed ? undefined : ("unattributed" as const),
      })),
      coverage: rows
        .filter((row) => row.requestedDays >= 1)
        .flatMap((row) =>
          (row.sources ?? [])
            .filter((source) => !isWebsiteChannel(source.channel))
            .map((source) => ({
              channel: source.channel,
              expectedDays: row.requestedDays,
              observedDays: source.days,
              previousObservedDays: source.previousDays,
            })),
        ),
    });
    if (!summary.rows.length && !summary.totalOutcomes && !summary.excludedNonLeadSources.length) return null;
    // Package spend arrives already matched to its active dates, so the engine cannot tell it was prorated.
    const disclosed =
      ilsPackages.some((p) => p.prorated) && !summary.ilsSpendProrated ? { ...summary, ilsSpendProrated: true } : summary;
    return missingRequiredCoverage && !disclosed.headlineComparisonHeld
      ? {
          ...disclosed,
          headlineComparisonHeld: true,
          holdReason: data.incompleteMarketingRows
            ? "Comparison held because some marketing records for this period are incomplete."
            : "Comparison held because marketing source coverage is missing for this period.",
        }
      : disclosed;
  } catch (error) {
    if (error instanceof IlsComparisonInputError) return null;
    throw error;
  }
}

export type BriefingItem = { label: string; value?: string; note?: string };
export type Briefing = {
  confidence: string;
  inquiries: string;
  marketing: string;
  tracked: BriefingItem[];
  reported: BriefingItem[];
  unavailable: BriefingItem[];
};
const list = (names: string[], shown = 2) =>
  names.length > shown
    ? `${names.slice(0, shown).join(", ")} and ${names.length - shown} more`
    : names.join(" and ");

/** Turns the portal's figures into plain sentences, keeping unknown results separate from zero. */
export function executiveBriefing(data: PortalData, brandName?: string | null): Briefing {
  const { funnel, previousFunnel, outcomeScope: scope } = data;
  const ads = marketingFigures(data);
  const labels = outcomeLabels(scope);
  const visit = tracksLeases(scope) ? "a tour" : scope === "for_sale" ? "an appointment" : "a visit";
  const tracked: BriefingItem[] = [];
  const reported: BriefingItem[] = [];
  const unavailable: BriefingItem[] = [];

  let inquiries: string;
  if (data.inquiries > 0) {
    const one = data.inquiries === 1;
    inquiries = `${count(data.inquiries)} new ${one ? "inquiry was" : "inquiries were"} recorded, ${
      !data.tours
        ? "with no bookings recorded yet"
        : one
          ? `with ${visit} booked`
          : `including ${count(data.tours)} with ${visit} booked`
    }.`;
    const before = previousFunnel?.inquiries ?? 0;
    if (before > 0)
      inquiries +=
        data.inquiries === before
          ? ` That matches the previous ${data.period.days} days.`
          : ` That is ${data.inquiries > before ? "up" : "down"} from ${count(before)} in the previous ${data.period.days} days.`;
    tracked.push({ label: "New inquiries", value: count(data.inquiries) });
    if (data.tours) tracked.push({ label: labels.booked, value: count(data.tours) });
    if (funnel?.attended) tracked.push({ label: labels.attended, value: count(funnel.attended) });
    else if (data.tours)
      unavailable.push({ label: labels.attended, note: "None recorded yet. Attendance is added after each visit." });
  } else {
    inquiries = "No new inquiries are recorded for these dates.";
    unavailable.push({
      label: "New inquiries",
      note: `None recorded. Your ${displayBrand(brandName)} team can confirm whether every inquiry source is connected.`,
    });
  }

  let marketing: string;
  if (!data.hasMarketingData)
    marketing = "Marketing results are not available for these dates, so spend and clicks are left blank.";
  else if (!ads.hasAds) marketing = "No ad platform results are available for these dates.";
  else {
    const figures = [
      ads.clicks ? `${count(ads.clicks)} ${ads.clicks === 1 ? "click" : "clicks"}` : "",
      ads.spend ? `${money(ads.spend)} in ad spend` : "",
    ].filter(Boolean);
    marketing = figures.length
      ? `Ad platforms reported ${figures.join(" and ")}${ads.partial ? " so far. Some records are missing, so actual totals may be higher." : ", with records on every date."}`
      : ads.partial || !ads.currencyKnown
        ? "Ad platform records are incomplete for these dates, so results cannot be confirmed yet."
        : "Ad platforms reported no clicks or ad spend for these dates.";
  }
  if (ads.spend !== null) reported.push({ label: "Ad spend", value: money(ads.spend), note: "From ad platforms" });
  if (ads.clicks !== null) reported.push({ label: "Ad clicks", value: count(ads.clicks), note: "From ad platforms" });
  if (ads.conversions)
    reported.push({ label: "Conversions", value: count(ads.conversions), note: "Credited by ad platforms to their own ads" });
  if (ads.websiteSessions !== null)
    reported.push({ label: "Website sessions", value: count(ads.websiteSessions), note: "From Google Analytics, separate from ad clicks" });
  else if (ads.hasWebsite)
    unavailable.push({ label: "Website sessions", note: "Not confirmed. The records received so far show none." });

  if (!data.hasMarketingData)
    unavailable.push({ label: "Ad spend and clicks", note: "No complete marketing records for these dates." });
  else if (!ads.hasAds)
    unavailable.push({ label: "Ad spend and clicks", note: "No ad platform records for these dates." });
  else {
    if (!ads.currencyKnown)
      unavailable.push({ label: "Ad spend", note: "The currency is not confirmed for every account." });
    const unknown = [ads.currencyKnown && ads.spend === null ? "Ad spend" : "", ads.clicks === null ? "Ad clicks" : ""].filter(Boolean);
    if (unknown.length)
      unavailable.push({ label: unknown.join(" and "), note: "Not confirmed. The records received so far show none." });
  }

  // Applications, leases, contracts and closings exist only when a person or import reports them.
  const stages: [string, number | undefined][] = tracksLeases(scope)
    ? [["Applications", funnel?.applications], ["Leases", funnel?.leases]]
    : scope === "for_sale"
      ? [["Contracts", funnel?.contracts], ["Closed sales", funnel?.closings]]
      : [];
  for (const [label, value] of stages)
    if (value) reported.push({ label, value: count(value), note: "From these inquiries, as reported" });
  const unreported = stages.filter(([, value]) => !value).map(([label]) => label);
  if (unreported.length)
    unavailable.push({ label: list(unreported).replace(/ and (\w)/, (_, c: string) => " and " + c.toLowerCase()), note: "None reported for these inquiries yet." });

  const rows = data.coverage ?? [];
  if (data.hasMarketingData) {
    const empty = rows.filter((row) => !row.sources?.length);
    if (empty.length)
      unavailable.push({ label: "Properties without marketing data", note: list(empty.map((row) => row.propertyName)) });
    const gaps = rows.flatMap((row) =>
      (row.sources ?? []).filter((s) => s.days < row.requestedDays).map((s) => ({ ...s, requested: row.requestedDays })),
    );
    if (gaps.length === 1)
      unavailable.push({
        label: "Missing dates",
        note: `${getMarketingChannelLabel(gaps[0].channel)} has records for ${gaps[0].days} of ${gaps[0].requested} dates.`,
      });
    else if (gaps.length)
      unavailable.push({
        label: "Missing dates",
        note: `${gaps.length} sources, including ${list([...new Set(gaps.map((s) => getMarketingChannelLabel(s.channel)))])}.`,
      });
  }
  if (data.incompleteMarketingRows)
    unavailable.push({
      label: "Incomplete marketing records",
      note: `${count(data.incompleteMarketingRows)} left out of the totals. Missing values are not counted as zero.`,
    });
  return {
    confidence: !data.hasMarketingData
      ? "Marketing data unavailable"
      : ads.partial || !ads.hasAds || !ads.currencyKnown
        ? "Partial marketing data"
        : "Marketing data on every date",
    inquiries,
    marketing,
    tracked,
    reported,
    unavailable,
  };
}

export function ExecutiveBriefing({ data, brandName }: { data: PortalData; brandName?: string | null }) {
  const briefing = executiveBriefing(data, brandName);
  const complete = briefing.confidence === "Marketing data on every date";
  const groups = [
    {
      title: "Tracked",
      about: "Inquiries and visits recorded for your properties",
      items: briefing.tracked,
      empty: "Nothing recorded for these dates.",
      icon: Check,
      tone: "text-emerald-700",
    },
    {
      title: "Reported",
      about: "Figures supplied by ad platforms, Google Analytics or your team",
      items: briefing.reported,
      empty: "Nothing reported for these dates.",
      icon: BarChart3,
      tone: "text-slate-600",
    },
    {
      title: "Missing or unconfirmed",
      about: "Shown as unknown, never as zero",
      items: briefing.unavailable,
      empty: "No gaps found in the sources we received.",
      icon: CircleAlert,
      tone: "text-amber-800",
    },
  ];
  return (
    <section className="console-panel mb-5" aria-labelledby="executive-briefing-title">
      <div className="console-panel-heading flex-wrap">
        <div>
          <h2 id="executive-briefing-title">Executive briefing</h2>
          <p>
            {date(data.period.start)} – {date(data.period.end)}
          </p>
        </div>
        <span className="console-tag">
          {complete ? (
            <Check size={13} className="text-emerald-700" aria-hidden="true" />
          ) : (
            <CircleAlert size={13} className="text-amber-800" aria-hidden="true" />
          )}
          {briefing.confidence}
        </span>
      </div>
      <div className="max-w-3xl space-y-2 p-5 sm:p-6">
        <p className="text-lg font-medium leading-7 text-slate-900">{briefing.inquiries}</p>
        <p className="text-base leading-7 text-slate-600">{briefing.marketing}</p>
      </div>
      <div className="grid divide-y divide-slate-100 border-t border-slate-100 md:grid-cols-3 md:divide-x md:divide-y-0">
        {groups.map((group) => (
          <div key={group.title} className="min-w-0 p-5 sm:p-6">
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              <group.icon size={15} className={group.tone} aria-hidden="true" />
              {group.title}
            </h3>
            <p className="mt-1 text-xs leading-5 text-slate-600">{group.about}</p>
            {group.items.length ? (
              <dl className="mt-4 space-y-3 text-sm">
                {group.items.map((item) => (
                  <div key={item.label} className="flex flex-wrap items-baseline justify-between gap-x-4">
                    <dt className="text-slate-700">{item.label}</dt>
                    {item.value && <dd className="font-semibold tabular-nums text-slate-900">{item.value}</dd>}
                    {item.note && <dd className="mt-0.5 w-full break-words text-xs leading-5 text-slate-600">{item.note}</dd>}
                  </div>
                ))}
              </dl>
            ) : (
              <p className="mt-4 text-sm text-slate-600">{group.empty}</p>
            )}
          </div>
        ))}
      </div>
      <p className="border-t border-slate-100 px-5 py-4 text-xs leading-5 text-slate-600 sm:px-6">
        Ad platforms count conversions their own way, so they are not added to your inquiries.{" "}
        <a href="#data-coverage" className="underline">
          See coverage by source
        </a>
      </p>
    </section>
  );
}

/** Ad platforms are compared with each other. Website sessions are listed apart, never as a share of clicks. */
export function ChannelOverview({ data }: { data: PortalData }) {
  const ads = channelsIn(data, "ads");
  const website = channelsIn(data, "website");
  const adClicks = ads.reduce((sum, channel) => sum + channel.clicks, 0);
  return (
    <section className="console-panel">
      <div className="console-panel-heading">
        <div>
          <h2>Channel overview</h2>
          <p>Where your audience is finding you</p>
        </div>
      </div>
      {data.channels.length ? (
        <div className="space-y-5 p-6">
          {ads.map((channel, i) => (
            <div key={channel.channel}>
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-600">{getMarketingChannelLabel(channel.channel)}</span>
                <span className="text-right text-xs font-medium">
                  {count(channel.clicks)} ad clicks
                  <span className="block font-normal text-slate-600">{count(channel.impressions)} ad impressions</span>
                </span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div
                  style={{
                    width: (channel.clicks / Math.max(adClicks, 1)) * 100 + "%",
                    background: ["#df461b", "#929292", "#b7aaa2", "#2d62ff"][i % 4],
                  }}
                  className="h-full rounded-full"
                />
              </div>
            </div>
          ))}
          {website.length > 0 && (
            <div className={ads.length ? "border-t border-slate-100 pt-5" : ""}>
              <h3 className="text-xs font-semibold">Website sessions</h3>
              {website.map((channel) => (
                <div key={channel.channel} className="mt-2 flex items-center justify-between gap-3 text-xs">
                  <span className="text-slate-600">{getMarketingChannelLabel(channel.channel)}</span>
                  <span className="font-medium">{count(channel.impressions)} sessions</span>
                </div>
              ))}
              <p className="mt-2 text-xs leading-5 text-slate-600">Visits from every source, not only ads.</p>
            </div>
          )}
          <p className="pt-3 text-xs leading-relaxed text-slate-600">
            Includes available records for {date(data.period.start)}–{date(data.period.end)}. Missing data is not filled in.
          </p>
        </div>
      ) : (
        <div className="console-empty">
          <Building2 size={25} strokeWidth={1.2} />
          <strong>No channel results yet</strong>
          <p>Your team will connect the relevant marketing sources.</p>
        </div>
      )}
    </section>
  );
}

export function CoveragePanel({ data, brandName }: { data: PortalData; brandName?: string | null }) {
  const rows = data.coverage ?? [];
  const gaps = rows.filter(hasCoverageGap);
  const sorted = [...gaps, ...rows.filter(row => !hasCoverageGap(row))];
  function coverage(row: PortalData["coverage"][number]) {
    return <div key={row.propertyId} className="mt-2 break-words">
      <strong>{row.propertyName}</strong>
      {row.sources?.length ? row.sources.map((source, i) => {
        const sameChannel = row.sources.filter(s => s.channel === source.channel);
        const account = sameChannel.length > 1 ? " · account " + (sameChannel.indexOf(source) + 1) : "";
        return <p key={i} className={source.days < row.requestedDays ? "text-amber-900" : "text-slate-600"}>
          {getMarketingChannelLabel(source.channel)}{account} · {source.latestDate ? "latest record " + date(source.latestDate) : "no records"} · {source.days}/{row.requestedDays} dates
        </p>;
      }) : <p className="text-slate-600">No marketing records for this period</p>}
    </div>;
  }
  return <section id="data-coverage" className="mt-6 scroll-mt-6 rounded-xl border border-slate-200 bg-white p-4 text-sm">
    <h2 className="font-semibold">Marketing data · {date(data.period.start)} – {date(data.period.end)}</h2>
    {!!gaps.length && <p className="mt-2 text-amber-900">
      {rows.length === 1 ? "This property has missing dates." : `Marketing dates are missing for ${gaps.length} of ${rows.length} properties.`} Totals may be incomplete. {displayBrand(brandName)} can check the source connections.
    </p>}
    {sorted.slice(0, 3).map(coverage)}
    {sorted.length > 3 && <details className="mt-3">
      <summary className="cursor-pointer underline">Show coverage for {sorted.length - 3} more {sorted.length === 4 ? "property" : "properties"}</summary>
      {sorted.slice(3).map(coverage)}
    </details>}
    <p className="mt-2 text-xs text-slate-600">Dates count stored records. Providers can still send updates for those dates.</p>
  </section>;
}

/** P11's own tagline stays with P11. An agency's portal carries only a plain description. */
export function portalTagline(brandName?: string | null) {
  const brand = displayBrand(brandName);
  return brand === defaultBrand ? "P11 · Real estate marketing. Amplified." : `${brand} · Real estate marketing`;
}
export function PortalFooter({ updatedAt, brandName }: { updatedAt: string; brandName?: string | null }) {
  return (
    <footer className="portal-footer">
      <span>{portalTagline(brandName)}</span>
      <span>
        Page loaded{" "}
        {new Date(updatedAt).toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
        })}
      </span>
    </footer>
  );
}

export function ClientPortal({
  view,
  products,
  brandName: initialBrandName,
  brandLogoUrl: initialBrandLogoUrl,
}: {
  view: string;
  products: PortalProduct[];
  /** Agency name shown in place of P11 branding. */
  brandName?: string | null;
  /** Agency logo: an https address or a path on this site. */
  brandLogoUrl?: string | null;
}) {
  const params = useSearchParams(),
    path = usePathname(),
    router = useRouter(),
    property = params.get("propertyId") ?? "",
    days = ["7","30","90"].includes(params.get("days") ?? "") ? params.get("days")! : "30",
    offset = params.get("reportOffset") ?? "0";
  const [navigating, startNavigation] = useTransition();
  const [revision, setRevision] = useState(0);
  const requestKey = JSON.stringify([property, days, offset, revision]);
  const [response, setResponse] = useState<{
      key: string;
      data: PortalData | null;
      error: string;
    } | null>(null),
    [selection, setSelection] = useState<{
      key: string;
      report: ClientReport;
    } | null>(null);
  const loading = response?.key !== requestKey,
    data = loading ? null : response.data,
    error = !loading ? response.error : "",
    selectedReport = selection?.key === requestKey ? selection.report : null;
  // The page supplies branding for the first paint. Loaded results carry the current values.
  const brandName = nonBlank(data?.brandName) ?? nonBlank(initialBrandName),
    brandLogoUrl = nonBlank(data?.brandLogoUrl) ?? nonBlank(initialBrandLogoUrl),
    brand = displayBrand(brandName);
  const setSelectedReport = (report: ClientReport | null) =>
    setSelection(report ? { key: requestKey, report } : null);
  useEffect(() => {
    const controller = new AbortController();
    const q = new URLSearchParams({ days, reportOffset: offset });
    if (property) q.set("propertyId", property);
    void fetch("/api/client-portal/overview?" + q, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok)
          throw new Error(body.error ?? "Your results are unavailable.");
        if (!controller.signal.aborted)
          setResponse({ key: requestKey, data: body, error: "" });
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setResponse({
            key: requestKey,
            data: null,
            error:
              e instanceof Error ? e.message : "Your results are unavailable.",
          });
        }
      });
    return () => controller.abort();
  }, [property, days, offset, requestKey]);
  const target = useCallback(
    (href: string, change: Record<string, string> = {}) => {
      return clientPortalHref(href, params, change);
    },
    [params],
  );
  const title = pageTitles(brand)[view],
    current = data?.properties.find((p) => p.id === property);
  const shared = data?.products ?? products;
  const hasReports = shared.includes("reporting");
  const hasChat = (id:string) => id ? !!data?.chatbotProperties?.includes(id) : !!data?.hasLumaLeasing;
  const ads = data && marketingFigures(data);
  const ilsSummary = data && hasReports && view === "performance" ? portalIlsComparison(data) : null;
  const showPeriod = hasReports && (view === "overview" || view === "performance");
  const available = portalProducts.filter(p => shared.includes(p.id) && (p.id !== "lumaleasing" || hasChat(property)));
  return (
    <div className="console-shell portal-shell min-h-dvh">
      <a
        href="#client-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:bg-white focus:p-3"
      >
        Skip to content
      </a>
      <ClientPortalHeader
        brandName={brandName}
        brandLogoUrl={brandLogoUrl}
        products={shared}
        view={view}
        name={data?.name}
        hasConversations={!!data && hasChat(property)}
        href={target}
      />
      <main id="client-content" className="portal-main">
        <div className="portal-page-heading">
          <div>
            <p className="console-kicker">
              {current?.name ?? "Your portfolio"}
            </p>
            <h1>{title.title}</h1>
            <p>{!hasReports && view === "overview" ? "Choose a shared product or view your properties." : title.description}</p>
          </div>
          <div className="portal-filters">
            <label>
              <span className="sr-only">Property</span>
              <Building2 size={15} aria-hidden="true" />
              <select
                aria-label="Property"
                value={property}
                onChange={(e) =>
                  startNavigation(() =>
                    router.push(target(path, { propertyId: e.target.value })),
                  )
                }
                disabled={navigating || (loading && !data)}
              >
                <option value="">All properties</option>
                {data?.properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={12} aria-hidden="true" />
            </label>
            {showPeriod && (
              <label>
                <CalendarDays size={15} aria-hidden="true" />
                <select
                  aria-label="Reporting period"
                  disabled={navigating}
                  value={days}
                  onChange={(e) =>
                    startNavigation(() =>
                      router.push(target(path, { days: e.target.value })),
                    )
                  }
                >
                  <option value="7">Last 7 completed days</option>
                  <option value="30">Last 30 completed days</option>
                  <option value="90">Last 90 completed days</option>
                </select>
                <ChevronDown size={12} aria-hidden="true" />
              </label>
            )}
            <button
              onClick={() => setRevision((v) => v + 1)}
              aria-label="Refresh results"
              className="console-action"
              disabled={loading}
            >
              <RefreshCw size={15} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        </div>
        {error && (
          <div role="alert" className="console-error mb-6">
            <p>{error}</p>
            <p className="mt-1">
              If your access has changed, your {brand} team can help.
            </p>
            <button
              className="mt-3 underline"
              onClick={() => setRevision((v) => v + 1)}
            >
              Try again
            </button>
          </div>
        )}
        {loading ? (
          <div
            role="status"
            aria-label="Loading your results"
            className="grid grid-cols-2 gap-5 lg:grid-cols-4"
          >
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="console-metric h-36 animate-pulse">
                <div className="h-3 w-24 rounded bg-slate-100" />
                <div className="mt-5 h-8 w-20 rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : (
          data && (
            <>
              {!hasReports && <section className="console-panel mb-5 p-6">
                <h2 className="text-xl font-semibold">{current?.name ?? "Your shared pages"}</h2>
                {available.length > 0 ? <div className="mt-4 flex flex-wrap gap-3">{available.map(p => <Link className="console-action" key={p.id} href={target(p.href)}>{p.id === "marketvision" ? "Market" : p.id === "reviewflow" ? "Reviews" : "Conversations"}</Link>)}</div>
                  : <p className="console-muted mt-2">Your team has shared property information only.</p>}
              </section>}
              {!data.properties.length ? (
                <section className="console-panel console-empty">
                  <Building2 size={32} />
                  <strong>Your workspace is ready</strong>
                  <p>
                    Your team will assign your properties here. There’s nothing
                    you need to set up.
                  </p>
                </section>
              ) : (
                <>
                  {showPeriod && <ExecutiveBriefing data={data} brandName={brandName} />}
                  {view === "performance" && (
                    <ClientProgress data={data} />
                  )}
                  {showPeriod && (
                    <div className={`console-overview-metrics grid grid-cols-2 gap-3 sm:gap-5 ${ads!.hasWebsite ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}>
                      {[
                        {
                          label: "New inquiries",
                          value: data.inquiries ? count(data.inquiries) : "—",
                          icon: Users,
                          note: data.inquiries ? "New inquiries in this period" : "None recorded in this period",
                        },
                        {
                          label: tracksLeases(data.outcomeScope) ? "Tours" : data.outcomeScope === "for_sale" ? "Appointments" : "Bookings",
                          value: data.tours ? count(data.tours) : "—",
                          icon: CalendarDays,
                          note: data.tours ? "Inquiries with a booking" : "No bookings recorded for these inquiries",
                        },
                        {
                          label: "Marketing spend",
                          value: money(ads!.spend),
                          icon: BarChart3,
                          note: !data.hasMarketingData
                            ? "Awaiting marketing data"
                            : !ads!.hasAds
                              ? "No ad platform records"
                              : !ads!.currencyKnown
                                ? "Currency not confirmed"
                                : ads!.partial
                                  ? "Reported so far. Some records are missing"
                                  : "Ad spend in US dollars",
                        },
                        {
                          label: "Ad clicks",
                          value: ads!.clicks === null ? "—" : count(ads!.clicks),
                          icon: ArrowUpRight,
                          note: !data.hasMarketingData
                            ? "Awaiting marketing data"
                            : !ads!.hasAds
                              ? "No ad platform records"
                              : ads!.partial
                                ? "Reported so far. Some records are missing"
                                : "Clicks reported by ad platforms",
                        },
                        ...(ads!.hasWebsite ? [{
                          label: "Website sessions",
                          value: ads!.websiteSessions === null ? "—" : count(ads!.websiteSessions),
                          icon: Globe,
                          note: ads!.partial
                            ? "Reported so far. Some records are missing"
                            : "Visits recorded by Google Analytics",
                        }] : []),
                      ].map((m) => (
                        <section key={m.label} className="console-metric">
                          <div className="mb-4 flex items-center justify-between">
                            <h2 className="text-xs font-medium text-slate-500">
                              {m.label}
                            </h2>
                            <m.icon
                              size={17}
                              className="text-slate-400"
                              strokeWidth={1.5}
                            />
                          </div>
                          <p className="console-metric-value">{m.value}</p>
                          <p className="mt-3 text-sm leading-relaxed text-slate-500">
                            {m.note}
                          </p>
                        </section>
                      ))}
                    </div>
                  )}
                  {showPeriod && <CoveragePanel data={data} brandName={brandName} />}
                  {view === "performance" && (
                    <div className="mt-6 grid gap-6 xl:grid-cols-[1.8fr_1fr]">
                      <Trend data={data} />
                      <ChannelOverview data={data} />
                    </div>
                  )}
                  {ilsSummary && <IlsComparisonCard summary={ilsSummary} className="mt-6" />}
                  {hasReports && view === "overview" && <section className="console-panel mt-6 flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6"><div><h2 className="text-lg font-semibold">Understand your results</h2><p className="mt-1 text-sm text-slate-600">See trends, data coverage and reviewed next steps.</p></div><div className="flex flex-wrap gap-3"><Link className="console-action-primary" href={target('/client/performance')}>View results</Link><Link className="console-action" href={target('/client/insights')}>What changed?</Link></div></section>}
                  {["overview", "properties"].includes(view) && (
                    <section className="mt-6 console-panel">
                      <div className="console-panel-heading">
                        <div>
                          <h2>
                            {view === "overview"
                              ? "Your properties"
                              : "Property information"}
                          </h2>
                          <p>
                            {data.properties.length}{" "}
                            {data.properties.length === 1
                              ? "property"
                              : "properties"}{" "}
                            in your workspace
                          </p>
                        </div>
                        {view === "overview" && (
                          <Link
                            href={target("/client/properties")}
                            className="text-xs text-[#a53212] flex items-center gap-2"
                          >
                            View properties
                            <ArrowRight size={14} />
                          </Link>
                        )}
                      </div>
                      <div className="grid gap-0 divide-y divide-slate-100">
                        {data.properties
                          .filter((p) => !property || p.id === property)
                          .map((p, i) => (
                            <Link
                              key={p.id}
                              href={target(propertyDestination(shared,hasChat(p.id)), {
                                propertyId: p.id,
                              })}
                              className="portal-property-row"
                            >
                              <div
                                className={`portal-property-icon ${i % 2 ? "is-sage" : ""}`}
                              >
                                <Building2 size={25} strokeWidth={1.25} />
                              </div>
                              <div className="min-w-0 flex-1">
                                <h3 className="text-sm font-medium truncate">
                                  {p.name}
                                </h3>
                                <p className="mt-1.5 flex items-center gap-1 text-xs text-slate-500">
                                  <MapPin size={12} />
                                  {[p.address.city, p.address.state]
                                    .filter(Boolean)
                                    .join(", ") ||
                                    "Property address not yet available"}
                                </p>
                                {view === "properties" && p.address.street && (
                                  <p className="mt-1 text-xs text-slate-500">
                                    {p.address.street}
                                    {p.address.zip ? ", " + p.address.zip : ""}
                                  </p>
                                )}
                              </div>
                              <div className="hidden shrink-0 sm:block">
                                <span className="console-tag">
                                  <Check size={11} />
                                  In your portfolio
                                </span>
                              </div>
                              <ArrowUpRight
                                size={16}
                                className="shrink-0 text-slate-400"
                              />
                            </Link>
                          ))}
                      </div>
                    </section>
                  )}
                  {hasReports && ["overview", "reports"].includes(view) && (
                    <section className="mt-6 console-panel">
                      <div className="console-panel-heading">
                        <div>
                          <h2>
                            {view === "overview"
                              ? "Latest reports"
                              : "Saved reports"}
                          </h2>
                          <p>
                            Your saved marketing reports
                          </p>
                        </div>
                        {view === "overview" && (
                          <Link
                            href={target("/client/reports")}
                            className="text-xs text-[#a53212] flex items-center gap-2"
                          >
                            All reports
                            <ArrowRight size={14} />
                          </Link>
                        )}
                      </div>
                      {data.reports.length ? (
                        <>
                          <div className="overflow-x-auto">
                            <table className="console-table">
                              <thead>
                                <tr>
                                  <th>Report</th>
                                  <th className="hidden sm:table-cell">
                                    Published
                                  </th>
                                  <th>
                                    <span className="sr-only">Open report</span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {data.reports
                                  .slice(0, view === "overview" ? 3 : 20)
                                  .map((report) => (
                                    <tr key={report.id}>
                                      <td>
                                        <div className="flex items-center gap-3">
                                          <FileText
                                            size={19}
                                            strokeWidth={1.5}
                                            className="shrink-0 text-slate-400"
                                          />
                                          <div>
                                            <p className="font-medium">
                                              {report.name}
                                            </p>
                                            <p className="mt-1 text-xs text-slate-400">
                                              {report.propertyName}
                                            </p>
                                            <p className="mt-1 text-xs text-slate-600">{date(report.start)} – {date(report.end)}</p>
                                            <p className="mt-1 text-xs text-slate-600 sm:hidden">Published {new Date(report.createdAt).toLocaleDateString("en-US")}</p>
                                          </div>
                                        </div>
                                      </td>
                                      <td className="hidden sm:table-cell text-xs!">
                                        {new Date(report.createdAt).toLocaleDateString("en-US")}
                                      </td>
                                      <td className="text-right">
                                        <button
                                          onClick={() =>
                                            setSelectedReport(report)
                                          }
                                          className="console-action"
                                        >
                                          View report
                                          <ArrowUpRight size={13} />
                                        </button>
                                      </td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                          {view === "reports" &&
                            (Number(offset) > 0 ||
                              data.nextReportOffset !== null) && (
                              <div className="flex gap-3 justify-end p-4">
                                <button
                                  className="console-action"
                                  disabled={Number(offset) === 0}
                                  onClick={() =>
                                    router.push(
                                      target(path, {
                                        reportOffset: String(
                                          Math.max(0, Number(offset) - 20),
                                        ),
                                      }),
                                    )
                                  }
                                >
                                  Previous reports
                                </button>
                                <button
                                  className="console-action"
                                  disabled={data.nextReportOffset === null}
                                  onClick={() =>
                                    router.push(
                                      target(path, {
                                        reportOffset: String(
                                          data.nextReportOffset,
                                        ),
                                      }),
                                    )
                                  }
                                >
                                  More reports
                                </button>
                              </div>
                            )}
                        </>
                      ) : (
                        <div className="console-empty">
                          <FileText size={27} strokeWidth={1.2} />
                          <strong>Your reports will live here</strong>
                          <p>
                            Once your team saves a marketing report, you can
                            review and download its summary here.
                          </p>
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}
              <PortalFooter updatedAt={data.updatedAt} brandName={brandName} />
            </>
          )
        )}
      </main>
      {selectedReport && (
        <ReportDialog
          report={selectedReport}
          brandName={brandName}
          close={() => setSelectedReport(null)}
        />
      )}
    </div>
  );
}
export function ReportDialog({
  report,
  brandName,
  close,
}: {
  report: ClientReport;
  brandName?: string | null;
  close: () => void;
}) {
  const figures = reportFigures(report);
  const figure = (value: number | null) => (value === null ? "—" : count(value));
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = document.getElementById("client-report-close");
    node?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/30 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="client-report-title"
        className="w-full max-w-xl max-h-[90dvh] overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-xl"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
          if (e.key === "Tab") {
            const list = Array.from(
              e.currentTarget.querySelectorAll<HTMLElement>(
                "button, a[href], input, select, textarea, summary",
              ),
            ).filter((node) => node.getClientRects().length > 0);
            if (e.shiftKey && document.activeElement === list[0]) {
              e.preventDefault();
              list.at(-1)?.focus();
            } else if (!e.shiftKey && document.activeElement === list.at(-1)) {
              e.preventDefault();
              list[0]?.focus();
            }
          }
        }}
      >
        <div className="console-panel-heading">
          <div>
            <p className="console-kicker">{report.propertyName}</p>
            <h2 id="client-report-title">{report.name}</h2>
          </div>
          <button
            id="client-report-close"
            className="console-action border-0!"
            aria-label="Close report"
            onClick={close}
          >
            <X size={18} />
          </button>
        </div>
        <div className="p-6">
          <p className="text-xs text-slate-500">
            {date(report.start)} – {date(report.end)} · Published {new Date(report.createdAt).toLocaleDateString("en-US")}
          </p>
          <div className="my-6 grid grid-cols-2 gap-5">
            {[
              ["Ad spend", money(figures.spend)],
              ...(figures.websiteOnly
                ? [["Website sessions", figure(figures.websiteSessions)]]
                : figures.combined
                  ? [
                      ["Ad impressions and website sessions", figure(figures.combinedImpressions)],
                      ["Ad clicks and website activity", figure(figures.combinedClicks)],
                    ]
                  : [
                      ["Ad impressions", figure(figures.adImpressions)],
                      ["Ad clicks", figure(figures.adClicks)],
                      ...(figures.websiteSessions !== null
                        ? [["Website sessions", figure(figures.websiteSessions)]]
                        : []),
                    ]),
              ["Reported conversions", figure(figures.conversions)],
            ].map(([label, value]) => (
              <div key={label}>
                <p className="text-xs text-slate-500">{label}</p>
                <p className="mt-1 text-2xl font-medium tracking-tight">
                  {value}
                </p>
              </div>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-slate-500">
            These figures are from this saved report. Reported conversions are
            actions attributed by marketing platforms, and do not represent
            verified business outcomes.{" "}
            {figures.combined
              ? "This report saved ad results and Google Analytics activity as one total, so they cannot be shown separately. "
              : ""}
            {report.records === 0
              ? "No marketing source records were available for this report."
              : ""}
          </p>
          <div className="mt-6 border-t border-slate-100 pt-5">
            <h3 className="font-medium">What this means for your property</h3>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-600">
              {report.summary}
            </p>
            <h3 className="mt-5 font-medium">Next steps</h3>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-slate-600">
              {report.nextSteps}
            </p>
            {report.evidence && (
              <div className="mt-5">
                <FunnelSummary
                  scope={report.outcomeScope}
                  current={report.evidence.funnel}
                  previous={report.evidence.previousFunnel}
                />
                {report.evidence.completedWork.length > 0 && (
                  <>
                    <h3 className="font-medium">Work completed</h3>
                    {report.evidence.completedWork.map((w) => (
                      <p key={w.id} className="mt-2 text-sm leading-6">
                        {w.title}: {w.summary}
                      </p>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
          <button
            className="console-action mt-6"
            onClick={() => download(report, brandName)}
          >
            <ArrowDownToLine size={15} />
            Download summary (CSV)
          </button>
        </div>
      </section>
    </div>
  );
}
