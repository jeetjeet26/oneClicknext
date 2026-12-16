'use client';
import { MarketingDataReview } from '@/components/charts/MarketingDataReview';
import { SavedBiReports } from '@/components/charts/SavedBiReports';
import { type BiReport, type BiCampaign, trendForCampaign } from '@/utils/analytics/report-data';
import { CampaignMetricGrid } from './CampaignMetricGrid';
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import Link from 'next/link';
import { usePropertyContext } from '@/components/layout/PropertyContext';
import { DateRangePicker, NaturalLanguageQuery, CampaignTable, CampaignDetailDrawer, ScheduleReportModal, GoalTracker, AnomalyAlert, CSVUploadModal, type DateRange } from '@/components/charts';
import { RefreshCw, AlertCircle, ArrowLeftRight, CalendarClock, ChevronDown, ChevronUp, Table, Upload, Download, } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Ga4Traffic } from './Ga4Traffic';
import { CampaignImportNotice } from './CampaignImportNotice';
import type { CampaignImportStatus } from '@/utils/analytics/campaign-imports';
import { ReportCoverage } from './ReportCoverage';
import { completedPeriod, connectionsHref, isoDay, readReportScope, reportHref, type ReportScope } from '@/utils/analytics/reporting-period';

import { displayAccountId } from '@/utils/analytics/import-status';
import { selectedSegment } from '@/utils/analytics/report-segment';
import { getMarketingChannelLabel } from '@/utils/analytics/channel-identity';
type AnalyticsData = BiReport & {
    sourceHash: string;
    actorId: string;
    importStatus?: CampaignImportStatus;
};
type Campaign = BiCampaign;
function PropertyBI({ scope }: { scope: ReportScope }) {
    const { currentProperty } = usePropertyContext();
    const query = useSearchParams();
    const { channel, account, compare: compareEnabled, start, end } = scope;
    const dateRange = useMemo<DateRange>(() => ({ start, end, label: 'Custom dates' }), [start, end]);
    const targetCampaign = query?.get('propertyId') === currentProperty.id ? query.get('campaignId') : null;
    const imports = connectionsHref(scope);
    function changeFilters(patch: Partial<ReportScope>) {
        const url = reportHref('campaigns', { ...scope, ...patch });
        if (url !== window.location.pathname + window.location.search && Object.entries(patch).some(([key, value]) => scope[key as keyof ReportScope] !== value)) {
            setData(null);
            setSelectedCampaign(null);
            setLoading(true);
        }
        window.history.replaceState(null, '', url);
    }
    const [data, setData] = useState<AnalyticsData | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [trafficRefresh, setTrafficRefresh] = useState(0);
    const [showCampaigns, setShowCampaigns] = useState(true);
    const [picked, setSelectedCampaign] = useState<Campaign | null>(null);
    const selectedCampaign = picked ?? (targetCampaign && channel !== 'all' && account !== 'all'
        ? data?.campaigns.find(c => c.campaign_id === targetCampaign && c.channel === channel && (c.source_account_id ?? '') === account) ?? null : null);
    const [showScheduleModal, setShowScheduleModal] = useState(false);
    const [showUploadModal, setShowUploadModal] = useState(false);
    const [accounts, setAccounts] = useState<Array<{
        channel: string;
        account: string | null;
    }>>([]);
    const request = useRef<AbortController | null>(null), sequence = useRef(0);
    const campaignsData = data ? { campaigns: data.campaigns, channels: data.channels.map(c => c.channel), totals: { campaigns: data.campaigns.length } } : null;
    const campaignsLoading = loading;
    const selectedTrends = useMemo(() => data && selectedCampaign ? trendForCampaign(data.source, selectedCampaign.campaign_key) : undefined, [data, selectedCampaign]);
    // MCP Import state
    const [showImportMenu, setShowImportMenu] = useState(false);
    const fetchData = useCallback(async () => {
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        const current = ++sequence.current;
        setData(null);
        setSelectedCampaign(null);
        setLoading(true);
        setError(null);
        if (channel === 'ga4') {
            // Website sessions never use the paid campaign model.
            setLoading(false);
            return;
        }
        const params = new URLSearchParams({ propertyId: currentProperty.id, startDate: dateRange.start, endDate: dateRange.end, compare: String(compareEnabled) });
        if (channel !== 'all')
            params.set('channel', channel);
        if (account !== 'all')
            params.set('account', account);
        try {
            const response = await fetch('/api/analytics/reports?' + params, { signal: controller.signal }), result = await response.json();
            if (!response.ok)
                throw new Error(result.error || 'Report data could not be loaded.');
            if (result.propertyId !== currentProperty.id)
                throw new Error('The report does not match this property.');
            if (controller.signal.aborted || current !== sequence.current)
                return;
            setData(result);
            setAccounts(previous => [...new Map([...previous, ...result.coverage.sources].map((x: {
                    channel: string;
                    account: string | null;
                }) => [JSON.stringify([x.channel, x.account]), { channel: x.channel, account: x.account }])).values()]);
        }
        catch (e) {
            if (!controller.signal.aborted && current === sequence.current)
                setError(e instanceof Error ? e.message : 'Report data could not be loaded.');
        }
        finally {
            if (!controller.signal.aborted && current === sequence.current)
                setLoading(false);
        }
    }, [currentProperty.id, dateRange, compareEnabled, channel, account]);
    useEffect(() => { let disposed = false; queueMicrotask(() => { if (!disposed) void fetchData(); }); return () => { disposed = true; request.current?.abort(); }; }, [fetchData]);
    // Close import menu when clicking outside
    useEffect(() => {
        const handleClickOutside = () => setShowImportMenu(false);
        if (showImportMenu) {
            document.addEventListener('click', handleClickOutside);
            return () => document.removeEventListener('click', handleClickOutside);
        }
    }, [showImportMenu]);
    const comparablePeriods = !!data?.coverage.comparable;
    const live = end === isoDay(new Date());
    const available = account !== 'all' && !accounts.some(a => a.channel === channel && (a.account ?? '') === account)
        ? [...accounts, { channel, account: account || null }] : accounts;
    const hasData = data && (data.timeSeries.length > 0 || data.channels.length > 0);
    return (<div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <button onClick={() => { changeFilters({ compare: !compareEnabled }); }} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-colors ${compareEnabled
            ? 'bg-indigo-50 border-indigo-200 text-indigo-700'
            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'}`} aria-pressed={compareEnabled} title={compareEnabled ? 'Disable period comparison' : 'Enable period comparison'}>
            <ArrowLeftRight size={16}/>
            <span>Compare</span>
          </button>
          <DateRangePicker value={dateRange} onChange={range => { changeFilters({ start: range.start, end: range.end }); }}/>
          {channel !== 'ga4' && currentProperty && <MarketingDataReview key={currentProperty.id} propertyId={currentProperty.id} startDate={dateRange.start} endDate={dateRange.end}/>}

          
          {/* Import Dropdown */}
          <div className="relative">
            <button onClick={(e) => {
            e.stopPropagation();
            setShowImportMenu(!showImportMenu);
        }} className="flex items-center gap-2 px-3 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors text-sm font-medium">
              <Download size={16}/> <span >Import data</span>
              <ChevronDown size={14}/>
            </button>
            
            {showImportMenu && (<div className="absolute left-0 mt-2 w-56 sm:left-auto sm:right-0 sm:w-64 bg-white rounded-lg shadow-lg border border-slate-200 py-1 z-50" onClick={(e) => e.stopPropagation()}>
                <Link href={imports} className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors text-left">
                  <div className="p-1.5 bg-emerald-100 rounded">
                    <Download size={14} className="text-emerald-600"/>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-slate-900">Import connected accounts</p>
                    <p className="text-xs text-slate-500">Choose accounts and review saved progress</p>
                  </div>
                </Link>
                {channel !== 'ga4' && <button onClick={() => {
                setShowImportMenu(false);
                setShowUploadModal(true);
            }} className="w-full flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 transition-colors text-left">
                  <div className="p-1.5 bg-blue-100 rounded">
                    <Upload size={14} className="text-blue-600"/>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-slate-900">Upload CSV</p>
                    <p className="text-xs text-slate-500">Manual file upload</p>
                  </div>
                </button>}
              </div>)}
          </div>
          
          {channel !== 'ga4' && <button onClick={() => setShowScheduleModal(true)} className="flex items-center gap-2 px-3 py-2 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors text-sm font-medium text-slate-700" title="Schedule automated email report">
            <CalendarClock size={16}/>
            <span >Schedule ad accounts</span>
          </button>}
          <button onClick={() => { setTrafficRefresh(value => value + 1); void fetchData(); }} disabled={loading} className="p-2 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors disabled:opacity-50" title="Refresh data">
            <RefreshCw size={18} className={`text-slate-600 ${loading ? 'animate-spin' : ''}`}/>
          </button>
        </div>
      </div>
      

      <div className="flex flex-wrap gap-3" aria-label="Report filters">
        <label>Channel<select aria-label="Report channel" value={channel} onChange={e => { changeFilters({ channel: e.target.value, account: 'all' }); }} className="mt-1 block w-full max-w-full rounded-lg border bg-background p-2"><option value="all">All channels</option>{[...new Set(['google_ads', 'meta_ads', 'ga4', 'tiktok_ads', 'linkedin_ads', 'bing_ads', ...available.map(a => a.channel), ...(channel === 'all' ? [] : [channel])])].map(c => <option key={c} value={c}>{getMarketingChannelLabel(c)}</option>)}</select></label>
        <label className="min-w-0">Account<select aria-label="Report account" value={account === 'all' ? 'all' : JSON.stringify([channel, account === '' ? null : account])} onChange={e => {
            if (e.target.value === 'all')
                changeFilters({ account: 'all' });
            else {
                const [c, a] = JSON.parse(e.target.value);
                changeFilters({ channel: c, account: a ?? '' });
            }
        }} className="mt-1 block w-full max-w-full rounded-lg border bg-background p-2"><option value="all">All accounts</option>{available.filter(a => channel === 'all' || a.channel === channel).map(a => <option key={JSON.stringify([a.channel, a.account])} value={JSON.stringify([a.channel, a.account])}>{getMarketingChannelLabel(a.channel)} · {a.account ? displayAccountId(a.channel, a.account) : 'Unattributed historical account'}</option>)}</select></label>
      </div>


      <p className="text-sm font-medium">
        {currentProperty.name} · {start} to {end}{channel !== 'ga4' && ' UTC'}{live ? ' · Live, today is incomplete' : ''}
        {compareEnabled && data?.comparison?.previousPeriod && <> · Prior {data.comparison.previousPeriod.start} to {data.comparison.previousPeriod.end}</>}
      </p>
      {(channel === 'all' || channel === 'ga4') && <Ga4Traffic key={trafficRefresh} scope={scope} />}
      {channel !== 'ga4' && <>
      <Link className="inline-block text-sm underline" href={`/dashboard/portfolio?${new URLSearchParams({
        propertyId:currentProperty.id,start,end,source:'campaigns',...selectedSegment(scope)
      })}`}>Ask the portfolio assistant about these campaigns</Link>
      {hasData && <CampaignImportNotice status={data.importStatus} hasData />}
      {data && (hasData || data.coverage.accounts.length > 0) && <ReportCoverage coverage={data.coverage} scope={scope} previous={compareEnabled} />}
      {data && targetCampaign && !selectedCampaign && <p role="status">This campaign has no matching record in the selected account and period. Check the saved evidence and filters.</p>}

      {/* Error State */}
      {error && (<div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-4 flex items-start gap-3">
          <AlertCircle className="text-red-500 flex-shrink-0 mt-0.5" size={20}/>
          <div>
            <p className="text-red-800 font-medium">Campaign performance unavailable</p>
            <p className="text-red-600 text-sm mt-1">{error}</p>
            <button type="button" className="mt-2 text-sm underline" onClick={fetchData} disabled={loading}>Retry report</button>
          </div>
        </div>)}

      {loading && <p role="status" className="rounded-xl border border-border p-5 text-sm text-muted-foreground">Loading campaign metrics…</p>}
      {hasData && <CampaignMetricGrid report={data} showPrevious={channel !== 'all' && comparablePeriods} showChange={comparablePeriods}/>}

      {/* Campaign Drill-Down Section */}
      {hasData && (<div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <button type="button" aria-expanded={showCampaigns} onClick={() => setShowCampaigns(!showCampaigns)} className="w-full px-6 py-4 flex items-center justify-between hover:bg-slate-50 transition-colors">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-indigo-100 rounded-lg">
                <Table size={20} className="text-indigo-600"/>
              </div>
              <div className="text-left">
                <h3 className="text-lg font-semibold text-slate-900">Campaign breakdown</h3>
                <p className="text-sm text-slate-500">
                  {campaignsData?.totals.campaigns ?? '—'} campaigns
                </p>
              </div>
            </div>
            {showCampaigns ? (<ChevronUp size={20} className="text-slate-400"/>) : (<ChevronDown size={20} className="text-slate-400"/>)}
          </button>
          
          {showCampaigns && (<div className="border-t border-slate-200">
              <CampaignTable campaigns={campaignsData?.campaigns ?? []} channels={campaignsData?.channels ?? []} loading={campaignsLoading} onSelectCampaign={(campaign) => setSelectedCampaign(data?.campaigns.find(c => c.campaign_key === campaign.campaign_key) ?? null)}/>
            </div>)}
        </div>)}

      {/* Campaign Detail Drawer */}
      {selectedCampaign && currentProperty && (<CampaignDetailDrawer campaign={selectedCampaign} propertyId={currentProperty.id} startDate={dateRange.start} endDate={dateRange.end} storedTrends={selectedTrends} onClose={() => { setSelectedCampaign(null); if (targetCampaign) changeFilters({}); }}/>)}

      {hasData && <details className="text-sm"><summary className="cursor-pointer">How to read these figures</summary>
        <p className="mt-2 text-muted-foreground">Platforms assign conversions separately. They may overlap and can include fractions. Click-through rate is clicks divided by impressions. Cost per click and cost per reported conversion use total spend. A zero denominator leaves a rate undefined. Change in click-through rate uses percentage points. Account dates follow each provider’s calendar.</p>
      </details>}

      {!loading && !error && !hasData && (
        <section className="console-panel space-y-3 p-5">
          <CampaignImportNotice status={data?.importStatus} hasData={false} />
          <div className="flex flex-wrap gap-3">
            <button type="button" className="console-action" onClick={() => {
              const range = completedPeriod()
              changeFilters({ start: range.start, end: range.end, channel: 'all', account: 'all' })
            }}>Reset dates and filters</button>
            <Link href={imports} className="console-action-primary">Check accounts and imports</Link>
            <button type="button" className="text-sm underline" onClick={() => setShowUploadModal(true)}>Upload a CSV instead</button>
          </div>
        </section>
      )}

      {/* Retained marketing change review */}
      <AnomalyAlert key={`alerts:${currentProperty.id}`} propertyId={currentProperty.id} report={data}/>

      {/* Goal Tracking */}
      {currentProperty?.id && (<GoalTracker key={`goals:${currentProperty.id}`} propertyId={currentProperty.id} reportRange={data?.dateRange} coverageComplete={!!data?.coverage.complete} filtered={channel !== 'all' || account !== 'all'} currentMetrics={{
                spend: data?.totals.spend,
                impressions: data?.totals.impressions,
                clicks: data?.totals.clicks,
                conversions: data?.totals.conversions,
                ctr: data?.totals.ctr,
                cpa: data?.totals.cpa,
            }}/>)}

      <SavedBiReports propertyId={currentProperty.id} report={data}/>

      {/* Natural Language Query */}
      <div className="mt-6">
        <NaturalLanguageQuery key={currentProperty.id} propertyId={currentProperty.id} report={data}/>
      </div>

      </>}
      {/* Schedule Report Modal */}
      <ScheduleReportModal isOpen={showScheduleModal} onClose={() => setShowScheduleModal(false)} propertyId={currentProperty?.id} propertyName={currentProperty?.name}/>

      {/* CSV Upload Modal */}
      {currentProperty?.id && (<CSVUploadModal isOpen={showUploadModal} onClose={() => setShowUploadModal(false)} propertyId={currentProperty.id} propertyName={currentProperty.name} onSuccess={() => {
                // Refresh data after successful import
                fetchData();
            }}/>)}
    </div>);
}
export function PropertyPerformance({scope}: { scope?: ReportScope }) {
    const { currentProperty, loading, hasLoadedProperties } = usePropertyContext();
    if (loading)
        return <p role="status">Loading property…</p>;
    if (!hasLoadedProperties)
        return <p role="alert">Your property records are unavailable. Reload the page to try again.</p>;
    return <PropertyBI key={currentProperty.id} scope={scope ?? readReportScope(new URLSearchParams(), currentProperty.id)}/>;
}
