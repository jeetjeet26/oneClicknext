import { outcomeLabels, tracksLeases, type OutcomeScope } from "@/utils/delivery/outcome-scope";
import type { Funnel } from "@/utils/delivery/contracts";
const panel = "rounded-xl border border-slate-200 bg-white p-5 sm:p-6";
const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
/** "2026-11-05" becomes "Nov 5, 2026". Anything else is shown as given. */
function formatDay(value: string) {
  const date = new Date(value + "T00:00:00Z");
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(date.getTime()) ? dayFormat.format(date) : value;
}
export function FunnelSummary({
  current,
  previous,
  scope = "other",
}: {
  scope?: OutcomeScope;
  current: Funnel;
  previous?: Funnel;
}) {
  const { booked, attended } = outcomeLabels(scope);
  const leasing = tracksLeases(scope);
  const metrics = leasing
    ? (["inquiries", "booked", "attended", "applications", "leases"] as const)
    : (["inquiries", "booked", "attended"] as const);
  return (
    <section className={panel + " mb-6"} aria-label="Inquiry outcomes">
      <h2 className="text-lg font-medium">
        {leasing
          ? "From inquiry to lease"
          : scope === "for_sale"
            ? "From inquiry to appointment"
            : "Inquiry outcomes"}
      </h2>
      <p className="mt-2 text-sm leading-6 text-slate-600">
        Inquiries from {formatDay(current.start)} to {formatDay(current.end)} and how far each one got. Each
        inquiry counts once per stage.
      </p>
      <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-5">
        {metrics.map((k) => (
          <div key={k}>
            <p className="text-xs text-slate-500">
              {
                {
                  inquiries: "Inquiries",
                  booked,
                  attended,
                  applications: "Applications",
                  leases: "Leases",
                }[k]
              }
            </p>
            <p className="mt-2 text-2xl font-medium">{current[k].toLocaleString()}</p>
            {previous && <p className="mt-1 text-xs text-slate-500">{previous[k]} in the previous period</p>}
          </div>
        ))}
      </div>
      {scope === "for_sale" && (
        <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm">
          Contracts and closings are not tracked. These outcomes require sales records from the community’s
          CRM.
        </p>
      )}
      {scope === "mixed" && (
        <p className="mt-4 text-sm">
          This portfolio includes different business models. Select a property for its individual outcomes.
        </p>
      )}
      {scope === "other" && (
        <p className="mt-4 text-sm">
          Only inquiry and visit stages are shown. Additional outcomes depend on the community’s business
          model.
        </p>
      )}
      <p className="mt-4 text-xs leading-5 text-slate-500">
        Based on the inquiries and outcomes your team has recorded. Conversions reported by ad platforms are
        shown separately.
      </p>
      {current.sources.length > 0 && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer">View inquiry sources</summary>
          <div className="mt-3 overflow-auto">
            <table className="console-table">
              <thead>
                <tr>
                  <th>Source</th>
                  <th>Inquiries</th>
                  <th>{booked}</th>
                  {leasing && (
                    <>
                      <th>Applications</th>
                      <th>Leases</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {current.sources.map((s) => (
                  <tr key={s.source}>
                    <td>{s.source}</td>
                    <td>{s.inquiries}</td>
                    <td>{s.booked}</td>
                    {leasing && (
                      <>
                        <td>{s.applications}</td>
                        <td>{s.leases}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {!!current.campaigns?.length && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer">View acquisition campaigns</summary>
          <div className="mt-3 overflow-auto">
            <table className="console-table">
              <thead>
                <tr>
                  <th>Capture channel</th>
                  <th>UTM source</th>
                  <th>Medium</th>
                  <th>Campaign</th>
                  <th>Inquiries</th>
                  <th>{booked}</th>
                </tr>
              </thead>
              <tbody>
                {current.campaigns.map((row) => (
                  <tr key={JSON.stringify([row.captureSource, row.source, row.medium, row.campaign])}>
                    <td>{row.captureSource}</td>
                    <td>{row.source || "—"}</td>
                    <td>{row.medium || "—"}</td>
                    <td>{row.campaign || "—"}</td>
                    <td>{row.inquiries}</td>
                    <td>{row.booked}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {!!current.bookingCampaigns?.length && (
        <details className="mt-4 text-sm">
          <summary className="cursor-pointer">View campaigns on booking visits</summary>
          <p className="mt-2 text-slate-600">
            Counts bookings created during this period, including returning leads. A visitor’s original
            inquiry can belong to a different campaign.
          </p>
          <div className="mt-3 overflow-auto">
            <table className="console-table">
              <thead>
                <tr>
                  <th>UTM source</th>
                  <th>Medium</th>
                  <th>Campaign</th>
                  <th>Bookings</th>
                </tr>
              </thead>
              <tbody>
                {current.bookingCampaigns.map((row) => (
                  <tr key={JSON.stringify([row.source, row.medium, row.campaign])}>
                    <td>{row.source || "—"}</td>
                    <td>{row.medium || "—"}</td>
                    <td>{row.campaign || "—"}</td>
                    <td>{row.bookings}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
