'use client';
import { Ga4Traffic } from '@/components/charts/Ga4Traffic'
import { ReportPagination } from '@/components/charts/ReportPagination'
import { displayAccountId, recentImportIssues } from '@/utils/analytics/import-status'
import { useSearchParams } from 'next/navigation'
import { AdAccountConnections } from '@/components/settings/AdAccountConnections'
import { readReportScope, reportHref } from '@/utils/analytics/reporting-period'
import type { BiReport } from '@/utils/analytics/report-data'
import { formatWhen } from '@/utils/format/display'
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePropertyContext } from '@/components/layout/PropertyContext';
import { pendingPipeline } from '@/utils/pipelines/contracts';
const button = 'rounded-lg border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-40', field = 'mt-1 w-full rounded-lg border border-border bg-background px-3 py-2', card = 'rounded-xl border border-border bg-card p-4 sm:p-6';
const storageKey = (actor: string, property: string) => `p11.pipeline.v1:${actor}:${property}`;
const label = (value: string, warning?: string | null) => value === 'complete' && warning ? 'Partially completed' : ({ pending: 'Queued', running: 'Running', complete: 'Completed', partial: 'Partially completed', failed: 'Failed', cancelled: 'Stopped' }[value] || 'Status unknown');
const date = (value: string | null) => value ? formatWhen(value) : 'Not recorded';
const periodLabel = (value: string) => value.toLowerCase().replaceAll('_', ' ').replace(/^./, first => first.toUpperCase());
const channel = (value: string) => value === 'google_ads' ? 'Google Ads' : value === 'meta_ads' ? 'Meta Ads' : value === 'ga4' ? 'Google Analytics 4' : value;
const actionLabel = (value: string) => ({ 'pipeline.import.requested': 'Import requested', 'pipeline.import.retry_requested': 'Retry requested', 'pipeline.import.stopped': 'Import stopped', 'pipeline.import.progress_reviewed': 'Saved progress reviewed', 'pipeline.import.queued': 'Service import queued', 'pipeline.import.started': 'Worker started', 'pipeline.import.progress': 'Records saved', 'pipeline.import.report_saved': 'Source report retained', 'pipeline.import.account_progress': 'Account progress saved', 'pipeline.import.finished': 'Worker finished' }[value] || value);
function evidenceSummary(value: unknown): string {
    if (value === null || value === undefined)
        return 'No earlier state';
    if (Array.isArray(value))
        return value.map(evidenceSummary).join('\n');
    if (typeof value !== 'object')
        return 'No saved detail';
    const v = value as Record<string, unknown>;
    if (v.job)
        return evidenceSummary(v.job) + (Array.isArray(v.accounts) ? '\n' + evidenceSummary(v.accounts) : '');
    if (v.connection_id)
        return `${channel(String(v.platform))} · ${displayAccountId(String(v.platform), String(v.account_id))}: ${v.offset ?? 0} saved of ${v.reportRows ?? 'unreceived'} source rows. ${v.done ? 'Account finished.' : 'Account unfinished.'}${v.error ? ' ' + v.error : ''}`;
    return `${label(String(v.status), typeof v.error_message === 'string' ? v.error_message : null)} · ${v.records_imported ?? 'Unknown'} records saved. ${v.date_range ?? 'Period not recorded'}. ${v.current_step ?? ''}`;
}
type Job = {
    id: string;
    status: string;
    revision: number;
    channels: string[];
    date_range: string;
    created_at: string;
    reference_at: string | null;
    started_at: string | null;
    completed_at: string | null;
    records_imported: number | null;
    current_step: string | null;
    error_message: string | null;
    control_version: number | null;
    recovery_version: number | null;
    retry_of: string | null;
    requested_actor_id: string | null;
    lease_expires_at: string | null;
    attempts: number;
};
type Connection = {
    id: string;
    platform: string;
    accountId: string;
    name: string | null;
    active: boolean;
    lastSyncedAt: string | null;
    lastError: string | null;
};
type Account = {
    connection_id: string;
    platform: string;
    account_id: string;
    offset: number;
    done: boolean;
    error: string | null;
    reportRows: number | null;
    reportHash: string | null;
};
type History = {
    id: string;
    action: string;
    actorName: string;
    note: string | null;
    before_state: unknown;
    after_state: unknown;
    created_at: string;
};
type Page<T> = {
    items: T[];
    count: number;
    hash: string;
    offset: number;
};
type Reply = {
    propertyId: string;
    actorId?: string;
    id?: string;
    jobId?: string;
    status?: string;
    canManage?: boolean;
    job?: Job;
    accounts?: Account[];
    checkpointAvailable?: boolean;
    workerHold?: string | null;
    connectionsHash?: string;
    connections?: Connection[];
} & Partial<Page<Job | History>>;
function PropertyPipelines({ propertyId, propertyName }: {
    propertyId: string;
    propertyName: string;
}) {
    const params = useSearchParams();
    const scope = readReportScope(params ?? new URLSearchParams(), propertyId);
    const {start, end} = scope;
    const [refresh, setRefresh] = useState(0);
    const [snapshot, setSnapshot] = useState<{key:string; coverage?:BiReport['coverage']; error?:string}>();
    const coverageKey = [propertyId,start,end,refresh].join('|');
    const coverage = snapshot?.key === coverageKey ? snapshot : undefined;
    useEffect(() => {
        const controller = new AbortController();
        const filters = new URLSearchParams({kind:'coverage',propertyId,startDate:start,endDate:end,compare:'false'});
        void fetch('/api/analytics/reports?' + filters, {signal:controller.signal,cache:'no-store'}).then(async response => {
            const result = await response.json();
            if (!response.ok || result.propertyId !== propertyId || !Array.isArray(result.coverage?.accounts)) {
                throw new Error('Account coverage is unavailable for those dates. Refresh to try again.');
            }
            if (!controller.signal.aborted) setSnapshot({key:coverageKey, coverage:result.coverage});
        }).catch(() => {
            if (!controller.signal.aborted) setSnapshot({key:coverageKey,error:'Could not confirm saved days. Refresh to try again.'});
        });
        return () => controller.abort();
    },[propertyId,start,end,coverageKey]);
    const controller = useRef<AbortController | null>(null), locked = useRef(false);
    const [actor, setActor] = useState(''), [canManage, setCanManage] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [message, setMessage] = useState(''), [pending, setPending] = useState<{
        id: string;
    } | null>(null);
    const [connectionsHash, setConnectionsHash] = useState('');
    const [workerHold, setWorkerHold] = useState<string | null>(null);
    const [list, setList] = useState<Page<Job> | null>(null), [connections, setConnections] = useState<Connection[]>([]), [selection, setSelection] = useState<string[]>([]), [period, setPeriod] = useState('LAST_30_DAYS'), [selected, setSelected] = useState<Job | null>(null), [accounts, setAccounts] = useState<Account[]>([]), [checkpoint, setCheckpoint] = useState(false), [history, setHistory] = useState<Page<History> | null>(null), [note, setNote] = useState(''), [checkedAt, setCheckedAt] = useState('');
    async function request(input: Record<string, unknown>, method: 'GET' | 'POST' = 'GET', expectedActor = actor): Promise<Reply> {
        const q = new URLSearchParams(method === 'GET' ? Object.fromEntries(Object.entries({ ...input, propertyId }).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) : {});
        const response = await fetch('/api/pipelines/controls' + (method === 'GET' ? '?' + q : ''), { method, cache: 'no-store', signal: controller.current?.signal, ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...input, propertyId, expectedActorId: expectedActor }) } : {}) });
        const result = await response.json();
        if (!response.ok)
            throw new Error(result.error || 'Import history is unavailable.');
        if (result.propertyId !== propertyId || method === 'POST' && input.id && result.id !== input.id || method === 'GET' && expectedActor && result.actorId !== expectedActor)
            throw new Error('This response does not match the current account or property.');
        return result;
    }
    function applyList(r: Reply) {
        const current = r.connections ?? [];
        setSelection(previous => previous.filter(id => current.some(connection =>
            connection.id === id && connection.active && connections.some(saved =>
                saved.id === id && saved.platform === connection.platform && saved.accountId === connection.accountId))));
        setConnectionsHash(r.connectionsHash || '');
        setList(r as Page<Job>);
        setConnections(current);
        setCanManage(!!r.canManage);
        setCheckedAt(new Date().toISOString());
    }
    useEffect(() => {
        const abort = new AbortController();
        controller.current = abort;
        void request({ kind: 'list' }, 'GET', '').then(r => {
            if (abort.signal.aborted)
                return;
            const raw = sessionStorage.getItem(storageKey(r.actorId!, propertyId));
            if (raw) {
                const parsed = pendingPipeline.safeParse(JSON.parse(raw));
                if (!parsed.success)
                    throw new Error('This browser has an unreadable saved import request. Keep this tab and contact your administrator.');
                setPending(parsed.data);
            }
            setActor(r.actorId!);
            applyList(r);
        }).catch(e => {
            if (!abort.signal.aborted)
                setError(e instanceof Error ? e.message : 'Import history is unavailable.');
        });
        return () => abort.abort();
        // Property-keyed component aborts all old requests before another property loads.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [propertyId]);
    async function work(fn: () => Promise<void>) {
        if (locked.current)
            return;
        locked.current = true;
        setBusy(true);
        setError('');
        setMessage('');
        try {
            await fn();
        }
        catch (e) {
            if (!controller.current?.signal.aborted)
                setError(e instanceof Error ? e.message : 'Import result could not be confirmed.');
        }
        finally {
            locked.current = false;
            if (!controller.current?.signal.aborted)
                setBusy(false);
        }
    }
    async function loadList(offset = 0, hash?: string) { applyList(await request({ kind: 'list', offset, expectedHash: hash })); }
    async function choose(id: string) {
        const [r, h] = await Promise.all([request({ kind: 'job', id }), request({ kind: 'history', id })]);
        setCheckedAt(new Date().toISOString());
        setSelected(r.job!);
        setAccounts(r.accounts || []);
        setCheckpoint(!!r.checkpointAvailable);
        setWorkerHold(r.workerHold || null);
        setCanManage(!!r.canManage);
        setHistory(h as Page<History>);
        setNote('');
    }
    async function settle(result: Reply) {
        sessionStorage.removeItem(storageKey(actor, propertyId));
        setPending(null);
        await loadList();
        if (result.jobId)
            await choose(result.jobId);
        else if (selected)
            await choose(selected.id);
        setMessage(result.status === 'cancelled_request' ? 'Unused request cancelled.' : result.status === 'cancelled' ? 'Import stopped. Saved records are retained.' : result.status === 'reviewed' ? 'Progress review saved.' : 'Import request recorded. Waiting for the worker or its recorded result.');
    }
    async function decide(input: Record<string, unknown>) {
        if (!actor || pending)
            return;
        const id = crypto.randomUUID();
        sessionStorage.setItem(storageKey(actor, propertyId), JSON.stringify({ id }));
        setPending({ id });
        await settle(await request({ ...input, id }, 'POST'));
    }
    useEffect(() => {
        if (!actor || pending || note || busy || !list?.items.some(j => ['pending', 'running'].includes(j.status)))
            return;
        const timer = window.setInterval(() => {
            if (document.visibilityState === 'visible' && !locked.current)
                void work(async () => {
                    await loadList(list.offset);
                    if (selected)
                        await choose(selected.id);
                });
        }, 15000);
        return () => window.clearInterval(timer);
        // Poll only idle, visible reviews; preserve written notes and unresolved decisions.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [actor, pending, note, busy, list, selected]);
    const disabled = busy || !!pending || !canManage || !actor;
    return <main className="space-y-6 p-4 text-foreground sm:p-8" aria-label="Import controls">
  <header className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-2xl font-semibold">Data imports</h1><p className="mt-2 text-muted-foreground">Import advertising and website data for {propertyName} and review saved results.</p></div><div className="flex flex-wrap gap-2"><button className={button} disabled={busy || !actor} onClick={() => void work(async () => {
            setRefresh(value => value + 1);
            await loadList();
            if (selected)
                await choose(selected.id);
        })} aria-label="Refresh imports" >Refresh</button><Link className={button} href={reportHref('campaigns',scope)}>Open campaign performance</Link></div></header>
  {error && <p role="alert" className="rounded-lg border border-amber-500 p-3">{error} Previously loaded progress may be out of date.</p>}{message && <p role="status" className="rounded-lg border border-border p-3">{message}</p>}{!list && !error && <p role="status">Loading import history…</p>}
  {pending && <section aria-label="Unconfirmed import request" className={card}><h2 className="font-semibold">Your last change may not have saved</h2><p className="mt-2 text-sm">The last reply was not confirmed. Check its result before starting another request. Cancelling an unused request prevents it from running later; completed decisions stay recorded.</p><div className="mt-3 flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={() => void work(async () => settle(await request({ kind: 'command', id: pending.id })))} aria-label="Check request result">Check</button><button className={button} disabled={busy || !canManage} onClick={() => void work(async () => settle(await request({ operation: 'cancel_request', id: pending.id }, 'POST')))}>Cancel unused request</button></div></section>}
  <section id="connections" aria-label="Connections" className={card + ' scroll-mt-24 space-y-3'}>
    <h2 className="text-lg font-semibold">Connections</h2>
    <p className="text-sm text-muted-foreground">All linked accounts · {start} to {end} UTC. Missing rows can reflect a reporting gap or no activity.</p>
    {!coverage && <p role="status" className="text-sm">Checking saved days…</p>}
    {coverage?.error && <p role="alert" className="text-sm">{coverage.error}</p>}
    <AdAccountConnections propertyId={propertyId} propertyName={propertyName} coverage={coverage?.coverage} issues={recentImportIssues(list)}
      onChanged={()=>{
        setSelection([]);
        setRefresh(value => value + 1);
        void work(()=>loadList());
      }}/>
    {connections.some(c => c.platform === 'ga4') && <Ga4Traffic key={checkedAt} scope={scope} compact />}
    <a href="#import-history" className="inline-block py-1 text-sm underline">Review failed jobs and retries</a>
  </section>
  {list && <>
  <section className={card} aria-label="New import"><h2 className="text-lg font-semibold">Import accounts</h2><p className="mt-2 text-sm text-muted-foreground">Choose active accounts and a period. The request keeps these sources and each account’s reporting dates. Saved progress can be reviewed before another import.</p>{!canManage && <p className="mt-2 text-sm">An administrator or manager can request and control imports.</p>}
   <div className="mt-4 grid gap-3 sm:grid-cols-2">{connections.map(c => <article className="min-w-0 rounded-lg border border-border p-4" key={c.id}><label className="flex items-start gap-2"><input type="checkbox" disabled={disabled || !c.active || !['google_ads', 'meta_ads', 'ga4'].includes(c.platform)} checked={selection.includes(c.id)} onChange={e => setSelection(old => e.target.checked ? [...old, c.id] : old.filter(id => id !== c.id))}/><span className="break-words">{c.name || displayAccountId(c.platform, c.accountId)} · {channel(c.platform)}</span></label><p className="mt-2 text-xs text-muted-foreground">Account {displayAccountId(c.platform, c.accountId)} · {c.active ? 'Connected; provider access not checked' : 'Inactive'} · Last successful sync: {date(c.lastSyncedAt)}</p>{c.lastError && <p className="mt-2 break-words text-sm">Last reported error: {c.lastError}</p>}</article>)}</div>{connections.length === 0 && <p className="mt-4 text-sm">Link an ad account or Analytics property in <a href="#connections" className="underline">Connections</a> to request an import.</p>}
   {canManage && connections.length > 0 && !selection.length && <p className="mt-3 text-sm text-muted-foreground">{connections.some(c => c.active && ['google_ads','meta_ads','ga4'].includes(c.platform))
     ? 'Select at least one active account above to request an import.' : 'Resume a paused connection or link a supported account first.'}</p>}
   <div className="mt-4 flex flex-wrap items-end gap-3"><label className="text-sm">Import period<select className={field} value={period} disabled={disabled} onChange={e => setPeriod(e.target.value)}>{[['TODAY', 'Today'], ['YESTERDAY', 'Yesterday'], ['LAST_7_DAYS', 'Last 7 days'], ['LAST_14_DAYS', 'Last 14 days'], ['LAST_30_DAYS', 'Last 30 days'], ['THIS_MONTH', 'This month'], ['LAST_MONTH', 'Last month']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label><button className={button} disabled={disabled || selection.length === 0} onClick={() => void work(() => decide({ operation: 'start', connectionsHash, connectionIds: [...selection].sort(), dateRange: period }))}>Request import</button></div>
  </section>
  <section id="import-history" className={card + ' scroll-mt-24'} aria-label="Import history"><h2 className="text-lg font-semibold">Import history</h2><p className="mt-2 text-sm text-muted-foreground">All recorded imports for this property. Last checked: {date(checkedAt)}. Select a job to see account errors and retry options. Queued jobs are still waiting to run.</p><div className="mt-4 space-y-2">{list.items.map(j => <button key={j.id} className="w-full rounded-lg border border-border p-4 text-left hover:bg-muted disabled:opacity-40" disabled={busy} onClick={() => void work(async () => {
      await choose(j.id);
      requestAnimationFrame(()=>document.getElementById('selected-import')?.focus());
    })}><span className="block font-medium">{label(j.status, j.error_message)} · {j.channels?.map(channel).join(' + ') || 'Sources not recorded'}</span><span className="mt-1 block text-sm text-muted-foreground">{date(j.created_at)} · {j.records_imported ?? 'Unknown'} records saved{j.retry_of ? ' · Linked retry' : ''}</span></button>)}</div><ReportPagination page={list} disabled={busy} onLoad={(offset, hash) => void work(() => loadList(offset,hash))}/></section>
  </>}
  {selected && <section id="selected-import" tabIndex={-1} className={card + ' scroll-mt-24'} aria-label="Selected import"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-lg font-semibold">{label(selected.status, selected.error_message)} import</h2><button className={button} disabled={busy} onClick={() => void work(() => choose(selected.id))} aria-label="Refresh selected import">Refresh</button></div>
   <p className="mt-3">{selected.current_step || 'No step recorded'}</p><dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3"><div><dt className="text-muted-foreground">Confirmed saved records</dt><dd>{selected.records_imported ?? 'Not recorded'}</dd></div><div><dt className="text-muted-foreground">Requested period</dt><dd>{selected.date_range ? periodLabel(selected.date_range) : 'Not recorded'}</dd></div><div><dt className="text-muted-foreground">Period anchored at</dt><dd>{date(selected.reference_at || selected.created_at)}</dd></div></dl>
   {workerHold && <p role="status" className="mt-3 rounded-lg border border-amber-500 p-3">{workerHold}</p>}
   {selected.error_message && <p className="mt-3 break-words text-sm">{selected.error_message}</p>}{selected.status === 'running' && selected.lease_expires_at && Date.parse(selected.lease_expires_at) < Date.parse(checkedAt) && <p className="mt-3 text-sm">This import stopped partway. Your progress is saved, but we couldn’t confirm it resumed.</p>}{selected.control_version !== 1 && <p className="mt-3 text-sm">Older import: details about who ran it and how were not recorded at the time.</p>}
   <section aria-label="Saved account progress" className="mt-5"><h3 className="font-medium">Saved account progress</h3><p className="mt-2 text-sm text-muted-foreground">This is a record of past imports. It doesn’t show whether the ad accounts are connected right now or whether every campaign was covered.</p>{!checkpoint && <p className="mt-2 text-sm">No saved progress is available for this import.</p>}<div className="mt-3 grid gap-3 sm:grid-cols-2">{accounts.map(a => <article key={a.connection_id} className="min-w-0 rounded-lg border border-border p-3 text-sm"><p>{channel(a.platform)} · {displayAccountId(a.platform, a.account_id)}</p><p className="mt-2">Source rows: {a.reportRows ?? 'Not received'} · Saved: {a.offset} · {a.done ? 'Account finished' : 'Account unfinished'}</p>{a.error && <p className="mt-2 break-words">{a.error}</p>}{a.reportHash && <details className="mt-2"><summary>Source fingerprint</summary><p className="mt-2 break-all">{a.reportHash}</p></details>}</article>)}</div></section>
   <label className="mt-5 block text-sm">Decision note (optional)<textarea className={field} maxLength={2000} value={note} disabled={disabled} onChange={e => setNote(e.target.value)}/></label><div className="mt-3 flex flex-wrap gap-2"><button className={button} disabled={disabled} onClick={() => void work(() => decide({ operation: 'review', jobId: selected.id, revision: selected.revision, note }))}>Record progress review</button>{selected.recovery_version === 1 && ['pending', 'running'].includes(selected.status) && <button className={button} disabled={disabled} onClick={() => void work(() => decide({ operation: 'stop', jobId: selected.id, revision: selected.revision, note }))}>Stop import</button>}{selected.control_version === 1 && ['partial', 'failed', 'cancelled'].includes(selected.status) && <button className={button} disabled={disabled} onClick={() => void work(() => decide({ operation: 'retry', jobId: selected.id, revision: selected.revision, note }))}>Request linked retry</button>}</div>
   <p className="mt-3 text-xs text-muted-foreground">Stopping prevents further records from being saved and keeps the records already imported. A provider read already underway may finish. A linked retry uses the original date anchor and current authorization for the same source accounts.</p>
   <section className="mt-6" aria-label="Import decision history"><h3 className="font-semibold">Decision and worker history</h3><ol className="mt-3 space-y-3">{history?.items.map(h => <li key={h.id} className="rounded-lg border border-border p-3 text-sm"><p>{actionLabel(h.action)} · {h.actorName} · {date(h.created_at)}</p>{h.note && <p className="mt-2 break-words">{h.note}</p>}<details className="mt-2"><summary>Retained before and after</summary><div className="mt-2 space-y-2 whitespace-pre-wrap break-words"><p>Before: {evidenceSummary(h.before_state)}</p><p>After: {evidenceSummary(h.after_state)}</p></div></details></li>)}</ol>{history?.count === 0 && <p className="mt-2 text-sm">No history was recorded for this older import.</p>}<ReportPagination page={history} disabled={busy} onLoad={(offset, hash) => void work(async () => setHistory(await request({ kind: 'history', id: selected.id, offset, expectedHash: hash }) as Page<History>))}/></section>
  </section>}
 </main>;
}
export default function PipelinesPage() {
    const { currentProperty, loading, hasLoadedProperties } = usePropertyContext();
    if (loading)
        return <p role="status" className="p-8">Loading property…</p>;
    if (!hasLoadedProperties)
        return <p role="alert" className="p-8">Your property records are unavailable. Reload to try again.</p>;
    return <PropertyPipelines key={currentProperty.id} propertyId={currentProperty.id} propertyName={currentProperty.name}/>;
}
