import { it, expect } from "vitest";
import { propertyCoverage, publishedCoverage } from "./coverage";
import { buildBiReport } from "@/utils/analytics/report-data";
import type { MarketingFact } from "@/utils/analytics/read-marketing-facts";

it("surfaces missing provider dates and excludes private account fields", () => {
  const one = {
    id: "one",
    channel_id: "google_ads",
    source_account_id: "PRIVATE",
    campaign_id: "A",
    campaign_name: "One",
    date: "2026-10-03",
    spend: 100,
    currency_code: "USD",
    clicks: 5,
    impressions: 50,
    conversions: 1,
    raw_source: "synthetic",
  };
  const two = { ...one, date: "2026-10-04" };
  const meta = { ...one, channel_id: "meta_ads", source_account_id: "PRIVATE2" };
  const current: MarketingFact[] = [one, two, meta];
  const coverage = propertyCoverage({ property: { id: "a", name: "Property" }, current, previous: [] }, 2);
  expect(coverage.observedDays).toBe(2);
  expect(coverage.sources.map((s) => s.days)).toEqual([2, 1]);
  expect(JSON.stringify(coverage)).not.toContain("PRIVATE");
  const report = buildBiReport({
    version: "bi-v1",
    propertyId: "a",
    propertyName: "Property",
    currentRows: [one, two, meta],
    previousRows: [],
    previousPeriod: null,
    filters: { startDate: one.date, endDate: two.date, channel: null, account: null, compare: false },
  });
  const projection = publishedCoverage(report.coverage);
  expect(projection.sources.length).toBe(2);
  expect(JSON.stringify(projection)).not.toContain("PRIVATE");
  expect(projection).not.toHaveProperty("accounts");
});
