import type { PortalData } from "@/utils/client-portal/contracts";
import { FunnelSummary } from "./FunnelSummary";
import { channelsIn, groupChange } from "./marketing-channels";
const labels: Record<string, string> = {
  spend: "Marketing spend",
  clicks: "Clicks",
  impressions: "Impressions",
  conversions: "Reported conversions",
  cpc: "Cost per click",
  cpa: "Cost per reported conversion",
  ctr: "Click-through rate",
};
/** Ad results and website sessions are compared separately, each with its own earlier figures. */
function comparisons(data: PortalData) {
  const hasAds = channelsIn(data, "ads").length > 0;
  const missing = data.comparison
    ? "Previous value unavailable or zero"
    : "Coverage is incomplete or accounts cannot be matched across both periods";
  const ads = (label: string, change: number | null | undefined) => ({
    label,
    change: hasAds ? change : null,
    note: hasAds ? missing : "No ad platform records for these dates",
    source: "Ad platforms",
  });
  return [
    ads("Ad spend", data.comparison?.changes.spend),
    ads("Ad clicks", groupChange(data, "ads", "clicks")),
    ads("Ad impressions", groupChange(data, "ads", "impressions")),
    // Google Analytics stores its sessions in the impressions column.
    ...(channelsIn(data, "website").length
      ? [{ label: "Website sessions", change: groupChange(data, "website", "impressions"), note: missing, source: "Google Analytics" }]
      : []),
  ];
}
export function ClientProgress({ data }: { data: PortalData }) {
  const items = comparisons(data);
  return (
    <>
      <section className="console-panel mb-6 p-5 sm:p-6">
        <div className="flex flex-wrap justify-between gap-3">
          <h2 className="text-lg font-medium">How this period compares</h2>
          <span className="text-xs text-slate-500">
            Previous {data.period.days} days
          </span>
        </div>
        <div className={`mt-5 grid gap-5 ${items.length > 3 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3"}`}>
          {items.map(({ label, change, note, source }) => (
            <div key={label}>
              <p className="text-xs text-slate-500">{label}</p>
              <p className="mt-2 text-2xl font-medium">
                {change == null ? "Not comparable" : `${change > 0 ? "+" : ""}${change.toFixed(1)}%`}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {change == null ? note : `${source}, compared with the previous period`}
              </p>
            </div>
          ))}
        </div>
        {!!data.goals?.length && (
          <div className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-sm font-medium">Agreed goals</h3>
            {data.goals.map((g, i) => (
              <p key={i} className="mt-2 text-sm text-slate-600">
                {g.propertyName} · {labels[g.metric] ?? g.metric}:{" "}
                {g.target.toLocaleString()} ({g.type.replaceAll("_", " ")})
              </p>
            ))}
            <p className="mt-2 text-xs text-slate-500">
              Your team sets these goals. Their reporting
              periods may differ from the dates above.
            </p>
          </div>
        )}
      </section>
      {data.funnel && (
        <FunnelSummary scope={data.outcomeScope} current={data.funnel} previous={data.previousFunnel} />
      )}
    </>
  );
}
