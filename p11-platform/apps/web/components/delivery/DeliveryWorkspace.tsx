"use client";
import { draftForRequest, recoveryInput, savedState } from "@/utils/delivery/recovery";
import { useSearchParams } from "next/navigation";
import { inquiryOutcomesHref, reportOutcomeScope } from "@/utils/delivery/outcome-scope";
import { FunnelSummary } from "@/components/client-portal/FunnelSummary";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePropertyContext } from "@/components/layout/PropertyContext";
import {
  deliveryCommand,
  type DeliveryInput,
  type Workspace,
} from "@/utils/delivery/contracts";
import { OutcomesPanel, ReportsPanel } from "./DeliveryPanels";
import { useUnsavedChanges } from "@/utils/use-unsaved-changes";
import { button } from "./styles";
const tabs = {
  reports: "Client reports",
  outcomes: "Inquiry outcomes",
} as const;
export function DeliveryWorkspace() {
  const { currentProperty, hasLoadedProperties } = usePropertyContext();
  const params = useSearchParams();
  const initialTab = params.get("tab") === "outcomes" ? "outcomes" : "reports";
  const salesLeadId = initialTab === "outcomes" && params.get("propertyId") === currentProperty.id
    && reportOutcomeScope(currentProperty.model) === "for_sale" ? params.get("lead") : null;
  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-7">
        <h1 className="mt-2 text-3xl font-medium tracking-tight text-slate-950">
          Client reporting
        </h1>
        <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
          Review results and publish client reports for {currentProperty.name}.
          Manage projects, assignments and deadlines in Basecamp.
        </p>
      </div>
      {hasLoadedProperties && currentProperty.id ? (
        <WorkspaceBody
          key={[currentProperty.id, initialTab, salesLeadId].join("/")}
          propertyId={currentProperty.id}
          initialTab={initialTab}
          salesLeadId={salesLeadId}
        />
      ) : (
        <p>Select a property to get started.</p>
      )}
    </div>
  );
}
async function request(url: string, init?: RequestInit) {
  const r = await fetch(url, { cache: "no-store", ...init });
  let d;
  try {
    d = await r.json();
  } catch {
    throw Error("The reply was interrupted. Check the saved request.");
  }
  if (!r.ok)
    throw Object.assign(
      Error(d.error || "The request could not be confirmed."),
      { status: r.status },
    );
  return d;
}
function WorkspaceBody({ propertyId, initialTab, salesLeadId }: {
  propertyId: string;
  initialTab: keyof typeof tabs;
  salesLeadId: string | null;
}) {
  const { currentProperty } = usePropertyContext();
  const [data, setData] = useState<Workspace | null>(null),
    [editing, setEditing] = useState<string | null>(null),
    [tab, setTab] = useState<keyof typeof tabs>(initialTab),
    [offset, setOffset] = useState(0),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [unrecorded, setUnrecorded] = useState(false),
    [draft, setDraft] = useState<ReturnType<typeof draftForRequest>>(null),
    [pending, setPending] = useState<string | null>(null),
    [search, setSearch] = useState("");
  useUnsavedChanges(!!editing);
  const alive = useRef(false),
    generation = useRef(0),
    lock = useRef(false);
  const refresh = useCallback(async () => {
    const g = ++generation.current;
    const d = await request(
      "/api/delivery?" +
        new URLSearchParams({ propertyId, offset: String(offset), search,
          ...(salesLeadId ? { leadId: salesLeadId } : {}) }),
    );
    if (d.propertyId !== propertyId || d.state !== "ready")
      throw Error("The response does not match this property.");
    if (alive.current && g === generation.current) {
      setData(d);
      const saved = sessionStorage.getItem(
        `p11.delivery.v1:${d.actorId}:${propertyId}`,
      );
      setUnrecorded(false);
      setDraft(saved ? draftForRequest(sessionStorage.getItem(`p11.delivery.v1:${d.actorId}:${propertyId}:month`), saved) : null);
      setPending(saved && /^[a-f0-9-]{36}$/.test(saved) ? saved : null);
    }
  }, [propertyId, offset, search, salesLeadId]);
  useEffect(() => {
    alive.current = true;
    void refresh().catch((e) => {
      if (alive.current) setError(e.message);
    });
    return () => {
      alive.current = false;
    };
  }, [refresh]);
  async function run(fn: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      if (alive.current)
        setError(
          e instanceof Error
            ? e.message
            : "The request could not be confirmed.",
        );
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const key = data ? `p11.delivery.v1:${data.actorId}:${propertyId}` : "";
  // A receipt can arrive while reloading its new revision fails. Do not
  // offer another approval or publication against the stale on-screen copy.
  async function refreshAfterWrite() {
    if (!alive.current) return;
    setEditing(null);
    try {
      await refresh();
    } catch {
      if (alive.current) setData(null);
      throw Error("Your change was saved. Refresh to load the updated records before continuing.");
    }
  }
  async function save(input: DeliveryInput) {
    if (!data || pending || lock.current) return false;
    let success = false;
    await run(async () => {
      const parsed = deliveryCommand.safeParse({
        requestId: crypto.randomUUID(),
        expectedActorId: data.actorId,
        propertyId,
        input,
      });
      if (!parsed.success) {
        throw Error(input.operation === "outcomes"
          ? "Check the inquiry, outcome, date and source reference. Use at least three characters for the reference."
          : "Review the required fields before saving.");
      }
      const c = parsed.data;
      sessionStorage.setItem(key, c.requestId);
      setUnrecorded(false);
      setDraft(input.operation === "report_draft" ? input : null);
      if (input.operation === "report_draft") sessionStorage.setItem(key + ":month", c.requestId + "/" + input.month);
      setPending(c.requestId);
      try {
        const r = await request("/api/delivery", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(c),
        });
        const state = savedState(r, {requestId:c.requestId,actorId:data.actorId,propertyId}, false);
        sessionStorage.removeItem(key);
        sessionStorage.removeItem(key + ":month");
        if (alive.current) {
          setPending(null);
          setNotice(state === "closed" ? "This request was closed without saving." : input.operation === "report_draft" ?
            (r.existing ? "This month already has a report. Review it below." : "Monthly draft prepared. Review it below before publishing.") :
            "Your change was saved.");
        }
        success = state === "saved";
        await refreshAfterWrite();
      } catch (e) {
        if (
          (e as { status?: number }).status &&
          (e as { status: number }).status < 500
        ) {
          sessionStorage.removeItem(key);
          sessionStorage.removeItem(key + ":month");
          if (alive.current) setPending(null);
        }
        throw e;
      }
    });
    return success;
  }
  async function recover(action: "check" | "close" | "retry" = "check") {
    if (!pending || !data) return;
    await run(async () => {
      const expected = {requestId:pending, propertyId, actorId:data.actorId};
      const receipt = await request("/api/delivery?" + new URLSearchParams({propertyId, receiptId:pending}));
      let state = savedState(receipt, expected);
      if (state === "missing") {
        const input = recoveryInput(action, draft);
        if (!input) {
          if (alive.current) setUnrecorded(true);
          return;
        }
        // Reuse the original request ID even if the first save is still in flight.
        const result = await request("/api/delivery", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({requestId:pending,expectedActorId:data.actorId,propertyId,input}),
        });
        state = savedState(result, expected, false);
      }
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(key + ":month");
      if (!alive.current) return;
      setUnrecorded(false);
      setPending(null);
      setNotice(state === "closed" ? "The unused request was closed. You can submit a new one." :
        draft ? "The report is saved. Review it below." : "Your earlier change was saved.");
      if (state === "closed") await refresh();
      else await refreshAfterWrite();
    });
  }
  const disabled = busy || !!pending || !data?.canManage;
  const total = data
    ? tab === "reports"
      ? data.reportTotal
      : data.outcomeTotal
    : 0;
  return (
    <>
      <nav
        aria-label="Reporting sections"
        className="workspace-tabs mb-6"
      >
        {Object.entries(tabs).map(([id, label]) => (
          <button
            key={id}
            disabled={busy || !!editing}
            aria-current={tab === id ? "page" : undefined}
            onClick={() => {
              setTab(id as keyof typeof tabs);
              setOffset(0);
            }}

          >
            {label}
          </button>
        ))}
      </nav>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500">
          {!data ? error ? "Report status unknown" : "Checking access…" : data.canManage
            ? "Internal workspace · Clients see published reports only"
            : "Read-only staff access"}
        </p>
        <div className="flex gap-4">
          <Link
            href="/dashboard/agency"
            className="text-sm text-[#a53212] underline"
          >
            Review product issues
          </Link>
          <button
            className={button}
            disabled={busy || !!editing}
            onClick={() => void run(refresh)}
          >
            Refresh
          </button>
        </div>
      </div>
      {salesLeadId && tab === "outcomes" && (
        <Link className="mb-4 inline-block text-sm underline" href={inquiryOutcomesHref(propertyId)}>
          View all inquiry outcomes
        </Link>
      )}
      {editing && <p role="status" className="mb-4 text-sm text-amber-900">Save or discard the open report edits before switching reports or refreshing.</p>}
      {error && (
        <p
          role="alert"
          className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"
        >
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mb-4 text-sm text-emerald-800">
          {notice}
        </p>
      )}
      {pending && (
        <section className="mb-5 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <h2 className="font-medium">{draft ? "Monthly draft for " + draft.month : "Earlier change"}</h2>
          <p className="my-2 text-sm">
            {unrecorded ? "There is no saved result yet. Check again or close the unused request." :
              "We did not receive confirmation. Check whether the change was saved before trying again."}
          </p>
          {unrecorded && <>
            {draft && <button className={button + " mr-2"} disabled={busy} onClick={() => void recover("retry")}>Retry this draft</button>}
            <button className={button + " mr-2"} disabled={busy} onClick={() => void recover("close")}>Close unused request</button>
          </>}
          <button
            className={button}
            disabled={busy}
            onClick={() => void recover()}
          >
            Check saved result
          </button>
        </section>
      )}
      {!data && error ? null : !data ? (
        <p role="status">Loading reports and results…</p>
      ) : (
        <>
          {tab === "outcomes" && (
            <>
              {!salesLeadId && <FunnelSummary scope={reportOutcomeScope(currentProperty.model)}
                current={data.funnel}
                previous={data.previousFunnel}
              />}
              <OutcomesPanel
                salesLeadId={salesLeadId}
                data={data}
                disabled={disabled}
                save={save}
                search={search}
                setSearch={setSearch}
              />
            </>
          )}
          {tab === "reports" && (
            <ReportsPanel data={data} disabled={disabled} save={save} editing={editing} setEditing={setEditing} />
          )}
          {total > 50 && (
            <div className="mt-6 flex items-center justify-between gap-3 text-sm">
              <span>
                Showing {offset + 1}–{Math.min(offset + 50, total)} of {total}
              </span>
              <div className="flex gap-2">
                <button
                  className={button}
                  disabled={busy || !!editing || offset === 0}
                  onClick={() => setOffset((n) => Math.max(0, n - 50))}
                >
                  Previous page
                </button>
                <button
                  className={button}
                  disabled={busy || !!editing || offset + 50 >= total}
                  onClick={() => setOffset((n) => n + 50)}
                >
                  Next page
                </button>
              </div>
            </div>
          )}
          <Link
            href="/dashboard/activity"
            className="mt-8 inline-block text-sm text-[#a53212] underline"
          >
            View activity history
          </Link>
        </>
      )}
    </>
  );
}
