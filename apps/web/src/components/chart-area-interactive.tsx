"use client";

import { Area, AreaChart, CartesianGrid, Legend, XAxis, YAxis } from "recharts";
import { TrendingUpIcon } from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { PageLoader } from "@/components/PageLoader";
import { Button } from "@/components/ui/button";

export interface ChartDataPoint {
  /** ISO date in YYYY-MM-DD form (UTC). Do not sort with `localeCompare` —
   *  use the comparator in `buildChartData` (numeric via `Date.getTime`). */
  date: string;
  profileViews: number;
  invitesSent: number;
  inMails: number;
  replies: number;
  acceptances: number;
  messagesSent: number;
}

const chartConfig = {
  profileViews: { label: "Profile Views", color: "hsl(210, 100%, 55%)" },
  invitesSent:  { label: "Invites Sent",   color: "hsl(215, 90%, 50%)" },
  inMails:      { label: "InMails",         color: "hsl(220, 85%, 48%)" },
  replies:      { label: "Replies",         color: "hsl(205, 85%, 52%)" },
  acceptances:  { label: "Acceptances",     color: "hsl(195, 80%, 45%)" },
  messagesSent: { label: "Messages Sent",   color: "hsl(185, 75%, 42%)" },
} satisfies ChartConfig;

interface ChartAreaInteractiveProps {
  chartData?: ChartDataPoint[];
  period?: string;
  isLoading?: boolean;
  timeRange?: string;
  onTimeRangeChange?: (range: string) => void;
}

