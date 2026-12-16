"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { usePropertyContext } from "@/components/layout/PropertyContext";
import { completedPeriod, reportHref } from "@/utils/analytics/reporting-period";
import type { BiReport } from "@/utils/analytics/report-data";
import { ReportCoverage } from "@/components/charts/ReportCoverage";
import { MetricCard } from "@/components/charts";
import {
  Users,
  DollarSign,
  Bot,
  TrendingUp,
  MessageSquare,
  UserPlus,
  ArrowRight,
  FileText,
  RefreshCw,
  Zap,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import Link from "next/link";

type Metric = {
  value: number | null;
  change: number | null;
  previous?: number | null;
  period: string;
};

type ActivityItem = {
  id: string;
  type: "lead" | "message_in" | "message_out";
  title: string;
  subtitle: string;
  timestamp: string;
};

type OverviewData = {
  period: ReturnType<typeof completedPeriod>;
  propertyId: string;
  coverage: BiReport['coverage'];
  metrics: {
    totalLeads: Metric;
    costPerLead: Metric;
    aiResponseRate: Metric & { messagesComplete:boolean; visitors?:number; replies?:number; fallbacks?:number; redirects?:number };
    totalSpend: Metric;
    conversions: Metric;
    documentsCount: number;
  };
  recentActivity: ActivityItem[];
  summary: {
    impressions: number;
    clicks: number;
    ctr: number | null;
    hasMarketingData: boolean;
  };
};

export default function DashboardPage() {
  const { currentProperty, loading: propertyLoading } = usePropertyContext();
  const [loaded, setData] = useState<OverviewData | null>(null);
  const data = loaded?.propertyId === currentProperty.id ? loaded : null;
  const period = data?.period ?? completedPeriod();
  const campaigns = reportHref('campaigns', { propertyId: currentProperty.id, ...period });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const propertyId = currentProperty.id;
  const request = useRef<AbortController | null>(null);
  const fetchData = useCallback(async () => {
    if (propertyLoading || !propertyId) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;

    setLoading(true);
    setError(null);

    try {
      const response = await fetch(
        `/api/dashboard/overview?propertyId=${propertyId}`, {signal: controller.signal},
      );

      if (!response.ok) {
        let message = "Failed to fetch dashboard data";

        try {
          const result = await response.json();
          if (
            typeof result?.error === "string" &&
            result.error.trim().length > 0
          ) {
            message = result.error;
          }
        } catch {
          // Ignore JSON parsing errors and keep the fallback message.
        }

        throw new Error(message);
      }

      const result = await response.json();
      if (result.propertyId !== propertyId) throw new Error("Could not confirm this community’s report.");
      if (!controller.signal.aborted) setData(result);
    } catch (err) {
      if (controller.signal.aborted) return;
      console.error("Dashboard fetch error:", err);
      setError(err instanceof Error ? err.message : "Failed to load data");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [propertyId, propertyLoading]);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => { if (active) void fetchData(); });
    return () => { active = false; request.current?.abort(); };
  }, [fetchData]);

  const hasMarketingData = data?.summary.hasMarketingData ?? false;

  const getActivityIcon = (type: ActivityItem["type"]) => {
    switch (type) {
      case "lead":
        return <UserPlus size={14} className="text-emerald-500" />;
      case "message_in":
        return <MessageSquare size={14} className="text-blue-500" />;
      case "message_out":
        return <Bot size={14} className="text-primary" />;
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <p className="console-kicker">Your workspace</p>
          <h1 className="text-[29px] font-semibold text-foreground">
            Property overview
          </h1>
          <p className="text-muted-foreground mt-1">
            {currentProperty.name} · 30 completed days · {period.start} to {period.end} UTC
            <span className="block text-sm">Compared with {period.priorStart} to {period.priorEnd}</span>
          </p>
        </div>
        <button
          onClick={fetchData}
          disabled={loading}
          className="flex items-center gap-2 px-4 py-2 bg-card border border-border rounded-lg hover:bg-muted transition-colors text-sm font-medium text-card-foreground disabled:opacity-50"
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {error && (
        <div role="alert" className="console-error">
          {error}{" "}
          <button onClick={fetchData} className="underline ml-2">
            Try again
          </button>
        </div>
      )}
      {data?.coverage && <ReportCoverage coverage={data.coverage} scope={{ propertyId: currentProperty.id, ...period }} />}
      {/* Key Metrics */}
      <div className="console-overview-metrics grid grid-cols-2 lg:grid-cols-4 gap-4">
        <MetricCard
          title="New inquiries"
          value={data?.metrics.totalLeads.value ?? "—"}
          change={data?.metrics.totalLeads.change}
          changeLabel="vs previous 30 days"
          icon={<Users size={20} />}
          loading={loading}
        />
        <MetricCard
          title="Cost per inquiry"
          value={
            typeof data?.metrics.costPerLead.value === "number"
              ? data.metrics.costPerLead.value.toFixed(2)
              : "—"
          }
          prefix={
            typeof data?.metrics.costPerLead.value === "number" ? "$" : ""
          }
          change={data?.metrics.costPerLead.change}
          previousValue={data?.metrics.costPerLead.previous}
          direction="lower"
          changeLabel={data?.metrics.costPerLead.change ? (data.metrics.costPerLead.change > 0 ? 'higher cost' : 'lower cost') : 'vs prior period'}
          subtitle={!data ? "Results unavailable" : !hasMarketingData ? "No recorded spend"
            : !data.coverage?.complete ? "Needs complete spend data" : !data.coverage?.currencyKnown ? "Currency unconfirmed"
            : !data.metrics.totalLeads.value ? "No inquiries this period" : data.coverage?.comparable ? "No baseline" : "Comparison paused"}
          icon={<DollarSign size={20} />}
          loading={loading}
        />
        <MetricCard
          title="Marketing spend"
          value={hasMarketingData && data?.metrics.totalSpend.value != null ? data.metrics.totalSpend.value.toFixed(2) : "—"}
          prefix={hasMarketingData && data?.metrics.totalSpend.value != null ? "$" : ""}
          change={hasMarketingData ? data?.metrics.totalSpend.change : null}
          direction="neutral"
          changeLabel="vs prior period"
          subtitle={!data ? "Results unavailable" : !hasMarketingData ? "No records this period"
            : !data.coverage?.currencyKnown ? "Currency unconfirmed" : !data.coverage?.complete ? "Partial spend"
            : data.coverage?.comparable ? "No baseline" : "Comparison paused"}
          icon={<TrendingUp size={20} />}
          loading={loading}
        />
        <MetricCard
          title="Assistant replies excluding fallbacks"
          value={
            typeof data?.metrics.aiResponseRate.value === "number"
              ? data.metrics.aiResponseRate.value.toFixed(1)
              : "—"
          }
          suffix={
            typeof data?.metrics.aiResponseRate.value === "number" ? "%" : ""
          }
          change={
            typeof data?.metrics.aiResponseRate.value === "number"
              ? data.metrics.aiResponseRate.change
              : undefined
          }
          unit="points"
          changeLabel="vs prior period"
          subtitle={!data || data.metrics.aiResponseRate.messagesComplete === false ? "Conversation data unavailable" : data.metrics.aiResponseRate.value == null ? "No visitor messages this period" : "No baseline"}
          icon={<Bot size={20} />}
          loading={loading}
        />
      </div>

      {!!data?.metrics.aiResponseRate.visitors && <p className="text-sm text-muted-foreground">
        Of {data.metrics.aiResponseRate.visitors} visitor messages, {data.metrics.aiResponseRate.replies} received a reply beyond the standard responses,
        {' '}{data.metrics.aiResponseRate.fallbacks} received a missing-information reply and {data.metrics.aiResponseRate.redirects} received a redirect.
      </p>}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">How these figures are calculated</summary>
        <p className="mt-2">Cost per inquiry divides recorded USD spend by all new inquiries in this community, including organic sources. This does not attribute inquiries to a specific ad.</p>
        <p className="mt-2">The assistant rate excludes known missing-information replies and standard redirects, including housing suitability requests. One reply can cover several messages within a conversation and period. The rate does not measure accuracy or satisfaction.</p>
      </details>
      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent activity */}
        <div className="lg:col-span-2 bg-card rounded-xl border border-border p-6">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-lg font-semibold text-foreground">
              Recent activity
            </h2>
            <Link
              href={campaigns}
              className="text-sm text-primary hover:text-[#78260e] flex items-center gap-1"
            >
              Campaign performance
              <ArrowRight size={14} />
            </Link>
          </div>

          {loading ? (
            <div className="space-y-4">
              {[1, 2, 3, 4, 5].map((i) => (
                <div key={i} className="flex items-start gap-3 animate-pulse">
                  <div className="h-8 w-8 bg-slate-200 rounded-lg"></div>
                  <div className="flex-1">
                    <div className="h-4 bg-slate-200 rounded w-3/4 mb-2"></div>
                    <div className="h-3 bg-slate-200 rounded w-1/2"></div>
                  </div>
                </div>
              ))}
            </div>
          ) : data?.recentActivity && data.recentActivity.length > 0 ? (
            <div className="space-y-4">
              {data.recentActivity.map((activity, idx) => (
                <div
                  key={activity.id}
                  className={`flex items-start gap-3 pb-4 ${
                    idx < data.recentActivity.length - 1
                      ? "border-b border-border"
                      : ""
                  }`}
                >
                  <div
                    className={`h-8 w-8 rounded-lg flex items-center justify-center ${
                      activity.type === "lead"
                        ? "bg-emerald-50"
                        : activity.type === "message_in"
                          ? "bg-blue-50"
                          : "bg-accent"
                    }`}
                  >
                    {getActivityIcon(activity.type)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      {activity.title}
                    </p>
                    <p className="text-xs text-muted-foreground truncate">
                      {activity.subtitle}
                    </p>
                  </div>
                  <span className="text-xs text-slate-400 whitespace-nowrap">
                    {formatDistanceToNow(new Date(activity.timestamp), {
                      addSuffix: true,
                    })}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center py-12">
              <div className="h-12 w-12 bg-secondary rounded-xl flex items-center justify-center mx-auto mb-3">
                <Zap size={24} className="text-slate-400" />
              </div>
              <p className="text-muted-foreground text-sm mb-1">{data ? "No recent activity" : "Activity unavailable"}</p>
              <p className="text-slate-400 text-xs">
                {data ? "Activity will appear here as leads come in and conversations happen." : "Try refreshing to load recent activity."}
              </p>
            </div>
          )}
        </div>

        {/* Quick Stats & Actions */}
        <div className="space-y-6">
          {/* Performance Summary */}
          <div className="bg-card rounded-xl border border-border p-6">
            <h3 className="text-lg font-semibold text-foreground mb-4">
              Performance
            </h3>
            {loading ? <p role="status">Loading campaign activity…</p> :
              data && hasMarketingData ? <p className="text-sm leading-6 text-muted-foreground">
                {data.summary.impressions.toLocaleString()} impressions and {data.summary.clicks.toLocaleString()} clicks.
                {data.summary.ctr == null ? ' Click-through rate unavailable.' : ' Click-through rate was ' + data.summary.ctr.toFixed(2) + '%.'}
                {' '}Cost per inquiry divides recorded spend by all new inquiries, regardless of lead source.
              </p> : <p className="text-sm text-muted-foreground">{data ? 'No marketing records for these dates.' : 'Results unavailable.'}</p>}
            <Link href={campaigns} className="mt-3 inline-block text-sm font-medium underline">Review channels and campaigns</Link>
          </div>

          {/* Property knowledge Status */}
          <div className="bg-secondary rounded-xl border border-border p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="h-10 w-10 bg-card rounded-lg flex items-center justify-center shadow-sm">
                <FileText size={20} className="text-primary" />
              </div>
              <div>
                <h3 className="font-semibold text-foreground">
                  Community knowledge
                </h3>
                <p className="text-xs text-muted-foreground">
                  {loading
                    ? "..."
                    : data ? `${data.metrics.documentsCount ?? 0} saved text sections across all sources` : "Knowledge status unavailable"}
                </p>
              </div>
            </div>
            <Link
              href="/dashboard/community?section=overview"
              className="block w-full py-2.5 bg-card text-center text-sm font-medium text-primary rounded-lg border border-[#efd8cd] hover:bg-[#fff5f0] transition-colors"
            >
              Manage knowledge
            </Link>
          </div>

          {/* Quick actions */}
          <div className="bg-card rounded-xl border border-border p-6">
            <h3 className="text-lg font-semibold text-foreground mb-4">
              Quick actions
            </h3>
            <div className="space-y-2">
              <Link
                href={campaigns}
                className="flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors group"
              >
                <div className="h-9 w-9 bg-muted rounded-lg flex items-center justify-center group-hover:bg-accent transition-colors">
                  <TrendingUp size={18} className="text-primary" />
                </div>
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">
                    Campaign performance
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Marketing results and saved reports
                  </p>
                </div>
                <ArrowRight size={16} className="text-slate-400" />
              </Link>
              <Link
                href="/dashboard/lumaleasing?tab=conversations"
                className="flex items-center gap-3 p-3 rounded-lg hover:bg-muted transition-colors group"
              >
                <div className="h-9 w-9 bg-muted rounded-lg flex items-center justify-center group-hover:bg-accent transition-colors">
                  <MessageSquare size={18} className="text-primary" />
                </div>
                <div className="flex-1">
                  <p className="text-sm font-medium text-foreground">
                    Open conversations
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Review inquiries and test the leasing assistant
                  </p>
                </div>
                <ArrowRight size={16} className="text-slate-400" />
              </Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
