"use client";

/**
 * The trend of one conversion across cohorts. Each point is a cohort: the leads contacted (or added) that day, week or month in the
 * viewer's time zone, and how many of them got to the chosen step. One metric at a time, one axis, one line in the primary colour.
 * The sample rules of the whole funnel apply to every point: under 5 leads no point is drawn (the table has the counts), under 20
 * the dot is hollow (directional), and a cohort that is still maturing has a grey dot. A table view has every number.
 */
import { useMemo, useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { Table2, LineChart as LineChartIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { FunnelResult, FunnelStage, TrendBucket, TrendPoint } from "@/lib/api/funnel-api";
import { describeRate, STAGE_LABELS, TREND_BUCKETS } from "@/lib/funnel";

interface Props {
  result: FunnelResult;
  bucket: TrendBucket;
  onBucketChange: (b: TrendBucket) => void;
  fetching?: boolean;
}

const CHART_H = 240;

function labelOf(iso: string, bucket: TrendBucket): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toLocaleDateString(undefined, bucket === "month" ? { month: "short", year: "2-digit", timeZone: "UTC" } : { month: "short", day: "numeric", timeZone: "UTC" });
}
const rangeOf = (p: TrendPoint, bucket: TrendBucket, tz: string) => {
  if (bucket === "day") return labelOf(p.label, bucket);
  const last = new Date(new Date(p.end_utc).getTime() - 1);
  const end = last.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: tz });
  return `${labelOf(p.label, bucket)} to ${end}`;
};

interface Datum {
  point: TrendPoint;
  name: string;
  rate: number | null;
  numerator: number;
  denominator: number;
  directional: boolean;
}

function Dot({ cx, cy, payload }: any) {
  const d = payload as Datum;
  if (d.rate === null || cx === undefined || cy === undefined) return <g />;
  const maturing = d.point.maturing;
  // a 2px ring in the surface colour keeps the dot readable where it meets the line; hollow = directional; grey = still maturing
  return (
    <g>
      <circle cx={cx} cy={cy} r={6} fill="hsl(var(--background))" />
      <circle cx={cx} cy={cy} r={4} fill={d.directional || maturing ? "hsl(var(--background))" : "hsl(var(--primary))"} stroke={maturing ? "hsl(var(--muted-foreground))" : "hsl(var(--primary))"} strokeWidth={2} />
    </g>
  );
}

function TrendTooltip({ active, payload, bucket, tz, metricLabel }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload as Datum;
  const r = describeRate({ numerator: d.numerator, denominator: d.denominator, rate: d.rate === null ? null : d.rate / 100, directional: d.directional, counts_only: d.rate === null });
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">{rangeOf(d.point, bucket, tz)}</p>
      <p className="mt-1 tabular-nums">
        {metricLabel}: <span className="font-medium">{r.percent ?? "not enough leads"}</span> ({r.counts})
      </p>
      <p className="tabular-nums text-muted-foreground">Cohort: {d.point.leads.toLocaleString()} leads</p>
      {d.directional && d.rate !== null && <p className="text-muted-foreground">Directional: under 20 leads</p>}
      {d.point.maturing && <p className="text-muted-foreground">Still maturing: later steps are still happening</p>}
      {d.point.partial && <p className="text-muted-foreground">Part of a {bucket}: the period starts or ends inside it</p>}
    </div>
  );
}

