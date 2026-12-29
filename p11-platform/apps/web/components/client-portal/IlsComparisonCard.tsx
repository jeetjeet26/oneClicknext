import { CircleAlert, Scale } from "lucide-react";
import { getMarketingChannelLabel } from "@/utils/analytics/channel-identity";
import type { ChannelUnitEconomicsRow, IlsComparisonSummary } from "@/utils/analytics/ils-comparison";

const count = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });
/** Cents matter for unit costs such as $42.50, but only add noise to thousands. */
const money = (n: number) => {
  const digits = Number.isInteger(n) || Math.abs(n) >= 1000 ? 0 : 2;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(n);
};

const wording = {
  rental: { outcomes: "signed leases", unit: "lease" },
  for_sale: { outcomes: "closings", unit: "closing" },
  other: { outcomes: "recorded outcomes", unit: "outcome" },
} satisfies Record<IlsComparisonSummary["outcomeScope"], { outcomes: string; unit: string }>;

const sections: { category: ChannelUnitEconomicsRow["category"]; title: string }[] = [
  { category: "paid_media", title: "Paid media" },
  { category: "ils", title: "Listing sites (ILS)" },
  { category: "organic_or_other", title: "Organic & other" },
];

const nonLeadLabels: Record<string, string> = {
  direction_taps: "direction taps",
  directions: "direction taps",
  gbp_directions: "direction taps",
  map_views: "map views",
  profile_views: "profile views",
  gbp_views: "profile views",
  website_sessions: "website sessions",
};

/** Whole percentages, but never rounded into claiming that all or none of the sources are verified. */
function share(summary: IlsComparisonSummary) {
  const value = summary.verifiedSourceSharePct;
  if (value === null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded >= 100 && summary.totalUnattributedOutcomes > 0) return "Over 99%";
  if (rounded <= 0 && summary.totalAttributedOutcomes > 0) return "Under 1%";
  return `${rounded}%`;
}

function Money({ value }: { value: number | null }) {
  if (value !== null && Number.isFinite(value)) return <>{money(value)}</>;
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not available</span>
    </>
  );
}

const number = "px-4! sm:last:pr-6! text-right tabular-nums whitespace-nowrap";
/** Keeps the source name in view while the figures scroll on a phone. */
const pinned = "sticky left-0 z-10 px-4! sm:px-6!";

/** Shows what each listing site and ad platform costs per inquiry, tour and lease or closing. */
export function IlsComparisonCard({ summary, className = "" }: { summary: IlsComparisonSummary; className?: string }) {
  const { outcomes, unit } = wording[summary.outcomeScope];
  const verified = share(summary);
  const excluded = [
    ...new Set(summary.excludedNonLeadSources.map((key) => nonLeadLabels[key] ?? getMarketingChannelLabel(key))),
  ];
  return (
    <section className={`console-panel ${className}`.trim()} aria-label="Listing sites compared with paid media">
      <div className="console-panel-heading">
        <div>
          <h2>Listing sites vs. paid media</h2>
          <p>What each source costs for every inquiry, tour and {unit}</p>
        </div>
      </div>

      <div className="border-b border-slate-100 p-5 sm:p-6">
        {summary.totalOutcomes === 0 ? (
          <p className="text-lg font-medium leading-7 text-slate-900">No recorded outcomes in this period</p>
        ) : (
          <>
            <p className="flex flex-wrap items-baseline gap-x-2 text-slate-900">
              {verified ? (
                <>
                  <strong className="text-3xl font-semibold tracking-tight">{verified}</strong>{" "}
                  <span className="text-base">of {outcomes} with a verified source</span>
                </>
              ) : (
                <span className="text-lg font-medium leading-7">Verified source share not available</span>
              )}
            </p>
            <p className="mt-1 text-sm text-slate-600">
              {count(summary.totalAttributedOutcomes)} attributed · {count(summary.totalUnattributedOutcomes)} unknown
            </p>
          </>
        )}
      </div>

      {summary.headlineComparisonHeld && (
        <div role="status" className="flex gap-3 border-b border-amber-200 bg-amber-50 px-5 py-4 text-sm leading-6 text-amber-950 sm:px-6">
          <CircleAlert size={18} className="mt-0.5 shrink-0 text-amber-800" aria-hidden="true" />
          <div>
            <p className="font-semibold">Wait before changing a package</p>
            <p>{summary.holdReason ?? "Some records are missing, so these sources cannot be compared fairly yet."}</p>
          </div>
        </div>
      )}

      {summary.rows.length ? (
        <div role="region" aria-label="Cost by source" tabIndex={0} className="relative overflow-x-auto">
          <table className="console-table min-w-[840px]">
            <caption className="sr-only">Spend, results and unit costs for each source</caption>
            <thead>
              <tr>
                <th scope="col" className={pinned}>Source</th>
                {["Spend", "Inquiries", "Tours", summary.outcomeLabel, "Cost / inquiry", "Cost / tour", `Cost / ${unit}`].map((label) => (
                  <th key={label} scope="col" className={number}>{label}</th>
                ))}
              </tr>
            </thead>
            {sections.map(({ category, title }) => {
              const rows = summary.rows.filter((row) => row.category === category);
              return rows.length > 0 && (
                <tbody key={category}>
                  <tr>
                    <th scope="rowgroup" colSpan={8} className="px-4! sm:px-6! normal-case! tracking-normal!">
                      <span className="sticky left-4 inline-block sm:left-6">{title}</span>
                    </th>
                  </tr>
                  {rows.map((row) => (
                    <tr key={row.key}>
                      <th scope="row" className={`${pinned} in-[tr:last-child]:border-b-0! bg-white! text-sm! font-medium! normal-case! tracking-normal! text-slate-900!`}>
                        {row.label}
                      </th>
                      <td className={number}><Money value={row.spend} /></td>
                      <td className={number}>{count(row.inquiries)}</td>
                      <td className={number}>{count(row.tours)}</td>
                      <td className={number}>{count(row.outcomes)}</td>
                      <td className={number}><Money value={row.costPerInquiry} /></td>
                      <td className={number}><Money value={row.costPerTour} /></td>
                      <td className={`${number} font-semibold text-slate-900!`}><Money value={row.costPerOutcome} /></td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      ) : (
        <div className="console-empty">
          <Scale size={27} strokeWidth={1.2} aria-hidden="true" />
          <strong>No sources to compare yet</strong>
          <p>Costs appear here once listing site or ad spend and inquiries are recorded for this period.</p>
        </div>
      )}

      {(summary.rows.length > 0 || excluded.length > 0 || summary.ilsSpendProrated) && (
        <div className="space-y-1 border-t border-slate-100 px-5 py-4 text-xs leading-5 text-slate-600 sm:px-6">
          {summary.ilsSpendProrated && (
            <p>
              {`Listing site costs prorated from monthly packages to ${summary.periodDays} ${summary.periodDays === 1 ? "day" : "days"}, counting only the days each package was active`}
            </p>
          )}
          {summary.rows.length > 0 && (
            <p>A dash means the spend is unknown or there is nothing to divide it by. It never means free.</p>
          )}
          {excluded.length > 0 && <p>Excluded from lead counts: {excluded.join(", ")}</p>}
        </div>
      )}
    </section>
  );
}
