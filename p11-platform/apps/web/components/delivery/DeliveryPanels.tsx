"use client";
import {reportOutcomeScope, supportsOutcome, tracksLeases} from "@/utils/delivery/outcome-scope";
import {
  useEffect,
  useRef,
  useState,
  useId,
  cloneElement,
  type ReactNode,
  type ReactElement,
} from "react";
import {
  stages,
  type Workspace,
  type Outcome,
  type OutcomeInput,
  type DeliveryReport,
} from "@/utils/delivery/contracts";
import { usePropertyContext } from "@/components/layout/PropertyContext";
import { reportAudience, reportReview } from "@/utils/delivery/review";
import { parseOutcomeCsv } from "@/utils/delivery/model";
import { buildBiReport, type BiReport } from "@/utils/analytics/report-data";
import { draftRequestAction, invalidateDraft, isDraftCurrent, startDraft, REPLACE_EDITS_PROMPT } from "@/utils/delivery/narrative-draft-state";
import { button, primary, field, panel, type Save } from "./styles";
import { FunnelSummary } from "@/components/client-portal/FunnelSummary";
type Props = { data: Workspace; disabled: boolean; save: Save };
const value = (f: FormData, key: string) => String(f.get(key) ?? "").trim();
const today = () => new Date().toISOString().slice(0, 10);
const date = (d: string) =>
  new Date(d.length === 10 ? d + "T12:00:00Z" : d).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
