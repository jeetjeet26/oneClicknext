import { addDays, eachDayOfInterval, format, parseISO } from 'date-fns';
import { campaignIdentity, formatConversions } from './marketing-fact';
import { normalizeMarketingChannelId, getMarketingChannelLabel, reportingAccountId } from './channel-identity';
import type { BiFilters } from './report-contracts';
import { DAY_MS } from './reporting-period';
import type { ExportData } from '@/utils/export';
export type BiFact = {
    id: string;
    date: string;
    channel_id: string | null;
    source_account_id: string | null;
    currency_code: string | null;
    campaign_id: string;
    campaign_name: string | null;
    impressions: number;
    clicks: number;
    spend: number;
    conversions: number;
};
export type BiSource = {
    version: 'bi-v1';
    propertyId: string;
    propertyName: string;
    filters: BiFilters;
    currentRows: BiFact[];
    previousRows: BiFact[];
    previousPeriod: {
        start: string;
        end: string;
    } | null;
};
export type BiTotals = {
    impressions: number;
    clicks: number;
    spend: number | null;
    conversions: number;
    ctr: number | null;
    cpc: number | null;
    cpa: number | null;
};
export function metricCurrency(value: number | null) { return value === null ? 'Not available' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value); }
export function metricPercent(value: number | null) { return value === null ? 'Not available' : value.toFixed(2) + '%'; }
function measured(v: unknown, integer = false) { if (v === null || v === undefined || v === '' || typeof v !== 'number' && typeof v !== 'string')
    throw new Error('Stored marketing values need review before this report can be used.'); const n = Number(v); if (!Number.isFinite(n) || n < 0 || n >= Number.MAX_SAFE_INTEGER || integer && !Number.isSafeInteger(n))
    throw new Error('Stored marketing values exceed report limits or need review.'); return n; }
