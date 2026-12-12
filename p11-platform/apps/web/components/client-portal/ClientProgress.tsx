import type { PortalData } from "@/utils/client-portal/contracts";
import { FunnelSummary } from "./FunnelSummary";
const labels: Record<string, string> = {
  spend: "Marketing spend",
  clicks: "Clicks",
  impressions: "Impressions",
  conversions: "Reported conversions",
  cpc: "Cost per click",
  cpa: "Cost per reported conversion",
  ctr: "Click-through rate",
};
export function ClientProgress({ data }: { data: PortalData }) {
  return (
    <>
      <section className="console-panel mb-6 p-5 sm:p-6">
        <div className="flex flex-wrap justify-between gap-3">
          <h2 className="text-lg font-medium">How this period compares</h2>
          <span className="text-xs text-slate-500">
            Previous {data.period.days} days
          </span>
        </div>
        <div className="mt-5 grid gap-5 sm:grid-cols-3">
          {(["spend", "clicks", "impressions"] as const).map((k) => {
            const change = data.comparison?.changes[k];
            return (
              <div key={k}>
                <p className="text-xs text-slate-500">{labels[k]}</p>
                <p className="mt-2 text-2xl font-medium">
                  {change == null
                    ? "Not comparable"
                    : `${change > 0 ? "+" : ""}${change.toFixed(1)}%`}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {change == null
                    ? data.comparison ? "Previous value unavailable or zero" : "Coverage is incomplete or accounts cannot be matched across both periods"
                    : "Compared with the previous period"}
                </p>
              </div>
            );
          })}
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