function Label({
  text,
  children,
}: {
  text: string;
  children: ReactElement<{ id?: string }>;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {text}
      </label>
      {cloneElement(children, { id })}
    </div>
  );
}
function Empty({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-xl border border-dashed border-slate-300 p-6 text-sm leading-6 text-slate-500">
      {children}
    </p>
  );
}
function stageLabels(scope: ReturnType<typeof reportOutcomeScope>) {
  return tracksLeases(scope) ? stages : {...stages,booked:"Appointment booked",attended:"Appointment attended"};
}
export function OutcomesPanel({
  data,
  disabled,
  save,
  search,
  setSearch,
  salesLeadId,
}: Props & { search: string; setSearch: (s: string) => void; salesLeadId: string | null }) {
  const { currentProperty } = usePropertyContext();
  const scope = reportOutcomeScope(currentProperty.model);
  const salesLead = salesLeadId && scope === "for_sale"
    ? data.leads.find(l => l.id === salesLeadId) : undefined;
  const [preview, setPreview] = useState<OutcomeInput[]>([]),
    [csvError, setCsvError] = useState("");
  function template() {
    const csv =
      "lead_id,stage,occurred_on,reference\n" +
      (data.leads[0]
        ? `${data.leads[0].id},booked,${today()},Replace with your source reference\n`
        : "");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "inquiry-outcomes-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <div className="space-y-5">
      {salesLeadId ? (
        <section className={panel + " max-w-xl"}>
          <h2 className="text-lg font-medium">Record a contract or closing</h2>
          {!data.canManage ? (
            <p className="mt-2 text-sm">A manager with access to this community can record a sale.</p>
          ) : !salesLead ? (
            <p className="mt-2 text-sm" role="alert">This inquiry is unavailable in this community. Reopen it from Leads.</p>
          ) : (
            <>
              <p className="mt-2 font-medium">{salesLead.name || "Unnamed inquiry"} · {date(salesLead.created_at)}</p>
              <p className="mt-2 text-sm text-slate-600">
                Check the date against the signed contract or closing record. Saving updates reporting only. No follow-up is sent.
              </p>
              <OutcomeForm data={data} disabled={disabled} save={save} salesLead={salesLead} />
            </>
          )}
        </section>
      ) : (
      <div className="grid gap-5 lg:grid-cols-2">
        <section className={panel}>
          <h2 className="text-lg font-medium">Record an inquiry outcome</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            Choose the existing inquiry and cite your source. Repeat records are
            checked before saving. This does not change lead status or trigger a
            follow-up.
          </p>
          {scope === "other" && currentProperty.model && ["unknown","legacy_property_type"].includes(currentProperty.model.source) && <p className="mt-2 text-sm">To use leasing stages, confirm the business model in <a className="underline" href={`/dashboard/properties/${currentProperty.id}/edit`}>community setup</a>.</p>}
          <form
            className="my-4 flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setSearch(value(new FormData(e.currentTarget), "search"));
            }}
          >
            <Label text="Find an inquiry">
              <input
                className={field}
                name="search"
                defaultValue={search}
                placeholder="Name or CRM reference"
                maxLength={100}
              />
            </Label>
            <button className={button} disabled={disabled}>
              Find
            </button>
          </form>
          <p className="text-xs text-slate-500">
            Showing up to 50 matching inquiries. Narrow your search to find an
            older record.
          </p>
          <OutcomeForm data={data} disabled={disabled} save={save} />
        </section>
        <section className={panel}>
          <h2 className="text-lg font-medium">Review an outcome import</h2>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            Use the console inquiry ID, outcome, date and a source reference.
            The template includes one example to replace. Review up to 100 rows
            before saving. Correct existing outcomes individually. Accepted stages are{" "}
            {Object.keys(stages).filter(id => supportsOutcome(scope, id)).join(", ")}.
          </p>
          <button type="button" className={button + " mt-3"} onClick={template}>
            Download CSV template
          </button>
          <Label text="Choose outcomes CSV">
            <input
              className={field}
              type="file"
              accept=".csv,text/csv"
              disabled={disabled}
              onChange={async (e) => {
                setCsvError("");
                setPreview([]);
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  if (file.size > 65536)
                    throw Error("Use a file smaller than 64 KB.");
                  const rows = parseOutcomeCsv(await file.text());
                  if (rows.some(r => !supportsOutcome(scope, r.stage))) throw Error("Choose a stage listed for this community. Check the transaction type in community setup.");
                  setPreview(rows);
                } catch (err) {
                  setCsvError(
                    err instanceof Error ? err.message : "Check the file.",
                  );
                }
              }}
            />
          </Label>
          {csvError && (
            <p role="alert" className="mt-3 text-sm text-amber-900">
              {csvError}
            </p>
          )}
          {preview.length > 0 && (
            <>
              <p className="my-3 text-sm font-medium">
                {preview.length} rows ready for your review
              </p>
              <div className="max-h-64 overflow-auto">
                <table className="console-table">
                  <thead>
                    <tr>
                      <th>Inquiry</th>
                      <th>Outcome</th>
                      <th>Date</th>
                      <th>Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.map((r) => (
                      <tr key={r.leadId + ":" + r.stage}>
                        <td className="break-all">
                          {data.leads.find((l) => l.id === r.leadId)?.name ??
                            r.leadId}
                        </td>
                        <td>{stageLabels(scope)[r.stage]}</td>
                        <td>{r.occurredOn}</td>
                        <td>{r.reference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <button
                className={primary + " mt-4"}
                disabled={disabled}
                onClick={async () => {
                  if (await save({ operation: "outcomes", rows: preview }))
                    setPreview([]);
                }}
              >
                Save reviewed outcomes
              </button>
            </>
          )}
        </section>
      </div>
      )}
      <h2 className="text-lg font-medium">
        {salesLeadId ? "All community outcomes" : "Recorded outcomes"} ({data.outcomeTotal})
      </h2>
      {!data.outcomes.length && (
        <Empty>
          No staff-reported outcomes on this page. Existing bookings are
          included automatically in reporting.
        </Empty>
      )}
      {data.outcomes.map((o) => (
        <article className={panel} key={o.id}>
          <div className="flex flex-wrap justify-between gap-2">
            <h3 className="font-medium">
              {o.lead_name || "Inquiry"} · {stageLabels(scope)[o.stage]}
            </h3>
            <span className="text-xs text-slate-500">
              {o.state === "withdrawn" ? "Withdrawn · " : ""}
              {date(o.occurred_on)}
            </span>
          </div>
          <p className="mt-2 text-sm text-slate-600">{o.reference}</p>
          <p className="mt-1 text-xs text-slate-500">
            {o.source === "reviewed_import"
              ? "Reviewed import"
              : "Staff report"}{" "}
            · revision {o.revision}
          </p>
          <details className="mt-4 text-sm">
            <summary className="cursor-pointer">
              Correct or withdraw this outcome
            </summary>
            <OutcomeForm
              key={o.revision}
              data={data}
              disabled={disabled}
              save={save}
              item={o}
            />
            {o.state === "active" && (
              <form
                className="mt-4 border-t border-slate-100 pt-4"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save({
                    operation: "outcome_withdraw",
                    targetId: o.id,
                    revision: o.revision,
                    reason: value(new FormData(e.currentTarget), "reason"),
                  });
                }}
              >
                <Label text="Reason for withdrawal">
                  <input
                    className={field}
                    name="reason"
                    minLength={3}
                    maxLength={1000}
                    required
                    disabled={disabled}
                  />
                </Label>
                <button className={button + " mt-3"} disabled={disabled}>
                  Withdraw outcome
                </button>
              </form>
            )}
          </details>
        </article>
      ))}
    </div>
  );
}
function OutcomeForm({
  data,
  disabled,
  save,
  item,
  salesLead,
}: Props & { item?: Outcome; salesLead?: Workspace["leads"][number] }) {
  const {currentProperty} = usePropertyContext();
  const scope = reportOutcomeScope(currentProperty.model);
  return (
    <form
      className="mt-4 space-y-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget,
          f = new FormData(form);
        if (
          await save({
            operation: "outcomes",
            rows: [
              {
                leadId: item?.lead_id ?? salesLead?.id ?? value(f, "leadId"),
                stage:
                  item?.stage ?? (value(f, "stage") as OutcomeInput["stage"]),
                occurredOn: value(f, "occurredOn"),
                source: "staff_reported",
                reference: value(f, "reference"),
                revision: item?.revision ?? null,
                reason: value(f, "reason"),
              },
            ],
          })
        )
          if (!item) form.reset();
      }}
    >
      <fieldset className="space-y-4" disabled={disabled}>
        {!item && (
          <>
            {!salesLead && <Label text="Inquiry">
              <select className={field} name="leadId" required defaultValue="">
                <option value="">Choose an inquiry</option>
                {data.leads.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name || "Unnamed inquiry"} · {date(l.created_at)} ·{" "}
                    {l.source || "Unknown source"}
                  </option>
                ))}
              </select>
            </Label>}
            <Label text="Outcome">
              <select className={field} name="stage" required>
                {salesLead && <option value="">Choose the verified outcome</option>}
                {Object.entries(stageLabels(scope)).filter(([id]) => supportsOutcome(scope, id)
                  && (!salesLead || id === "contract" || id === "closing")).map(([id, label]) => (
                  <option value={id} key={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Label>
          </>
        )}
        <Label text="Outcome date">
          <input
            className={field}
            type="date"
            name="occurredOn"
            defaultValue={item?.occurred_on ?? (salesLead ? "" : data.funnel.end)}
            min={salesLead ? new Date(salesLead.created_at).toISOString().slice(0, 10) : undefined}
            max={data.funnel.end}
            required
          />
        </Label>
        <Label text="Source reference">
          <input
            className={field}
            name="reference"
            defaultValue={item?.reference ?? ""}
            placeholder={salesLead ? "Reviewed CRM deal ID or file reference" : "Reviewed CRM record or visit log"}
            minLength={3}
            maxLength={500}
            required
          />
        </Label>
        <p className="text-xs text-slate-500">
          Use a record reference, not private applicant documents or financial
          details.
        </p>
        {item && (
          <Label text="Reason for correction">
            <textarea
              className={field}
              name="reason"
              minLength={3}
              maxLength={1000}
              rows={2}
              required
            />
          </Label>
        )}
        <button className={primary}>
          {item ? "Save correction" : "Save outcome"}
        </button>
      </fieldset>
    </form>
  );
}
type RevisionEditor = { editing: string | null; setEditing: (id: string | null) => void };
export function ReportsPanel({ data, disabled: locked, save, editing, setEditing }: Props & RevisionEditor) {
  const disabled = locked || !!editing;
  const prior = new Date(data.funnel.end + "T12:00:00Z");
  prior.setUTCDate(1);
  prior.setUTCMonth(prior.getUTCMonth() - 1);
  return (
    <div className="space-y-5">
      <section className={panel}>
        <h2 className="text-lg font-medium">
          A monthly report, ready for review
        </h2>
        <p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">
          A draft captures recorded marketing results, inquiry outcomes and
          goals. Add a plain-language explanation and summarize relevant work
          from Basecamp, then review and publish the report to assigned clients.
        </p>
        <form
          className="mt-4 flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save({
              operation: "report_draft",
              month: value(new FormData(e.currentTarget), "month"),
            });
          }}
        >
          <Label text="Reporting month">
            <input
              className={field}
              type="month"
              name="month"
              max={prior.toISOString().slice(0, 7)}
              defaultValue={prior.toISOString().slice(0, 7)}
              required
              disabled={disabled}
            />
          </Label>
          <button className={primary} disabled={disabled}>
            Prepare monthly draft
          </button>
        </form>
        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="text-sm font-medium">
            Monthly draft preparation:{" "}
            {data.policy?.enabled ? "Requested" : "Off"}
          </p>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Prepares the last completed month when the reporting service runs.
            Every draft still needs staff review and publication.{" "}
            {(data as Workspace & { draftAutomationAvailable?: boolean })
              .draftAutomationAvailable
              ? "The reporting service is enabled."
              : "Scheduled drafting awaits service activation; you can prepare drafts above."}
          </p>
          <button
            className={button + " mt-3"}
            disabled={disabled}
            onClick={() =>
              void save({
                operation: "report_policy",
                revision: data.policy?.revision ?? null,
                enabled: !data.policy?.enabled,
              })
            }
          >
            {data.policy?.enabled
              ? "Turn off monthly drafting"
              : "Request monthly drafts"}
          </button>
        </div>
      </section>
      <h2 className="text-lg font-medium">Reports ({data.reportTotal})</h2>
      {!data.reports.length && (
        <Empty>{data.canManage ? "Choose a completed month above to prepare a draft. If there are no advertising records, the draft can still include inquiry outcomes. Clients see it only after review and publication." : "No reports have been prepared. A manager can create the first draft."}</Empty>
      )}
      {data.reports.map((r) => (
        <ReportCard
          key={r.id + ":" + r.revision}
          data={data}
          report={r}
          editing={editing}
          setEditing={setEditing}
          disabled={locked || (!!editing && editing !== r.id)}
          save={save}
        />
      ))}
    </div>
  );
}
function ReportCard({
  data,
  report: r,
  disabled,
  save,
  editing,
  setEditing,
}: Props & RevisionEditor & { report: DeliveryReport }) {
  const { currentProperty } = usePropertyContext();
  const [summary, setSummary] = useState(r.summary);
  const [nextSteps, setNextSteps] = useState(r.next_steps);
  const [audience, setAudience] = useState<ReturnType<typeof reportAudience> | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [audienceError, setAudienceError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [withdraw, setWithdraw] = useState(false);
  const editable = r.state !== "published" && (r.state !== "approved" || editing === r.id);
  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState<{ caveats: string[] } | null>(null);
  const [draftError, setDraftError] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const draftGen = useRef(0);
  const draftAbort = useRef<AbortController | null>(null);
  const draftContext = useRef({ reportId: r.id, revision: r.revision, editing });
  useEffect(() => {
    draftContext.current = { reportId: r.id, revision: r.revision, editing };
  }, [r.id, r.revision, editing]);
  // A late response never lands after unmount, a revision change or another report being edited.
  useEffect(() => {
    const gen = draftGen, abort = draftAbort;
    return () => { gen.current = invalidateDraft(gen.current); abort.current?.abort(); abort.current = null; };
  }, [r.id, r.revision, editing]);
  function cancelDraft() {
    draftGen.current = invalidateDraft(draftGen.current);
    draftAbort.current?.abort(); draftAbort.current = null;
    setDrafting(false); setConfirmReplace(false);
  }
  // Populates the editable fields only. Saving, approval and publication stay manual.
  async function draftNarrative(confirmed = false) {
    if (disabled || drafting) return;
    if (draftRequestAction(dirty, confirmed) === "confirm") { setConfirmReplace(true); return; }
    setConfirmReplace(false);
    draftAbort.current?.abort();
    const ticket = startDraft(draftGen.current, r.id, r.revision);
    const controller = new AbortController();
    draftGen.current = ticket.gen; draftAbort.current = controller;
    const current = () => !controller.signal.aborted && isDraftCurrent(ticket, { gen: draftGen.current, ...draftContext.current });
    setDrafting(true); setDraftError(""); setDraftNote(null);
    try {
      const response = await fetch("/api/delivery/narrative", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store", signal: controller.signal,
        body: JSON.stringify({ propertyId: data.propertyId, reportId: r.id, expectedRevision: r.revision }),
      });
      const body = await response.json().catch(() => ({}));
      if (!current()) return;
      if (!response.ok || typeof body.summary !== "string" || typeof body.nextSteps !== "string")
        throw Error(typeof body.error === "string" && body.error ? body.error : "The draft could not be prepared.");
      setSummary(body.summary.slice(0, 4000)); setNextSteps(body.nextSteps.slice(0, 2000));
      setEditing(r.id); setReviewing(false);
      setDraftNote({ caveats: Array.isArray(body.caveats) ? body.caveats.filter((c: unknown): c is string => typeof c === "string").slice(0, 8) : [] });
    } catch (e) {
      if (current()) setDraftError(e instanceof Error ? e.message : "The draft could not be prepared.");
    } finally {
      if (draftAbort.current === controller || draftAbort.current === null) { draftAbort.current = null; setDrafting(false); }
    }
  }
  function reset() {
    cancelDraft();
    setSummary(r.summary); setNextSteps(r.next_steps); setEditing(null); setReviewing(false); setDraftNote(null);
  }
  useEffect(() => {
    if (!reviewing) return;
    const controller = new AbortController();
    void fetch("/api/client-portal/access", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const roster = await response.json();
        if (!response.ok || roster.state !== "ready" || !roster.properties.some((p: {id: string}) => p.id === data.propertyId))
          throw Error("Audience unavailable. Retry the review.");
        if (!controller.signal.aborted) setAudience(reportAudience(roster, data.propertyId));
      }).catch(() => { if (!controller.signal.aborted) setAudienceError("Audience unavailable. Retry the review."); });
    return () => controller.abort();
  }, [reviewing, data.propertyId]);
  const [preview, setPreview] = useState<BiReport | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void fetch(
      "/api/delivery?" +
        new URLSearchParams({ propertyId: data.propertyId, reportId: r.id }),
      { cache: "no-store", signal: controller.signal },
    )
      .then(async (response) => {
        const d = await response.json();
        if (
          !response.ok ||
          d.propertyId !== data.propertyId ||
          d.report?.id !== r.id ||
          d.report.state !== r.state ||
          d.report.revision !== r.revision ||
          d.report.summary !== r.summary ||
          d.report.next_steps !== r.next_steps
        )
          throw Error(d.error || "Report changed. Refresh before review.");
        if (!controller.signal.aborted) setPreview(buildBiReport(d.source));
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [data.propertyId, r.id, r.state, r.revision, r.summary, r.next_steps, attempt]);
  const { dirty, valid, next } = reportReview(r, summary, nextSteps, !!preview);
  const canTransition = !disabled && !editing && !!next && !!audience && reviewing;
  function review() {
    cancelDraft();
    setAudience(null); setAudienceError(""); setReviewing(true); setWithdraw(false);
  }
  return (
    <article className={panel}>
      <div className="flex justify-between gap-3">
        <h3 className="text-lg font-medium">
          {new Date(r.month + "T12:00:00Z").toLocaleDateString("en-US", {
            month: "long",
            year: "numeric",
            timeZone: "UTC",
          })}
        </h3>
        <span className="rounded-full bg-slate-100 px-3 py-1 text-xs capitalize">
          {r.state}
        </span>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Captured {date(r.evidence.capturedAt)} · revision {r.revision}
        {r.published_at ? " · Published " + date(r.published_at) : ""}
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-amber-900">
          {error} <button className="underline" onClick={() => { setError(""); setAttempt(n => n + 1); }}>Retry evidence</button>
        </p>
      )}
      {preview ? (
        <>
          {!preview.coverage.records && <p className="my-3 text-sm text-slate-600">No advertising data was imported for this month. Check the connected accounts before publishing. Inquiry outcomes are available separately.</p>}
          <div className="my-5 grid gap-4 sm:grid-cols-3">
            <p className="text-sm">
              <span className="block text-xs text-slate-500">
                Recorded spend
              </span>
              {preview.coverage.records
                ? preview.totals.spend === null
                  ? "Currency unavailable"
                  : `$${preview.totals.spend.toFixed(2)} USD`
                : "No data"}
            </p>
            <p className="text-sm">
              <span className="block text-xs text-slate-500">Clicks</span>
              {preview.coverage.records ? preview.totals.clicks.toLocaleString() : "No data"}
            </p>
            <p className="text-sm">
              <span className="block text-xs text-slate-500">
                Marketing coverage
              </span>
              {preview.coverage.observedDays} / {preview.coverage.requestedDays}{" "}
              dates with records
            </p>
          </div>
          <details className="mb-5 text-sm">
            <summary className="cursor-pointer">
              Source coverage and previous period
            </summary>
            <p className="my-2 text-xs text-slate-500">
              {preview.comparison ? `${preview.comparison.previousPeriod?.start} – ${preview.comparison.previousPeriod?.end} · ${preview.comparison.totals.clicks} clicks` : "Previous period unavailable."} Only recorded dates are included.
            </p>
            {preview.coverage.sources.map((s, i) => (
              <p className="my-1" key={i}>
                {s.channel}: {s.firstDate}–{s.lastDate}, {s.days} observed dates
              </p>
            ))}
          </details>
        </>
      ) : error ? null : (
        <p role="status" className="my-5 text-sm text-slate-500">
          Loading saved report evidence…
        </p>
      )}
      <FunnelSummary scope={reportOutcomeScope(currentProperty.model)}
        current={r.evidence.funnel}
        previous={r.evidence.previousFunnel}
      />
      {r.evidence.completedWork.length > 0 && (
        <section className="mb-4">
          <h4 className="text-sm font-medium">Completed work in this report</h4>
          {r.evidence.completedWork.map((w) => (
            <p className="mt-2 text-sm" key={w.id}>
              {w.title}: {w.summary}
            </p>
          ))}
        </section>
      )}
      {r.evidence.goals.length > 0 && (
        <p className="mb-4 text-sm">
          Goals captured:{" "}
          {r.evidence.goals
            .map((g) => `${g.metric}: ${g.target} (${g.type})`)
            .join(" · ")}
        </p>
      )}
      {!editable ? (
        <>
          <p className="whitespace-pre-wrap text-sm leading-6">{r.summary}</p>
          <p className="mt-3 whitespace-pre-wrap text-sm leading-6">
            <strong>Next steps:</strong> {r.next_steps}
          </p>
        </>
      ) : (<>
        {preview && data.canManage && <div className="mb-4 space-y-2">
          <button type="button" className={button} disabled={disabled || drafting || confirmReplace} onClick={() => void draftNarrative()}>
            {drafting ? "Drafting…" : "Draft executive summary & next steps"}
          </button>
          {confirmReplace && <div role="alertdialog" aria-label={REPLACE_EDITS_PROMPT} className="flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            <span>{REPLACE_EDITS_PROMPT}</span>
            <button type="button" className={button} disabled={disabled} onClick={() => void draftNarrative(true)}>Replace edits</button>
            <button type="button" className={button} onClick={() => setConfirmReplace(false)}>Cancel</button>
          </div>}
          {draftError && <p role="alert" className="text-sm text-amber-900">{draftError}</p>}
          {draftNote && <div role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
            <p>Draft populated from saved report evidence and approved recommendations. Review and edit before saving.</p>
            {draftNote.caveats.length > 0 && <ul className="mt-2 list-disc pl-5 text-xs">{draftNote.caveats.map((c, i) => <li key={i}>{c}</li>)}</ul>}
          </div>}
        </div>}
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (disabled || !valid || (!dirty && r.state !== "withdrawn")) return;
            void save({
              operation: "report_edit",
              targetId: r.id,
              revision: r.revision,
              summary,
              nextSteps,
            });
          }}
        >
          <Label text="What the results mean for your client">
            <textarea
              className={field}
              rows={4}
              name="summary"
              value={summary}
              onChange={e => { cancelDraft(); setSummary(e.target.value); setEditing(r.id); setReviewing(false); }}
              minLength={10}
              maxLength={4000}
              required
              disabled={disabled || drafting}
            />
          </Label>
          <Label text="Next steps for the coming month">
            <textarea
              className={field}
              rows={2}
              name="nextSteps"
              value={nextSteps}
              onChange={e => { cancelDraft(); setNextSteps(e.target.value); setEditing(r.id); setReviewing(false); }}
              minLength={3}
              maxLength={2000}
              required
              disabled={disabled || drafting}
            />
          </Label>
          {editing === r.id && <p role="status" className="text-sm text-amber-900">
            {dirty ? "Unsaved changes. Save a draft and review it again before approval." : "Editing this revision. Discard to return to the saved version."}
            {!valid && " Enter at least 10 characters for the summary and 3 for next steps."}
          </p>}
          <div className="flex flex-wrap gap-3">
            <button className={primary} disabled={disabled || !valid || (!dirty && r.state !== "withdrawn")}>
              {r.state === "draft" ? "Save report narrative" : "Save new draft for approval"}
            </button>
            {editing === r.id && <button type="button" className={button} disabled={disabled} onClick={reset}>Discard edits</button>}
          </div>
        </form>
      </>)}
      <div className="mt-5 flex flex-wrap gap-3 border-t border-slate-100 pt-4">
        {next && !reviewing && !editing && !withdraw && <button className={primary} disabled={disabled} onClick={review}>
          {next === "approved" ? "Review for approval" : "Review for publication"}
        </button>}
        {r.state === "approved" && !editable && !withdraw && !reviewing &&
          <button className={button} disabled={disabled} onClick={() => setEditing(r.id)}>Create revision</button>}
        {["approved", "published"].includes(r.state) && !editing && !reviewing && !withdraw &&
          <button className={button} disabled={disabled} onClick={() => setWithdraw(true)}>Withdraw report</button>}
        {["draft", "withdrawn"].includes(r.state) && !reviewing && (
          <button className={button} disabled={disabled || !!editing || dirty}
            onClick={() => void save({ operation: "report_refresh", targetId: r.id, revision: r.revision })}>
            Refresh captured results
          </button>
        )}
      </div>
      {withdraw && <div className="rounded-lg border p-4 text-sm">
        <p>Withdraw revision {r.revision} for {currentProperty.name}? This removes it from the portal and requires a new approval before republishing.</p>
        <button className={button + " mt-3 mr-2"} disabled={disabled} onClick={() => setWithdraw(false)}>Keep report</button>
        <button className={button + " text-red-800!"} disabled={disabled || !!editing} onClick={() => void save({operation: "report_transition", targetId: r.id, revision: r.revision, status: "withdrawn"})}>Confirm withdrawal</button>
      </div>}
      {reviewing && next && preview && <section aria-label="Client report preview" className="space-y-3 rounded-xl border border-slate-300 bg-slate-50 p-5 text-sm">
        <h4 className="text-base font-semibold">{currentProperty.name} · Revision {r.revision}</h4>
        <p>{date(preview.dateRange.start)} – {date(preview.dateRange.end)}</p>
        <p className="font-semibold">What this means for your property</p>
        <p className="whitespace-pre-wrap break-words">{r.summary}</p>
        <p className="font-semibold">Next steps</p>
        <p className="whitespace-pre-wrap break-words">{r.next_steps}</p>
        <h5 className="font-semibold">Clients with reporting access</h5>
        {audienceError ? <p role="alert">{audienceError}</p> : audience ? audience.length ?
          <ul>{audience.map(a => <li className="break-words" key={a.id}>{a.name} · {a.email}</li>)}</ul>
          : <p>No current clients have reporting access to this property.</p> : <p role="status">Checking client access…</p>}
        <p>{next === "approved" ? "Approval keeps this report private. Publication is a separate step." : "This report will appear in the portal for current and future clients with reporting access to this property. No email will be sent."}</p>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={disabled} onClick={() => setReviewing(false)}>Back to report</button>
          <button className={primary} disabled={!canTransition} onClick={() => {
            if (canTransition) void save({operation: "report_transition", targetId: r.id, revision: r.revision, status: next});
          }}>{next === "approved" ? "Approve" : "Publish"} revision {r.revision}</button>
        </div>
      </section>}
      <p className="mt-3 text-xs text-slate-500">
        Clients see published reports only. Saving a revision or refreshing results requires a new approval.
      </p>
    </article>
  );
}