function totals(rows: BiFact[]): BiTotals {
    let impressions = 0, clicks = 0, cents = 0, conversions = 0, moneyKnown = true;
    for (const r of rows) {
        impressions += measured(r.impressions, true);
        clicks += measured(r.clicks, true);
        cents += Math.round(measured(r.spend) * 100);
        conversions += measured(r.conversions);
        if (r.currency_code !== 'USD' && !(normalizeMarketingChannelId(r.channel_id) === 'ga4' && Number(r.spend) === 0))
            moneyKnown = false;
    }
    if (!Number.isSafeInteger(impressions) || !Number.isSafeInteger(clicks) || !Number.isSafeInteger(cents) || conversions >= Number.MAX_SAFE_INTEGER)
        throw new Error('Choose a smaller reporting range to retain numeric accuracy.');
    const spend = moneyKnown ? cents / 100 : null;
    return { impressions, clicks, spend, conversions: Number(conversions.toPrecision(15)), ctr: impressions > 0 ? clicks / impressions * 100 : null, cpc: clicks > 0 && spend !== null ? spend / clicks : null, cpa: conversions > 0 && spend !== null ? spend / conversions : null };
}
export function reportChange(current: number | null, previous: number | null) { return current === null || previous === null || previous === 0 ? null : (current - previous) / previous * 100; }
function groups(rows: BiFact[], key: (r: BiFact) => string) { const m = new Map<string, BiFact[]>(); for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list)
        list.push(r);
    else
        m.set(k, [r]);
} return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)); }
function aggregate(rows: BiFact[]) {
    const channels = groups(rows, r => normalizeMarketingChannelId(r.channel_id)).map(([channel, rs]) => ({ channel, ...totals(rs) }));
    const timeSeries = groups(rows, r => r.date).map(([date, rs]) => ({ date, ...totals(rs) }));
    const campaigns = groups(rows, r => campaignIdentity(r.channel_id, r.source_account_id, r.campaign_id)).map(([campaign_key, rs]) => { const sorted = [...rs].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)), first = sorted[0], last = sorted.at(-1)!; return { campaign_key, campaign_id: first.campaign_id, source_account_id: first.source_account_id, campaign_name: last.campaign_name || last.campaign_id, channel: normalizeMarketingChannelId(first.channel_id), first_date: first.date, last_date: last.date, ...totals(rs) }; }).sort((a, b) => (b.spend ?? -1) - (a.spend ?? -1) || a.campaign_key.localeCompare(b.campaign_key));
    return { totals: totals(rows), channels, timeSeries, campaigns };
}
export function buildBiReport(source: BiSource) {
    if (source.version !== 'bi-v1' || !Array.isArray(source.currentRows) || !Array.isArray(source.previousRows))
        throw new Error('This report definition is not supported.');
    const current = aggregate(source.currentRows)
    const previous = aggregate(source.previousRows)
    const { startDate, endDate, compare } = source.filters
    const requestedDays = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS + 1
    const prior = source.previousPeriod
    const sourceKey = (row: BiFact) => JSON.stringify([normalizeMarketingChannelId(row.channel_id), reportingAccountId(row.channel_id, row.source_account_id)])
    const recordsByAccount = new Map(groups(source.currentRows, sourceKey))
    const priorByAccount = new Map(groups(source.previousRows, sourceKey))
    // Use the union of source identities, never the union of dates as evidence of completeness.
    // A provider can omit all-zero days, so an absent record is unknown, even for active links.
    const accounts = Array.from(new Set([...recordsByAccount.keys(), ...priorByAccount.keys()])).sort().map(key => {
        const rows = recordsByAccount.get(key) ?? []
        const previousRows = priorByAccount.get(key) ?? []
        const row = rows[0] ?? previousRows[0]
        const dates = [...new Set(rows.map(r => r.date))].sort()
        const previousDates = [...new Set(previousRows.map(r => r.date))].sort()
        const complete = dates.length === requestedDays && dates[0] === startDate && dates.at(-1) === endDate
        const previousComplete = !!prior && previousDates.length === requestedDays &&
            previousDates[0] === prior.start && previousDates.at(-1) === prior.end
        return {
            channel: normalizeMarketingChannelId(row.channel_id), account: row.source_account_id,
            records: rows.length, days: dates.length, previousDays: previousDates.length,
            firstDate: dates[0] ?? '', lastDate: dates.at(-1) ?? '', complete, previousComplete,
            currencyKnown: totals(rows).spend !== null,
        }
    })
    const sources = accounts.filter(account => account.records > 0)
    const complete = accounts.length > 0 && accounts.every(account => account.complete)
    const sameLength = prior && Date.parse(prior.end) - Date.parse(prior.start) === (requestedDays - 1) * DAY_MS
    const comparisonReason = !compare ? null
        : !sameLength || !previous.timeSeries.length ? 'No matching baseline for the previous period.'
        : !current.timeSeries.length ? 'No records for the selected dates.'
        : accounts.some(account => !account.account) ? 'Some records lack an account. Check source accounts before comparing.'
        : !complete || !accounts.every(account => account.previousComplete)
            ? 'Comparison paused. Each account needs records on every date in both periods.'
            : null
    const comparable = compare && !comparisonReason
    const change = (key: keyof BiTotals, a: BiTotals, b: BiTotals) => {
        if (!comparable) return null
        if (key === 'ctr') return a.ctr === null || b.ctr === null ? null : a.ctr - b.ctr
        return reportChange(a[key], b[key])
    }
    const changes = Object.fromEntries((Object.keys(current.totals) as Array<keyof BiTotals>)
        .map(key => [key, change(key, current.totals, previous.totals)])) as Record<keyof BiTotals, number | null>
    const comparison = compare ? {
        previousPeriod: prior, timeSeries: previous.timeSeries, totals: previous.totals, changes,
        channelChanges: current.channels.map(c => {
            const p = previous.channels.find(x => x.channel === c.channel)
            const metrics = ['spend', 'clicks', 'impressions', 'conversions'] as const
            return { channel: c.channel, ...Object.fromEntries(metrics.map(key => [key, p ? change(key, c, p) : null])) }
        }),
    } : null
    const coverage = {
        records: source.currentRows.length, previousRecords: source.previousRows.length,
        observedDays: current.timeSeries.length, requestedDays, sources, accounts, complete, comparable, comparisonReason,
        unknownAccountRecords: source.currentRows.filter(r => !r.source_account_id).length,
        currencyKnown: current.totals.spend !== null,
    }
    return { ...current, dateRange: { start: startDate, end: endDate }, comparison, coverage, source, definitionVersion: source.version }
}
export type BiReport = ReturnType<typeof buildBiReport>;
export type BiCampaign = BiReport['campaigns'][number];

