import { normalizeMarketingChannelId } from "@/utils/analytics/channel-identity";
import type { ClientReport, PortalData } from "@/utils/client-portal/contracts";

const websiteChannels = new Set(["ga4", "google_analytics", "google_analytics_4", "googleanalytics"]);

/**
 * Google Analytics rows share the marketing table but never hold ad results: their `impressions`
 * are website sessions and their `clicks` are visitors or engaged sessions, depending on the import.
 */
export const isWebsiteChannel = (channel: string) =>
  websiteChannels.has(normalizeMarketingChannelId(channel).replace(/[\s-]+/g, "_"));

export type ChannelGroup = "ads" | "website";
const inGroup = (channel: string, group: ChannelGroup) => isWebsiteChannel(channel) === (group === "website");

export const channelsIn = (data: PortalData, group: ChannelGroup) =>
  data.channels.filter((c) => inGroup(c.channel, group));

/**
 * Percent change for ad platforms or Google Analytics alone. The portal's own totals add both together,
 * so the previous value is worked back from each channel's change and checked against the previous total.
 * Returns null whenever the two periods cannot be compared like for like.
 */
export function groupChange(data: PortalData, group: ChannelGroup, metric: "clicks" | "impressions"): number | null {
  const { comparison, channels } = data;
  if (!comparison || !channelsIn(data, group).length) return null;
  let current = 0;
  const previous = { mine: 0, other: 0 };
  const unknown = { mine: false, other: false };
  for (const channel of channels) {
    const side = inGroup(channel.channel, group) ? "mine" : "other";
    if (side === "mine") current += channel[metric];
    const changes = comparison.channelChanges.find((c) => c.channel === channel.channel) as
      | Partial<Record<string, number | string | null>>
      | undefined;
    const change = changes?.[metric];
    if (change === undefined || typeof change === "string") return null;
    // A fall to zero hides the earlier figure. No change figure means the earlier value was zero.
    if (change !== null && change <= -100) unknown[side] = true;
    else if (change !== null) previous[side] += Math.round(channel[metric] / (1 + change / 100));
  }
  const total = comparison.totals[metric];
  if (unknown.mine && unknown.other) return current === 0 ? -100 : null;
  if (!unknown.mine && !unknown.other && previous.mine + previous.other !== total) return null;
  const before = unknown.mine ? total - previous.other : previous.mine;
  return before > 0 ? ((current - before) / before) * 100 : null;
}

const add = (values: number[]) => values.reduce((sum, value) => sum + value, 0);

/**
 * Splits a saved report's totals. Reports that kept their channel figures give exact values for each side.
 * Older ones stored only the sum, so when both kinds of source reported, the separate figures are unknown
 * (null) and only the combined ones can be shown.
 */
export function reportFigures(report: ClientReport) {
  const { totals, records } = report;
  if (Array.isArray(report.channels) && report.channels.length > 0) {
    const ads = report.channels.filter((c) => !isWebsiteChannel(c.channel));
    const website = report.channels.filter((c) => isWebsiteChannel(c.channel));
    const spend = ads.map((c) => c.spend);
    return {
      combined: false,
      websiteOnly: !ads.length && website.length > 0,
      // One account without a confirmed currency makes the whole spend figure unknown.
      spend: ads.length && spend.every((s) => s !== null) ? Math.round(add(spend) * 100) / 100 : null,
      adImpressions: ads.length ? add(ads.map((c) => c.impressions)) : null,
      adClicks: ads.length ? add(ads.map((c) => c.clicks)) : null,
      // Google Analytics stores its sessions in the impressions column.
      websiteSessions: website.length ? add(website.map((c) => c.impressions)) : null,
      combinedImpressions: records ? totals.impressions : null,
      combinedClicks: records ? totals.clicks : null,
      // Conversions can be fractional, so drop floating-point noise the way the report builder does.
      conversions: ads.length ? Number(add(ads.map((c) => c.conversions)).toPrecision(15)) : records ? totals.conversions : null,
    };
  }
  const sources = report.coverage?.sources ?? [];
  const hasAds = sources.some((s) => !isWebsiteChannel(s.channel));
  const hasWebsite = sources.some((s) => isWebsiteChannel(s.channel));
  const adsOnly = !!records && hasAds && !hasWebsite;
  const websiteOnly = !!records && hasWebsite && !hasAds;
  return {
    combined: !!records && !adsOnly && !websiteOnly,
    websiteOnly,
    // An analytics-only report totals $0 because no ad platform reported, so its spend is unknown.
    spend: records && !websiteOnly ? totals.spend : null,
    adImpressions: adsOnly ? totals.impressions : null,
    adClicks: adsOnly ? totals.clicks : null,
    websiteSessions: websiteOnly ? totals.impressions : null,
    combinedImpressions: records ? totals.impressions : null,
    combinedClicks: records ? totals.clicks : null,
    conversions: records ? totals.conversions : null,
  };
}
