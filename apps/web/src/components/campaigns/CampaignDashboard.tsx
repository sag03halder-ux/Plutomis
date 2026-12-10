"use client";

import { useState, useEffect, useCallback } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import CampaignProgressCard from "./CampaignProgressCard";
import { buildCampaignProgress } from "@/lib/campaign-progress";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import {
  Eye,
  Send,
  UserCheck,
  MessageSquare,
  Mail,
  Reply,
  Loader2,
} from "lucide-react";
import type { Campaign } from "./CampaignHeader";
import { dashboardApi } from "@/lib/api/dashboard-api";
import type { DashboardChartData } from "@/lib/api/dashboard-api";

const MiniStatButton = ({
  icon: Icon,
  label,
  value,
  color,
  isActive,
  onClick,
}: {
  icon: any;
  label: string;
  value: string | number;
  color: string;
  isActive: boolean;
  onClick: () => void;
}) => (
  <button
    onClick={onClick}
    className={`p-4 flex-1 flex flex-col items-start gap-2 min-w-[100px] text-left rounded-lg transition-all duration-200 border ${
      isActive
        ? `bg-opacity-10 border-opacity-20 ring-1 ring-opacity-20 shadow-sm ${color.replace("text-", "bg-").replace("-400", "-500")} ${color.replace("text-", "border-").replace("-400", "-500")} ${color.replace("text-", "ring-").replace("-400", "-500")}`
        : "bg-muted/30 hover:bg-muted/50 border-transparent opacity-70"
    }`}
  >
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <div
        className={`p-1 rounded-md ${isActive ? color.replace("text-", "bg-").replace("-400", "-500/20") : "bg-background/50"}`}
      >
        <Icon className={`w-4 h-4 ${color.replace("-400", "-500")}`} />
      </div>
      <span className={isActive ? "text-foreground font-medium" : ""}>
        {label}
      </span>
    </div>
    <p
      className={`text-2xl font-bold ${isActive ? "text-foreground" : "text-muted-foreground"}`}
    >
      {value}
    </p>
  </button>
);

const CustomTooltip = ({ active, payload, label, metricName }: any) => {
  if (active && payload && payload.length) {
    return (
      <div className="bg-popover text-popover-foreground p-3 rounded-lg border border-border shadow-lg">
        <p className="font-bold text-sm mb-2">{label}</p>
        <div className="space-y-1 text-xs">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center">
              <div className="w-2 h-2 rounded-full mr-2 bg-primary" />
              {metricName}
            </div>
            <span className="font-semibold">{payload[0]?.value}</span>
          </div>
        </div>
      </div>
    );
  }
  return null;
};

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return days[date.getDay()] || dateStr;
}

function filterMetricsByTimeRange(metrics: CampaignDailyMetric[], timeRange: string): CampaignDailyMetric[] {
  if (timeRange === "all") return metrics;
  const now = new Date();
  const cutoff = new Date();
  if (timeRange === "24h") {
    cutoff.setHours(now.getHours() - 24);
  } else if (timeRange === "7d") {
    cutoff.setDate(now.getDate() - 7);
  } else if (timeRange === "30d") {
    cutoff.setDate(now.getDate() - 30);
  }
  return metrics.filter((m) => new Date(m.date) >= cutoff);
}

