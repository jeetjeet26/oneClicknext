'use client';
import { AuditMethod } from '@/components/propertyaudit/AuditMethod'
import { auditNameIssue, describeBasis, type MentionBases, type VisibilityEvidence } from '@/utils/propertyaudit/measurement-display'
import { getSurfaceLabel } from '@/utils/propertyaudit/types'
import {AuditRecommendationWork} from '@/components/propertyaudit/AuditRecommendationWork';
import { useAuditDecisions } from '@/utils/propertyaudit/use-audit-decisions';
import { AuditDecisionRecovery, AuditDecisionHistory } from '@/components/propertyaudit/AuditDecisionHistory';
import { AuditQueryManager } from '@/components/propertyaudit/AuditQueryManager';
import { AuditRunInventory, AuditRunRequest, AuditReviewInventory, AuditServiceHistory } from '@/components/propertyaudit/AuditWorkspaceControls';
import { usePropertyContext } from '@/components/layout/PropertyContext';
import { ReliabilityPanel } from '@/components/operations/ReliabilityPanel';
import { AiOverviewCard, AlertBanner, CompetitorInsights, InsightsPanel, ModelComparisonCard, PositioningMatrix, QueryFilters, QueryTable, QueryTypeRings, ReportBuilder, RunDetails, RunStatusIndicator, ScoreRing, TrendChart, useGeoAlerts, useGeoInsights, type QueryRow } from '@/components/propertyaudit';
import { type Surface } from '@/utils/propertyaudit/types';
import { Eye, FileText, Globe, Minus, Play, Search, Sparkles, TrendingDown, TrendingUp, } from 'lucide-react';
import { useEffect, useEffectEvent, useState, useRef } from 'react';
interface GeoScoreSummary {
    propertyId: string;
    evidence?: VisibilityEvidence;
    overallScore: number;
    visibilityPct: number;
    brandedRecognitionPct: number | null;
    discoveryMentionPct: number | null;
    citationQuality: number | null;
    ownedCitationPct: number | null;
    genericCityMentionPct: number | null;
    scoreBucket: 'excellent' | 'good' | 'fair' | 'poor';
    surfaces: Partial<Record<Surface, SurfaceScore | null>>;
    surfaceSummaries: Array<{
        surface: Surface;
        label: string;
        score: number | null;
        visibilityPct: number | null;
        brandedRecognitionPct: number | null;
        discoveryMentionPct: number | null;
        citationQuality: number | null;
        ownedCitationPct: number | null;
        measured: boolean;
        basis?: MentionBases;
    }>;
    breakdown: {
        position: number;
        link: number;
        sov: number;
        accuracy: number;
    };
    lastRunAt: string | null;
    trend: {
        direction: 'up' | 'down' | 'stable';
        changePercent: number;
        metric?: 'discoveryMentionPct' | 'citationQuality';
    } | null;
}
interface SurfaceScore {
    overallScore: number;
    visibilityPct: number;
    brandedRecognitionPct?: number | null;
    discoveryMentionPct?: number | null;
    citationQuality?: number | null;
    ownedCitationPct?: number | null;
    avgLlmRank: number | null;
    avgLinkRank: number | null;
    avgSov: number | null;
    runId: string;
    runAt: string;
}
interface GeoRun {
    id: string;
    batchId: string | null;
    surface: Surface;
    status: 'queued' | 'running' | 'completed' | 'failed';
    queryCount: number;
    modelName: string;
    progressPct: number;
    currentQueryIndex: number;
    statusLabel: string;
    statusDetail: string;
    isPossiblyStalled: boolean;
    errorMessage: string | null;
    startedAt: string;
    usesWebSearch?: boolean;
    score: {
        overallScore: number;
        visibilityPct: number;
    } | null;
    diff: {
        scoreChange: number;
        direction: 'up' | 'down' | 'stable';
    } | null;
}
type TrendPoint = {
    date: string;
    score: number;
    visibility: number;
};
const TREND_WINDOW_MONTHS = 3;
function isWithinTrendWindow(startedAt: string, months = TREND_WINDOW_MONTHS) {
    const runTime = Date.parse(startedAt);
    if (Number.isNaN(runTime))
        return false;
    // Include the full calendar month at the boundary (May 1 for a 3-month
    // window when current date is in August).
    const cutoff = new Date();
    cutoff.setUTCDate(1);
    cutoff.setUTCHours(0, 0, 0, 0);
    cutoff.setUTCMonth(cutoff.getUTCMonth() - months);
    return runTime >= cutoff.getTime();
}
function average(values: number[]) {
    return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
function buildBatchTrendData(runs: GeoRun[]): TrendPoint[] {
    const batches = new Map<string, {
        startedAt: string;
        scores: number[];
        visibility: number[];
    }>();
    runs
        .filter(run => isWithinTrendWindow(run.startedAt))
        .forEach(run => {
        const batchKey = run.batchId || run.id;
        const entry = batches.get(batchKey) || {
            startedAt: run.startedAt,
            scores: [],
            visibility: [],
        };
        if (Date.parse(run.startedAt) < Date.parse(entry.startedAt)) {
            entry.startedAt = run.startedAt;
        }
        if (run.status === 'completed' && run.score) {
            entry.scores.push(run.score.overallScore);
            entry.visibility.push(run.score.visibilityPct);
        }
        batches.set(batchKey, entry);
    });
    return Array.from(batches.values())
        .filter(batch => batch.scores.length > 0)
        .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
        .map(batch => ({
        date: batch.startedAt,
        score: average(batch.scores),
        visibility: average(batch.visibility),
    }));
}
    const TrendIcon = ({ direction }: {
        direction: 'up' | 'down' | 'stable';
    }) => {
        if (direction === 'up')
            return <TrendingUp className="w-4 h-4 text-green-500"/>;
        if (direction === 'down')
            return <TrendingDown className="w-4 h-4 text-red-500"/>;
        return <Minus className="w-4 h-4 text-gray-400"/>;
    };
export default function PropertyAuditPage() {
    const { currentProperty, loading, hasLoadedProperties } = usePropertyContext();
    if (loading)
        return <p role="status" className="p-6 text-sm text-slate-500">Loading property records…</p>;
    if (!hasLoadedProperties)
        return <p role="alert" className="p-6 text-sm text-amber-700">Your property records are unavailable. Reload the page to try again.</p>;
    return <PropertyAuditWorkspace key={currentProperty.id}/>;
}
function PropertyAuditWorkspace() {
    const { currentProperty } = usePropertyContext();
    const [score, setScore] = useState<GeoScoreSummary | null>(null);
    const [queries, setQueries] = useState<QueryRow[]>([]);
    const [visibleQueries, setVisibleQueries] = useState<QueryRow[]>([]);
    const [runs, setRuns] = useState<GeoRun[]>([]);
    const [competitors, setCompetitors] = useState<Array<{
        name: string;
        domain: string;
        mentionCount: number;
        avgRank: number;
    }>>([]);
    const [aiOverviewSummary, setAiOverviewSummary] = useState<{
        totalTracked: number;
        visibleCount: number;
        visibilityPct: number;
        byType: Array<{
            type: string;
            visiblePct: number;
        }>;
    } | null>(null);
    const [loading, setLoading] = useState(true);
    const [readError, setReadError] = useState<string | null>(null);
    const [readScope, setReadScope] = useState('');
    const [coverage, setCoverage] = useState<Array<{surface:string;retainedAnswers:number;capturedExecutions:number|null}>>([]);
    const pendingRead = useRef<AbortController | null>(null);
    const [activeTab, setActiveTab] = useState<'overview' | 'queries' | 'recommendations' | 'insights' | 'history'>('overview');
    const [prepareQuestions,setPrepareQuestions] = useState(false)
    const [reportRun,setReportRun] = useState<{id:string;surface:Surface;startedAt:string;queryCount:number;modelName:string;status:string;retained:number}|null>(null)
    const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
    const [showReportBuilder, setShowReportBuilder] = useState(false);
    const [reportFormat, setReportFormat] = useState<'html' | 'queries_csv' | 'findings_csv'>('html');
    const [showRunAuditModal, setShowRunAuditModal] = useState(false);
    const [dismissedAlertIds, setDismissedAlertIds] = useState<string[]>([]);
    const isRunning = runs.some(r => ['queued','running'].includes(r.status)), runAuditError = null;
    // Generate alerts and insights
    const alerts = useGeoAlerts(score, runs, competitors);
    const visibleAlerts = alerts.filter(alert => !dismissedAlertIds.includes(alert.id));
    const insights = useGeoInsights(score, queries, runs);
    const fetchData = async () => {
        if (!currentProperty?.id)
            return;
        pendingRead.current?.abort();
        const request = new AbortController(); pendingRead.current = request;
        setLoading(true); setReadError(null);
        try {
            await Promise.all([
                fetchScore(request.signal),
                fetchQueries(request.signal).then(rows=>rows && fetchAiOverviews(request.signal,rows)),
                fetchRuns(request.signal),
                fetchCompetitors(request.signal)
            ]);
        }
        catch (error) {
            if (!request.signal.aborted) setReadError(error instanceof Error ? error.message : 'Unable to read audit results');
        }
        finally {
            if (!request.signal.aborted) setLoading(false);
        }
    };
    const fetchScore = async (signal: AbortSignal) => {
        const res = await fetch(`/api/propertyaudit/score?propertyId=${currentProperty?.id}`, {
            cache: 'no-store', signal,
            headers: {
                'Cache-Control': 'no-cache',
            }
        });
        const data = await res.json();
        if (signal.aborted) return;
        console.log('[PropertyAudit] Fetched score for property:', currentProperty?.id, data);
        if (res.ok) {
            setScore(data.score || null);
            setReadScope(data.scope || ''); setCoverage(data.coverage || []);
        }
        else {
            setScore(null);
            throw new Error('Unable to load saved audit scores');
        }
    };
    const fetchQueries = async (signal: AbortSignal) => {
        const res = await fetch(`/api/propertyaudit/queries?propertyId=${currentProperty?.id}`, {
            cache: 'no-store', signal
        });
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) throw new Error('Unable to load audit questions');
        if (res.ok) {
            setQueries(data.queries || []);
            return (data.queries || []) as QueryRow[];
        }
    };
    const fetchRuns = async (signal: AbortSignal) => {
        const through = new Date();
        const since = new Date(Date.UTC(through.getUTCFullYear(), through.getUTCMonth() - 3, 1));
        const loaded: GeoRun[] = [];
        let offset: number | null = 0;
        while (offset !== null) {
            const params = new URLSearchParams({propertyId:currentProperty!.id, limit:'200', offset:String(offset), since:since.toISOString(), through:through.toISOString()});
            const res = await fetch(`/api/propertyaudit/runs?${params}`, {cache:'no-store', signal});
            if (!res.ok) throw new Error('Unable to load the complete run window');
            const data: {runs:GeoRun[];nextOffset:number | null} = await res.json();
            loaded.push(...data.runs);
            if (data.nextOffset !== null && data.nextOffset <= offset) throw new Error('Invalid run history page');
            offset = data.nextOffset;
        }
        if (!signal.aborted) setRuns(loaded);
    };
    const fetchCompetitors = async (signal: AbortSignal) => {
        const res = await fetch(`/api/propertyaudit/insights?propertyId=${currentProperty?.id}&surface=both`, {cache:'no-store', signal});
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) throw new Error('Unable to load audit insights');
        if (res.ok) {
            setCompetitors(data.competitors || []);
        }
    };
    const fetchAiOverviews = async (signal: AbortSignal, rows:QueryRow[]) => {
        const res = await fetch(`/api/propertyaudit/ai-overviews?propertyId=${currentProperty?.id}`, {cache:'no-store', signal});
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) throw new Error('Unable to load search overview results');
        if (res.ok && data.data) {
            // Build summary from raw data
            const overviews = data.data as Array<{
                query_id: string;
                visible: boolean;
                source_url?: string;
            }>;
            const total = overviews.length;
            const visible = overviews.filter(o => o.visible).length;
            // Group by query type (we'll need to match with queries)
            const typeVisibility = new Map<string, {
                total: number;
                visible: number;
            }>();
            overviews.forEach(overview => {
                const query = rows.find(q => q.id === overview.query_id);
                if (query) {
                    const type = query.type;
                    const entry = typeVisibility.get(type) || { total: 0, visible: 0 };
                    entry.total += 1;
                    if (overview.visible)
                        entry.visible += 1;
                    typeVisibility.set(type, entry);
                }
            });
            setAiOverviewSummary({
                totalTracked: total,
                visibleCount: visible,
                visibilityPct: total > 0 ? Math.round((visible / total) * 100) : 0,
                byType: Array.from(typeVisibility.entries()).map(([type, entry]) => ({
                    type,
                    visiblePct: entry.total > 0 ? Math.round((entry.visible / entry.total) * 100) : 0
                }))
            });
        }
    };
    const audit = useAuditDecisions(currentProperty?.id || '', () => { void fetchData(); });
    const initialRead=useEffectEvent(()=>{void fetchData()})
    useEffect(()=>{
        let disposed=false
        queueMicrotask(()=>{if(!disposed)initialRead()})
        return ()=>{disposed=true;pendingRead.current?.abort()}
    },[currentProperty?.id])
    const generateQueryPanel = () => {setPrepareQuestions(true);setActiveTab('queries')};
    const getScoreColor = (bucket: string) => {
        switch (bucket) {
            case 'excellent': return 'text-green-600';
            case 'good': return 'text-blue-600';
            case 'fair': return 'text-yellow-600';
            case 'poor': return 'text-red-600';
            default: return 'text-gray-600';
        }
    };
    // Build trend data by audit batch so same-day surfaces do not render as history.
    const trendData = buildBatchTrendData(runs);
    const latestCompletedRun = runs.find(r => r.status === 'completed') || null;
    const latestCompletedBatchId = latestCompletedRun?.batchId || null;
    const empty = !loading && !readError && !queries.length && !audit.context?.queryCount && !score
    const previous = score?.evidence?.previous
    const brandDelta = previous && previous.brand!=null && score?.brandedRecognitionPct!=null ? Number((score.brandedRecognitionPct - previous.brand).toFixed(1)) : null
    const reportRuns = reportRun?[reportRun]:runs.filter(run=>latestCompletedBatchId?run.batchId===latestCompletedBatchId:run.id===latestCompletedRun?.id)

    if (!currentProperty?.id) {
        return (<div className="flex items-center justify-center h-96">
        <div className="text-center">
          <Search className="w-12 h-12 text-gray-300 mx-auto mb-4"/>
          <p className="text-gray-500">Select a property to view GEO insights</p>
        </div>
      </div>);
    }
    return (<div className="space-y-6">
      {readError && <div role="alert" className="rounded-lg border border-amber-400 p-3 text-sm">{readError}. Previously loaded sections may be out of date. <button onClick={() => void fetchData()} className="underline" aria-label="Reload audit results">Refresh</button></div>}
      {readScope && <details className="text-xs text-gray-500"><summary>Measurement coverage</summary><p className="mt-2">{readScope}</p><p>Comparisons are withheld when captured questions, models or property context differ.</p>{coverage.map((item,index) => <p key={index}>{item.surface}: {item.retainedAnswers} retained answers / {item.capturedExecutions ?? 'unknown'} captured executions</p>)}</details>}
      {/* Header */}
      <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Search className="w-7 h-7 text-indigo-500"/>
            <span>Search and AI visibility</span>
          </h1>
          <p className="text-gray-600 mt-1">
            PropertyAudit · Track how search and AI assistants describe this community
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => { setReportFormat('html'); setShowReportBuilder(true); }} className="flex items-center gap-2 px-4 py-2 border bg-white text-foreground rounded-lg hover:bg-accent disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            <FileText className="w-4 h-4"/>
            Reports & exports
          </button>
          {!empty && <button onClick={() => setShowRunAuditModal(true)} disabled={isRunning || audit.busy || !!audit.pending || !audit.canManage || !audit.context?.queryCount} className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
            <Play className={`w-4 h-4 ${isRunning ? 'animate-pulse' : ''}`}/>
            {isRunning ? 'Audit in progress' : 'Run Audit'}
          </button>}
        </div>
      </div>

      {activeTab==='overview' && <AuditMethod/>}
      {audit.context && auditNameIssue(audit.context.property.name) && <p role="alert" className="rounded-lg border border-amber-300 p-3 text-sm">{auditNameIssue(audit.context.property.name)} <a href={'/dashboard/community?section=facts&propertyId='+currentProperty.id} className="underline">Review community facts</a></p>}
      {empty && activeTab==='overview' && <section className="rounded-xl border bg-white p-5">
        <h2 className="text-lg font-semibold">What would a customer ask?</h2>
        <p className="my-3 text-sm">Start from the community, brand and competitor facts. Review the suggested questions, then choose which models to measure. Preparing questions does not run an audit.</p>
        {audit.canManage?<button className="rounded-lg bg-primary px-4 py-2 text-primary-foreground" disabled={!audit.context||!!auditNameIssue(audit.context.property.name)||audit.busy||!!audit.pending} onClick={generateQueryPanel}>Prepare questions for review</button>:<p>A manager can prepare the first audit.</p>}
      </section>}
      <AuditDecisionRecovery controller={audit}/>
      <ReliabilityPanel key={currentProperty.id} propertyId={currentProperty.id} area="geo"/>

      {/* Run Status Indicator */}
      {currentProperty?.id && (<RunStatusIndicator propertyId={currentProperty.id} onRunCompleted={fetchData}/>)}

      {runAuditError && (<div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {runAuditError}
        </div>)}

      {/* Alert Banners */}
      {visibleAlerts.length > 0 && (<AlertBanner alerts={visibleAlerts} onDismiss={(id) => setDismissedAlertIds(prev => [...prev, id])}/>)}

      {/* Score Overview Cards */}
      {score && activeTab==='overview' && <>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>Repeated answers are averaged per question and model.</span>
        {previous ? <>Matched against {previous.runs.map(run=><button key={run.id} onClick={()=>setSelectedRunId(run.id)} className="underline">{getSurfaceLabel(run.surface||'Model')} · {run.date?new Date(run.date).toLocaleString():'Previous run'}</button>)}</>:<span>No comparable previous run.</span>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-500">Branded recognition</span>
            {brandDelta!==null && <TrendIcon direction={brandDelta>0?'up':brandDelta<0?'down':'stable'}/>}
          </div>
          <p className="mb-2 text-sm">{describeBasis(score.evidence?.basis.brand)}</p>
          {loading ? (<div className="h-12 bg-gray-200 rounded animate-pulse"/>) : score?.brandedRecognitionPct != null ? (<div className="flex items-baseline gap-2">
              <span className="text-3xl font-bold text-gray-900">
                {Math.round(score.brandedRecognitionPct)}%
              </span>
            </div>) : (<p className="text-gray-400 text-sm">No data yet</p>)}
          {brandDelta!==null && <p className="mt-1 text-sm">{brandDelta>0?'+':''}{brandDelta} pts · previously {previous?.brand}%</p>}
          <p className="mt-2 text-xs text-gray-600">Questions that name this community</p>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-500">Discovery mention</span>
            {score?.trend?.metric === 'discoveryMentionPct' && <TrendIcon direction={score.trend.direction}/>}
          </div>
          <p className="mb-2 text-sm">{describeBasis(score.evidence?.basis.discovery)}</p>
          {loading ? (<div className="h-12 bg-gray-200 rounded animate-pulse"/>) : score?.discoveryMentionPct != null ? (<div>
              <div className="flex items-baseline gap-2">
                <span className="text-3xl font-bold text-gray-900">
                  {Math.round(score.discoveryMentionPct)}%
                </span>
                {score.trend && score.trend.metric === 'discoveryMentionPct' && score.trend.changePercent !== 0 && (<span className={`text-xs ${score.trend.changePercent > 0 ? 'text-green-600' : 'text-red-600'}`}>
                    {score.trend.changePercent > 0 ? '+' : ''}{score.trend.changePercent.toFixed(1)} pts
                  </span>)}
              </div>
            </div>) : (<p className="text-gray-400 text-sm">No data yet</p>)}
          {previous?.discovery!=null && <p className="mt-1 text-sm">Previously {previous.discovery}%</p>}
          <p className="mt-2 text-xs text-gray-500">Category and local prompts, excluding generic city-wide queries</p>
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-500">Citation quality</span>
            <Eye className="w-4 h-4 text-gray-400"/>
          </div>
          {loading ? (<div className="h-12 bg-gray-200 rounded animate-pulse"/>) : score ? (<div className="flex items-center gap-3">
              <ScoreRing score={score.citationQuality ?? score.overallScore} size={60}/>
              <div>
                <div className={`text-3xl font-bold ${getScoreColor(score.scoreBucket)}`}>
                  {Math.round(score.citationQuality ?? score.overallScore)}
                </div>
                <p className="text-xs text-gray-500">Not a visibility score</p>
              </div>
            </div>) : (<p className="text-gray-400 text-sm">No data yet</p>)}
        </div>

        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <div className="flex items-center justify-between mb-2">
            <span className="text-sm font-medium text-gray-500">Owned citations</span>
          </div>
          {loading ? (<div className="h-12 bg-gray-200 rounded animate-pulse"/>) : score?.ownedCitationPct != null ? (<span className="text-3xl font-bold text-gray-900">
              {Math.round(score.ownedCitationPct)}%
            </span>) : (<p className="text-gray-400 text-sm">No data yet</p>)}
          <p className="mt-2 text-xs text-gray-500">Queries with a brand-domain citation</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        {(score?.surfaceSummaries || []).map((surface) => (<div key={surface.surface} className="bg-white rounded-xl border border-gray-200 p-6">
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm font-medium text-gray-500">{surface.label}</span>
              {surface.surface === 'chatgpt' || surface.surface === 'perplexity' ? (<Sparkles className="w-4 h-4 text-green-500"/>) : (<Globe className="w-4 h-4 text-purple-500"/>)}
            </div>
            {loading ? (<div className="h-12 bg-gray-200 rounded animate-pulse"/>) : surface.measured ? (<div>
                <p className="text-xs">{describeBasis(surface.basis?.discovery)}</p>
                <p className="font-medium">Discovery {surface.discoveryMentionPct!=null?Math.round(surface.discoveryMentionPct)+'%':'—'}</p>
                <p className="mt-3 text-xs">{describeBasis(surface.basis?.brand)}</p>
                <p className="font-medium">Branded recognition {surface.brandedRecognitionPct!=null?Math.round(surface.brandedRecognitionPct)+'%':'—'}</p>
                <p className="mt-3 text-sm">Citation quality {surface.citationQuality!=null?Math.round(surface.citationQuality)+'/100':'—'}</p>
                {score.surfaces[surface.surface]?.runId&&<button className="mt-2 text-xs underline" onClick={()=>setSelectedRunId(score.surfaces[surface.surface]!.runId)}>View {surface.basis?.total} answers · {new Date(score.surfaces[surface.surface]!.runAt).toLocaleDateString()}</button>}
              </div>) : (<p className="text-gray-400 text-sm">Not measured</p>)}
          </div>))}
      </div>

      </>}
      {/* Tabs */}
      <div>
        <nav aria-label="Sections" className="workspace-tabs">
          {(['overview', 'queries', 'recommendations', 'insights', 'history'] as const).map((tab) => (<button key={tab} onClick={() => setActiveTab(tab)} className="capitalize" aria-current={activeTab === tab ? 'page' : undefined}>
              {tab === 'queries' ? `Queries (${queries.length})` : tab}
            </button>))}
        </nav>
      </div>

      {/* Tab Content */}
      <div>
        {/* Overview Tab */}
        {activeTab === 'overview' && (<div className="space-y-6">
            {empty ? null : !score ? <p role="status" className="rounded-xl border p-4">{loading?'Loading measurements…':readError?'Saved measurements are unavailable.':isRunning?'Audit in progress. Results appear here after completion.':audit.context?.queryCount?'Questions are ready. Select Run Audit to review models and coverage.':'Open Queries to activate your questions.'}</p> : (<>
                {/* Insights Panel */}
                {insights.length > 0 && (<InsightsPanel insights={insights} onViewFullAnalysis={() => setActiveTab('recommendations')}/>)}

                {/* Model Comparison + Query Type Rings + AI Overview */}
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                  {/* Model Comparison */}
                  {(() => {
                    const measured = (score?.surfaceSummaries || []).filter(surface => surface.measured);
                    const primarySurface = measured[0];
                    const secondarySurface = measured[1];
                    return (<ModelComparisonCard primary={primarySurface ? score?.surfaces[primarySurface.surface] || null : null} primaryLabel={primarySurface?.label || 'Primary Surface'} secondary={secondarySurface ? score?.surfaces[secondarySurface.surface] || null : null} secondaryLabel={secondarySurface?.label || 'Secondary Surface'} onViewDetails={() => setActiveTab('insights')}/>);
                })()}

                  {/* Query Type Performance */}
                  <div className="bg-white rounded-xl border border-gray-200 p-6">
                    <h3 className="text-sm font-semibold text-gray-900 mb-4">
                      Performance by query type
                    </h3>
                    <QueryTypeRings queries={queries}/>
                  </div>

                  {/* AI Overview Visibility */}
                  <AiOverviewCard summary={aiOverviewSummary} isLoading={loading}/>
                </div>

                {/* Trend Chart */}
                {trendData.length > 1 && (<div className="bg-white rounded-xl border border-gray-200 p-6">
                    <h3 className="text-sm font-semibold text-gray-900 mb-4">
                      Score trend
                    </h3>
                    <p className="mb-3 text-xs text-gray-500">Completed, unarchived, non-synthetic runs since the start of the UTC month three months ago. Questions and models may differ; this chart alone does not establish improvement.</p><TrendChart points={trendData} height={200}/>
                  </div>)}

                {/* Score Breakdown */}
                {score?.breakdown && (<div className="bg-white rounded-xl border border-gray-200 p-6">
                    <h3 className="text-sm font-semibold text-gray-900 mb-4">
                      Score breakdown
                    </h3>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs text-gray-500">
                            Position
                            <span className="text-gray-400 ml-1">(45% weight)</span>
                          </span>
                          <span className="text-sm font-medium">{Math.round(score.breakdown.position)}/100</span>
                        </div>
                        <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                          <div className="h-full bg-indigo-500 rounded-full" style={{ width: `${score.breakdown.position}%` }}/>
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs text-gray-500">
                            Link rank
                            <span className="text-gray-400 ml-1">(25% weight)</span>
                          </span>
                          <span className="text-sm font-medium">{Math.round(score.breakdown.link)}/100</span>
                        </div>
                        <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                          <div className="h-full bg-blue-500 rounded-full" style={{ width: `${score.breakdown.link}%` }}/>
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs text-gray-500">
                            Share of voice
                            <span className="text-gray-400 ml-1">(20% weight)</span>
                          </span>
                          <span className="text-sm font-medium">{Math.round(score.breakdown.sov)}/100</span>
                        </div>
                        <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                          <div className="h-full bg-green-500 rounded-full" style={{ width: `${score.breakdown.sov}%` }}/>
                        </div>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-xs text-gray-500">
                            Accuracy
                            <span className="text-gray-400 ml-1">(10% weight)</span>
                          </span>
                          <span className="text-sm font-medium">{Math.round(score.breakdown.accuracy)}/100</span>
                        </div>
                        <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
                          <div className="h-full bg-yellow-500 rounded-full" style={{ width: `${score.breakdown.accuracy}%` }}/>
                        </div>
                      </div>
                    </div>
                  </div>)}
              </>)}
          </div>)}

        {/* Queries and measured performance */}
        {activeTab === 'queries' && <div className="space-y-6"><AuditQueryManager controller={audit} prepare={prepareQuestions} onPrepared={()=>setPrepareQuestions(false)} onRun={()=>setShowRunAuditModal(true)}/><section className="space-y-3"><h3 className="font-semibold">Recent performance for unchanged active questions</h3><p className="text-sm text-gray-500">Results from the two most recent completed checks. Earlier question wording is saved with each check.</p><QueryFilters queries={queries} onFilteredChange={setVisibleQueries}/><QueryTable key={currentProperty?.id} queries={visibleQueries} onExport={() => { setReportFormat('queries_csv'); setShowReportBuilder(true); }}/></section></div>}
        {activeTab === 'recommendations' && <div className="space-y-6"><AuditRecommendationWork key={currentProperty.id+audit.actor} controller={audit}/><button className="rounded border px-3 py-2 text-sm" onClick={() => { setReportFormat('findings_csv'); setShowReportBuilder(true); }}>Export findings CSV</button><AuditReviewInventory controller={audit} kind="findings"/><AuditReviewInventory controller={audit} kind="recommendations"/></div>}

        {/* Insights Tab */}
        {activeTab === 'insights' && currentProperty?.id && (<div className="space-y-6">
            <PositioningMatrix queries={queries} competitors={competitors}/>
            <CompetitorInsights propertyId={currentProperty.id}/>
          </div>)}

        {activeTab === 'history' && <div className="space-y-6"><AuditRunInventory controller={audit} onOpenRun={setSelectedRunId}/><AuditDecisionHistory controller={audit}/><AuditServiceHistory controller={audit}/></div>}
      </div>

      {/* Modals/Drawers */}
      <RunDetails onReport={run=>{setReportRun(run);setSelectedRunId(null);setReportFormat('html');setShowReportBuilder(true)}} key={selectedRunId} controller={audit} onOpenRun={setSelectedRunId} runId={selectedRunId} isOpen={selectedRunId !== null} onClose={() => setSelectedRunId(null)}/>

      <ReportBuilder initialFormat={reportFormat} isOpen={showReportBuilder} onClose={()=>{setShowReportBuilder(false);setReportRun(null)}} propertyId={currentProperty.id} propertyName={audit.context?.property.name || 'Community'}
       runId={reportRun?.id || latestCompletedRun?.id || null} batchId={reportRun ? null : latestCompletedBatchId}
       runs={reportRuns} onSource={id=>{setShowReportBuilder(false);setReportRun(null);setSelectedRunId(id)}}/>

      {showRunAuditModal && <AuditRunRequest controller={audit} onClose={() => setShowRunAuditModal(false)}/>}
    </div>);
}