export function biChannelTrend(report: BiReport) {
    const dates = eachDayOfInterval({
        start: parseISO(report.dateRange.start),
        end: parseISO(report.dateRange.end),
    });
    const current = new Map(groups(report.source.currentRows, row => row.date).map(([date, rows]) => [
        date,
        Object.fromEntries(groups(rows, row => normalizeMarketingChannelId(row.channel_id))
            .map(([channel, channelRows]) => [channel, totals(channelRows)])),
    ]));
    const previous = new Map(report.comparison?.timeSeries.map(({ date, ...values }) => [date, values]));
    const previousStart = report.comparison?.previousPeriod?.start;
    const priorStart = previousStart ? parseISO(previousStart) : null;

    return dates.map((day, index) => {
        const date = format(day, 'yyyy-MM-dd');
        return {
            date,
            channels: current.get(date) ?? {},
            previous: priorStart ? previous.get(format(addDays(priorStart, index), 'yyyy-MM-dd')) ?? null : null,
        };
    });
}
export type BiChannelTrendDay = ReturnType<typeof biChannelTrend>[number];

export function biExportData(report: BiReport, metadata: {
    id: string;
    sourceHash: string;
    savedAt: string;
    label: string;
}): ExportData {
    return { propertyName: report.source.propertyName, dateRange: report.dateRange, reportId: metadata.id, sourceHash: metadata.sourceHash, generatedAt: metadata.savedAt, notes: ['Saved report: ' + metadata.label,
        ...(report.comparison?.previousPeriod ? ['Prior period: ' + report.comparison.previousPeriod.start + ' to ' + report.comparison.previousPeriod.end] : []),
        ...(report.coverage.comparisonReason ? [report.coverage.comparisonReason] : []),
        'Coverage counts observed account dates only. Recent conversions may still change.',
         'Includes every stored matching record; this is not proof of complete provider delivery.', 'Dollar values are USD where confirmed. Missing dates are not filled with invented zeroes.', 'Conversions are provider-attributed actions, may be fractional, and are not deduplicated people or verified leases.', 'CTR = clicks / impressions; CPC = spend / clicks; CPA = spend / conversions. Undefined rates and zero-baseline changes are unavailable.'], metrics: [{ label: 'Total spend', value: metricCurrency(report.totals.spend), change: report.comparison?.changes.spend }, { label: 'Impressions', value: report.totals.impressions, change: report.comparison?.changes.impressions }, { label: 'Clicks', value: report.totals.clicks, change: report.comparison?.changes.clicks }, { label: 'Reported conversions', value: formatConversions(report.totals.conversions), change: report.comparison?.changes.conversions }, { label: 'CTR', changeUnit: ' pp', value: metricPercent(report.totals.ctr), change: report.comparison?.changes.ctr }, { label: 'Cost per reported conversion', value: metricCurrency(report.totals.cpa), change: report.comparison?.changes.cpa }], timeSeries: report.timeSeries, channels: report.channels, campaigns: report.campaigns, sourceCoverage: report.coverage.accounts.map(s => ({ channel: getMarketingChannelLabel(s.channel), account: s.account || 'Unattributed historical account', records: s.records, days: s.days, previousDays: report.comparison ? s.previousDays : undefined, requestedDays: report.coverage.requestedDays, firstDate: s.firstDate || 'No data', lastDate: s.lastDate || 'No data', currency: !s.records ? 'No data' : s.currencyKnown ? 'USD or non-spend GA4' : 'Currency needs review' })) };
}
export function trendForCampaign(source: BiSource, key: string) { return aggregate(source.currentRows.filter(r => campaignIdentity(r.channel_id, r.source_account_id, r.campaign_id) === key)).timeSeries; }
