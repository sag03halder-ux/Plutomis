"use client";

import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, SectionCard } from "@/components/ds";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useIsMobile } from "@/hooks/use-mobile";
import { isQuiet, SERIES, seriesPoints, shortDay, tickInterval, type SeriesKey } from "@/lib/dashboard-model";
import type { DashboardChartData } from "@/lib/api/dashboard-api";

/**
 * One chart, one series at a time, picked by name. Straight lines (a curve would invent values between days), every day
 * labelled up to 14 days, horizontal grid only, human labels, and a calm message instead of a flat line when nothing happened.
 */
export function ActivityChart({ chartData, loading, error, onRetry }: { chartData?: DashboardChartData; loading: boolean; error: boolean; onRetry: () => void }) {
  const [series, setSeries] = useState<SeriesKey>("invitesSent");
  const narrow = useIsMobile();
  const label = SERIES.find((s) => s.key === series)!.label;
  const points = useMemo(() => seriesPoints(chartData, series), [chartData, series]);
  const config = { value: { label, color: "hsl(var(--primary))" } } satisfies ChartConfig;

  return (
    <SectionCard
      title="Activity"
      description="Per day, in UTC."
      actions={
        <Select value={series} onValueChange={(v) => setSeries(v as SeriesKey)}>
          <SelectTrigger aria-label="Show" className="h-8 w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {SERIES.map((s) => (
              <SelectItem key={s.key} value={s.key}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    >
      {loading ? (
        <Skeleton aria-busy="true" className="h-[220px] w-full" />
      ) : error ? (
        <EmptyState variant="error" title="Could not load activity" action={{ label: "Retry", onClick: onRetry }} className="border-0 p-4" />
      ) : isQuiet(points) ? (
        <div className="flex h-[220px] items-center justify-center text-sm text-muted-foreground">No {label.toLowerCase()} in this range.</div>
      ) : (
        <ChartContainer config={config} className="h-[220px] w-full">
          <LineChart data={points} margin={{ top: 8, right: 28, bottom: 0, left: -12 }} accessibilityLayer>
            <CartesianGrid vertical={false} strokeOpacity={0.5} />
            <XAxis dataKey="date" tickLine={false} axisLine={false} tickMargin={8} interval={tickInterval(points.length, narrow)} tickFormatter={shortDay} />
            <YAxis tickLine={false} axisLine={false} allowDecimals={false} tickMargin={4} width={40} />
            <ChartTooltip cursor={false} content={<ChartTooltipContent labelFormatter={(v) => shortDay(String(v))} />} />
            <Line dataKey="value" name={label} type="linear" stroke="var(--color-value)" strokeWidth={2} dot={points.length <= 14} activeDot={{ r: 4 }} isAnimationActive={false} />
          </LineChart>
        </ChartContainer>
      )}
    </SectionCard>
  );
}