export function FunnelTrend({ result, bucket, onBucketChange, fetching }: Props) {
  const trend = result.trend;
  const options = useMemo(() => result.stages.filter((s): s is FunnelStage => s.tracked && !!s.parent), [result.stages]);
  const [metric, setMetric] = useState("accepted");
  const [asTable, setAsTable] = useState(false);
  const stage = options.find((o) => o.key === metric) ?? options[0];
  const tz = result.meta.tz;
  const data: Datum[] = useMemo(
    () =>
      (trend?.points ?? []).map((p) => {
        const step = stage ? p.stages[stage.key]?.step ?? null : null;
        return {
          point: p,
          name: labelOf(p.label, bucket),
          rate: step && step.rate !== null ? Math.round(step.rate * 1000) / 10 : null,
          numerator: step?.numerator ?? 0,
          denominator: step?.denominator ?? 0,
          directional: step?.directional ?? true,
        };
      }),
    [trend, stage, bucket],
  );
  const cohort = data.reduce((n, d) => n + d.point.leads, 0);
  const metricLabel = stage ? `${stage.label} rate` : "Rate";
  const lastIdx = data.reduce((acc, d, i) => (d.rate !== null ? i : acc), -1);

  return (
    <section className="space-y-3 rounded-xl border bg-card p-4" aria-label="Trend" data-testid="funnel-trend">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">Trend</h2>
          <p className="text-xs text-muted-foreground">
            {stage ? `How many leads that reached ${stage.parent ? (STAGE_LABELS[stage.parent] ?? stage.parent).toLowerCase() : "the step before"} got to ${stage.label.toLowerCase()}` : "Conversion by cohort"}, cohort by cohort
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={stage?.key ?? ""} onValueChange={setMetric}>
            <SelectTrigger className="h-9 w-[210px] text-sm" aria-label="Conversion to chart"><SelectValue /></SelectTrigger>
            <SelectContent>{options.map((o) => <SelectItem key={o.key} value={o.key}>{o.label} rate</SelectItem>)}</SelectContent>
          </Select>
          <ToggleGroup type="single" value={bucket} onValueChange={(v) => v && onBucketChange(v as TrendBucket)} variant="outline" size="sm" aria-label="Cohort size">
            {TREND_BUCKETS.map((b) => <ToggleGroupItem key={b.value} value={b.value} className="h-9 px-3 text-sm">{b.label}</ToggleGroupItem>)}
          </ToggleGroup>
          <Button variant="outline" size="sm" className="h-9" onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
            {asTable ? <LineChartIcon /> : <Table2 />}
            {asTable ? "Show chart" : "Show table"}
          </Button>
        </div>
      </div>

      {!trend || cohort === 0 ? (
        <p className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">
          No leads were {result.meta.anchor === "added_in_period" ? "added" : "contacted"} between {trend ? labelOf(trend.from, "day") : "these dates"} and {trend ? labelOf(trend.to, "day") : ""}, so there is nothing to chart.
        </p>
      ) : asTable ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Cohort</TableHead>
                <TableHead className="text-right">Leads</TableHead>
                <TableHead>{metricLabel}</TableHead>
                <TableHead>Notes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.map((d) => {
                const r = describeRate({ numerator: d.numerator, denominator: d.denominator, rate: d.rate === null ? null : d.rate / 100, directional: d.directional, counts_only: d.rate === null });
                return (
                  <TableRow key={d.point.label}>
                    <TableCell className="whitespace-nowrap font-medium">{rangeOf(d.point, bucket, tz)}</TableCell>
                    <TableCell className="text-right tabular-nums">{d.point.leads.toLocaleString()}</TableCell>
                    <TableCell className="tabular-nums">{d.denominator === 0 ? "-" : `${r.percent ?? "not enough leads"} (${r.counts})`}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {[d.point.maturing && "maturing", d.directional && d.denominator > 0 && "directional", d.point.partial && "partial"].filter(Boolean).join(", ") || "-"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div className={fetching ? "opacity-60 transition-opacity" : "transition-opacity"} style={{ height: CHART_H }} role="img" aria-label={`${metricLabel} by cohort. Use Show table for the numbers.`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 16, right: 48, bottom: 4, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeWidth={1} />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }} interval="preserveStartEnd" minTickGap={24} />
              <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} width={40} tickLine={false} axisLine={false} tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }} />
              <ChartTooltip cursor={{ stroke: "hsl(var(--border))" }} content={<TrendTooltip bucket={bucket} tz={tz} metricLabel={metricLabel} />} />
              <Line
                type="linear"
                dataKey="rate"
                stroke="hsl(var(--primary))"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                connectNulls={false}
                dot={<Dot />}
                activeDot={{ r: 5, stroke: "hsl(var(--background))", strokeWidth: 2, fill: "hsl(var(--primary))" }}
                isAnimationActive={false}
                label={(p: any) =>
                  p.index === lastIdx ? (
                    <text key="end" x={p.x + 10} y={p.y + 4} fontSize={12} fontWeight={600} fill="hsl(var(--foreground))">{Math.round(p.value)}%</text>
                  ) : (
                    <g key={p.index} />
                  )
                }
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Each point is a cohort: the leads {result.meta.anchor === "added_in_period" ? "added" : "contacted"} in that {bucket}, in your time zone ({tz}). A hollow dot has fewer than 20 leads (directional),
        a grey one is a cohort younger than 14 days that is still maturing, and under 5 leads no dot is drawn. The table has every count.
      </p>
    </section>
  );
}
