import type { BiReport } from "@/utils/analytics/report-data";
import { normalizeMarketingChannelId } from "@/utils/analytics/channel-identity";
import type { MarketingFact } from "@/utils/analytics/read-marketing-facts";
import { reportingRows } from "@/utils/analytics/report-quality";

// Explicitly project the public fields. Account identifiers and internal diagnostics
// must never be forwarded to portal clients when the analytics contract expands.
export function publishedCoverage(coverage: BiReport["coverage"]) {
  return {
    records: coverage.records,
    previousRecords: coverage.previousRecords,
    observedDays: coverage.observedDays,
    requestedDays: coverage.requestedDays,
    unknownAccountRecords: coverage.unknownAccountRecords,
    currencyKnown: coverage.currencyKnown,
    sources: coverage.sources.map(({ channel, records, days, firstDate, lastDate, currencyKnown }) => ({
      channel,
      records,
      days,
      firstDate,
      lastDate,
      currencyKnown,
    })),
  };
}

export function propertyCoverage(
  {
    property,
    current,
    previous,
  }: {
    property: { id: string; name: string };
    current: MarketingFact[];
    previous: MarketingFact[];
  },
  requestedDays: number,
) {
  type Source = { channel: string; days: Set<string>; prior: Set<string> };
  const groups = new Map<string, Source>();
  for (const [rows, period] of [
    [current, "days"],
    [previous, "prior"],
  ] as const) {
    // Include sources with no valid rows, so a partial or missing source cannot masquerade as complete.
    for (const row of rows) {
      const channel = normalizeMarketingChannelId(row.channel_id);
      const key = JSON.stringify([channel, row.source_account_id]);
      if (!groups.has(key)) groups.set(key, { channel, days: new Set(), prior: new Set() });
    }
    for (const row of reportingRows(rows))
      groups
        .get(JSON.stringify([normalizeMarketingChannelId(row.channel_id), row.source_account_id]))!
        [period].add(row.date);
  }
  const dates = [...new Set(reportingRows(current).map((r) => r.date))].sort();
  return {
    propertyId: property.id,
    propertyName: property.name,
    requestedDays,
    observedDays: dates.length,
    latestDate: dates.at(-1) ?? null,
    records: current.length,
    sources: Array.from(groups.values(), (s) => ({
      channel: s.channel,
      days: s.days.size,
      previousDays: s.prior.size,
      latestDate: [...s.days].sort().at(-1) ?? null,
    })),
  };
}