// Build flat chart data from API's per-series structure
export function buildChartData(
  apiData: {
    profileViews: Array<{ name: string; value: number }>;
    invitesSent:  Array<{ name: string; value: number }>;
    accepted:     Array<{ name: string; value: number }>;
    messagesSent: Array<{ name: string; value: number }>;
    inMails:      Array<{ name: string; value: number }>;
    replies:      Array<{ name: string; value: number }>;
  } | undefined,
): ChartDataPoint[] {
  if (!apiData) return [];

  // Collect all unique dates across series, sorted
  const dateMap = new Map<string, ChartDataPoint>();

  for (const [seriesKey, series] of Object.entries(apiData) as [
    keyof typeof apiData,
    Array<{ name: string; value: number }>,
  ][]) {
    for (const point of series) {
      if (!dateMap.has(point.name)) {
        dateMap.set(point.name, {
          date: point.name,
          profileViews: 0,
          invitesSent: 0,
          inMails: 0,
          replies: 0,
          acceptances: 0,
          messagesSent: 0,
        });
      }
      const dp = dateMap.get(point.name)!;
      // Map API key names to chart key names. Clamp to ≥0 to guarantee the
      // curve cannot render below the X-axis baseline even if the API
      // returns a negative or NaN value (defensive against future backend
      // regressions and animation artifacts during data transitions).
      const safe = (v: unknown): number => {
        const n = typeof v === "number" ? v : Number(v);
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      if (seriesKey === "profileViews") dp.profileViews = safe(point.value);
      if (seriesKey === "invitesSent")  dp.invitesSent  = safe(point.value);
      if (seriesKey === "inMails")      dp.inMails      = safe(point.value);
      if (seriesKey === "replies")       dp.replies      = safe(point.value);
      if (seriesKey === "accepted")      dp.acceptances  = safe(point.value);
      if (seriesKey === "messagesSent")  dp.messagesSent = safe(point.value);
    }
  }

  return Array.from(dateMap.values()).sort(
    (a, b) => new Date(a.date).getTime() - new Date(b.date).getTime(),
  );
}

export function ChartAreaInteractive({
  chartData,
  period,
  isLoading = false,
  timeRange = "7d",
  onTimeRangeChange,
}: ChartAreaInteractiveProps) {
  const periodLabel = period
    ? period === "7d"
      ? "Last 7 days"
      : period === "30d"
        ? "Last 30 days"
        : "All time"
    : "Last 30 days";

  if (isLoading) {
    return (
      <Card className="overflow-visible">
        <CardHeader>
          <div className="flex items-center justify-between w-full">
            <div className="flex flex-col gap-1">
              <CardTitle>Performance Analytics</CardTitle>
              <CardDescription>{periodLabel}</CardDescription>
            </div>
            {onTimeRangeChange && (
              <div className="flex items-center gap-1 shrink-0">
                {(["7d", "30d", "all"] as const).map((range) => (
                  <button
                    key={range}
                    onClick={() => onTimeRangeChange(range)}
                    className={`h-7 px-3 text-xs rounded-md transition-colors ${
                      timeRange === range
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {range === "7d" ? "7D" : range === "30d" ? "30D" : "All"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <PageLoader size="section" />
        </CardContent>
      </Card>
    );
  }

  if (!chartData?.length) {
    return (
      <Card className="overflow-visible">
        <CardHeader>
          <div className="flex items-center justify-between w-full">
            <div className="flex flex-col gap-1">
              <CardTitle>Performance Analytics</CardTitle>
              <CardDescription>{periodLabel}</CardDescription>
            </div>
            {onTimeRangeChange && (
              <div className="flex items-center gap-1 shrink-0">
                {(["7d", "30d", "all"] as const).map((range) => (
                  <button
                    key={range}
                    onClick={() => onTimeRangeChange(range)}
                    className={`h-7 px-3 text-xs rounded-md transition-colors ${
                      timeRange === range
                        ? "bg-primary text-primary-foreground font-semibold"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    {range === "7d" ? "7D" : range === "30d" ? "30D" : "All"}
                  </button>
                ))}
              </div>
            )}
          </div>
        </CardHeader>
        <CardContent className="flex flex-col items-center justify-center py-12 gap-4">
          <div className="flex items-center justify-center size-12 rounded-full bg-muted">
            <TrendingUpIcon className="size-6 text-muted-foreground" />
          </div>
          <div className="text-center space-y-1">
            <p className="text-sm font-medium">No campaign data yet</p>
            <p className="text-xs text-muted-foreground max-w-xs">
              Connect a LinkedIn account and run your first campaign to see performance analytics here.
            </p>
          </div>
          <Button size="sm" variant="outline" className="text-xs">
            Set up your first campaign
          </Button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="overflow-visible">
      <CardHeader>
        <div className="flex items-center justify-between w-full">
          <div className="flex flex-col gap-1">
            <CardTitle>Performance Analytics</CardTitle>
            <CardDescription>{periodLabel}</CardDescription>
          </div>
          {onTimeRangeChange && (
            <div className="flex items-center gap-1 shrink-0">
              {(["7d", "30d", "all"] as const).map((range) => (
                <button
                  key={range}
                  onClick={() => onTimeRangeChange(range)}
                  className={`h-7 px-3 text-xs rounded-md transition-colors ${
                    timeRange === range
                      ? "bg-primary text-primary-foreground font-semibold"
                      : "text-muted-foreground hover:bg-muted hover:text-foreground"
                  }`}
                >
                  {range === "7d" ? "7D" : range === "30d" ? "30D" : "All"}
                </button>
              ))}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <ChartContainer config={chartConfig} className="h-[300px] w-full">
          <AreaChart data={chartData} margin={{ top: 10, left: 0, right: 0 }}>
            <defs>
              {Object.entries(chartConfig).map(([key, config]) => (
                <linearGradient
                  key={key}
                  id={`gradient-${key}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop
                    offset="5%"
                    stopColor={config.color}
                    stopOpacity={0.6}
                  />
                  <stop
                    offset="95%"
                    stopColor={config.color}
                    stopOpacity={0.1}
                  />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="date"
              tickLine={false}
              axisLine={false}
              tickMargin={6}
              tickFormatter={(value) => {
                const parsed = new Date(value);
                if (Number.isNaN(parsed.getTime())) return String(value);
                return parsed.toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  timeZone: "UTC",
                });
              }}
              tick={{ fontSize: 11 }}
              interval={6}
            />
            <ChartTooltip cursor={false} content={<ChartTooltipContent />} />
            <YAxis
              domain={[0, "auto"]}
              allowDataOverflow={false}
              tickLine={false}
              axisLine={false}
              tick={{ fontSize: 11 }}
            />
            <Legend />
            {Object.keys(chartConfig).map((key) => (
              <Area
                key={key}
                dataKey={key}
                type="monotone"
                baseLine={0}
                fill={`url(#gradient-${key})`}
                fillOpacity={0.4}
                stroke={chartConfig[key as keyof typeof chartConfig].color}
                strokeWidth={2}
              />
            ))}
          </AreaChart>
        </ChartContainer>
      </CardContent>
    </Card>
  );
}