export default function CampaignDashboard({
  campaign,
  topSlot,
  stuckSlot,
}: {
  campaign: Campaign;
  /** Rendered above the analytics (the setup checklist and the funnel summary). */
  topSlot?: React.ReactNode;
  /** Rendered next to the progress card (the stuck leads panel). */
  stuckSlot?: React.ReactNode;
}) {
  const [timeRange, setTimeRange] = useState("7d");
  const [activeMetric, setActiveMetric] = useState("invitesSent");
  const [chartData, setChartData] = useState<DashboardChartData>({
    invitesSent: [],
    profileViews: [],
    accepted: [],
    messagesSent: [],
    inMails: [],
    replies: [],
  });
  const [stats, setStats] = useState({
    leadsGained: campaign.total_leads ?? 0,
    totalInteractions:
      (campaign.sent_count ?? 0) +
      (campaign.profile_views_count ?? 0) +
      (campaign.accepted_count ?? 0) +
      (campaign.messages_sent_count ?? 0) +
      (campaign.replies_received_count ?? 0),
    invitesSent: campaign.sent_count ?? 0,
    profileViews: campaign.profile_views_count ?? 0,
    accepted: campaign.accepted_count ?? 0,
    messagesSent: campaign.messages_sent_count ?? 0,
    inMails: 0,
    replies: campaign.replies_received_count ?? 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  // After the first response a range change keeps the page and dims it, instead of replacing everything with a spinner.
  const [hasLoaded, setHasLoaded] = useState(false);
  // All-time lead counts for the campaign; they do not depend on the time range.
  const [leadCounts, setLeadCounts] = useState<{ total: number; byStatus: Record<string, number> }>({
    total: campaign.total_leads ?? 0,
    byStatus: {},
  });

  // Accepted leads that have not replied, split into still warm and cooled (all time; null if the server did not say).
  const [warm, setWarm] = useState<{ warm: number; cooled: number; windowDays: number } | null>(null);

  const fetchAnalyticsData = useCallback(async () => {
    if (!campaign?.id || !campaign.workspace_id) return;
    setIsLoading(true);
    try {
      const { data, error } = await dashboardApi.getAnalytics(campaign.workspace_id, {
        campaignId: campaign.id,
        timeRange: timeRange as any,
      });
      if (error || !data) {
        console.error("Failed to fetch campaign metrics:", error);
        setIsLoading(false);
        return;
      }
      setChartData(data.chartData);
      setLeadCounts({ total: data.totalCampaignLeads ?? 0, byStatus: data.leadStatusCounts ?? {} });
      setWarm(data.warmLeads ?? null);
      setStats({
        leadsGained: data.stats.leadsGained,
        totalInteractions: data.stats.totalInteractions,
        invitesSent: data.stats.invitesSent,
        profileViews: data.stats.profileViews,
        accepted: data.stats.accepted,
        messagesSent: data.stats.messagesSent,
        inMails: data.stats.inMails,
        replies: data.stats.replies,
      });
    } catch (err) {
      console.error("Error fetching campaign analytics:", err);
    }
    setIsLoading(false);
    setHasLoaded(true);
  }, [campaign?.id, campaign?.workspace_id, timeRange]);

  useEffect(() => {
    fetchAnalyticsData();
  }, [fetchAnalyticsData]);

  // Where every lead is right now (all time; independent of the time range).
  const progress = buildCampaignProgress(leadCounts.total, leadCounts.byStatus);

  const timeRangeOptions = [
    { value: "24h", label: "24 hours" },
    { value: "7d", label: "7 days" },
    { value: "30d", label: "30 days" },
    { value: "all", label: "All time" },
  ];

  const miniStatsConfig = [
    { key: "profileViews", icon: Eye, label: "Views", color: "text-orange-500" },
    { key: "invitesSent", icon: Send, label: "Invites", color: "text-pink-400" },
    { key: "accepted", icon: UserCheck, label: "Accepted", color: "text-green-400" },
    { key: "messagesSent", icon: MessageSquare, label: "Messages", color: "text-blue-400" },
    { key: "inMails", icon: Mail, label: "InMails", color: "text-amber-400" },
    { key: "replies", icon: Reply, label: "Replies", color: "text-yellow-500" },
  ];

  const activeMetricConfig = miniStatsConfig.find((m) => m.key === activeMetric);
  const currentChartData = chartData[activeMetric] || [];

  if (isLoading && !hasLoaded) {
    return (
      <div className="flex justify-center items-center h-96">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  const displayChartData =
    currentChartData.length > 0
      ? currentChartData
      : [
          { name: "Start", value: 0 },
          { name: "End", value: 0 },
        ];

  return (
    <div className="space-y-4 mt-4">
      {topSlot}

      <div className="grid gap-4 lg:grid-cols-2">
        <CampaignProgressCard progress={progress} warm={warm} />
        {stuckSlot}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
        <div>
          <h2 className="text-base font-semibold text-foreground">Activity</h2>
          <p className="text-sm text-muted-foreground">Daily counts for the period you pick. Days are UTC days.</p>
        </div>
        <ToggleGroup type="single" value={timeRange} onValueChange={(v) => v && setTimeRange(v)} variant="outline" size="sm" aria-label="Period">
          {timeRangeOptions.map((opt) => (
            <ToggleGroupItem key={opt.value} value={opt.value} className="h-9 px-3 text-sm">
              {opt.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <Card className={`bg-card border-border ${isLoading ? "opacity-60" : ""}`} aria-busy={isLoading}>
        <CardContent className="p-0">
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6">
            {miniStatsConfig.map((stat) => {
              const metricTotal = stats[stat.key as keyof typeof stats] ?? 0;
              return (
                <div
                  key={stat.key}
                  className="flex flex-grow border-r border-border last:border-r-0"
                >
                  <MiniStatButton
                    {...stat}
                    value={metricTotal.toLocaleString()}
                    isActive={activeMetric === stat.key}
                    onClick={() => setActiveMetric(stat.key)}
                  />
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card className="bg-card border-border">
        <CardContent className="p-6 pt-4">
          <div className="h-80 w-full">
            <ResponsiveContainer>
              <AreaChart
                data={displayChartData}
                margin={{ top: 5, right: 10, left: -20, bottom: 5 }}
              >
                <defs>
                  <linearGradient id="chartColor" x1="0" y1="0" x2="0" y2="1">
                    <stop
                      offset="5%"
                      stopColor="hsl(var(--primary))"
                      stopOpacity={0.4}
                    />
                    <stop
                      offset="95%"
                      stopColor="hsl(var(--primary))"
                      stopOpacity={0}
                    />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  stroke="hsl(var(--border))"
                  strokeDasharray="3 3"
                  vertical={false}
                />
                <XAxis
                  dataKey="name"
                  tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }}
                  tickLine={false}
                  axisLine={{ stroke: "hsl(var(--border))" }}
                  tickFormatter={(value) => {
                    const parsed = new Date(value);
                    if (Number.isNaN(parsed.getTime())) return String(value);
                    return parsed.toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      timeZone: "UTC",
                    });
                  }}
                />
                <YAxis
                  tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }}
                  tickLine={false}
                  axisLine={false}
                />
                <Tooltip
                  content={
                    <CustomTooltip metricName={activeMetricConfig?.label} />
                  }
                  cursor={{
                    stroke: "hsl(var(--foreground))",
                    strokeWidth: 1,
                    strokeDasharray: "3 3",
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke="hsl(var(--primary))"
                  strokeWidth={2}
                  fill="url(#chartColor)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}