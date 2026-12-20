"use client";

/**
 * The trend charts of the AI quality view, in the conventions of the funnel trend: one measure at a time, one line in the primary colour, tokens only, the
 * numbers in a table behind a toggle, and the sample rules: a week with under 5 events has no point, under 20 the dot is hollow (directional).
 */
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis, YAxis } from "recharts";
import { LineChart as LineChartIcon, Table2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CostDay, RateBlock } from "@/lib/api/learning-api";

const H = 220;
const axis = { fill: "hsl(var(--muted-foreground))", fontSize: 12 };
const weekLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
const dayLabel = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

interface Datum { name: string; week: string; rate: number | null; numerator: number; denominator: number; directional: boolean }

function Dot({ cx, cy, payload }: any) {
  const d = payload as Datum;
  if (d.rate === null || cx === undefined || cy === undefined) return <g />;
  return (
    <g>
      <circle cx={cx} cy={cy} r={6} fill="hsl(var(--background))" />
      <circle cx={cx} cy={cy} r={4} fill={d.directional ? "hsl(var(--background))" : "hsl(var(--primary))"} stroke="hsl(var(--primary))" strokeWidth={2} />
    </g>
  );
}
function Tip({ active, payload, label }: any) {
  if (!active || !payload?.length) return null;
  const d = payload[0].payload as Datum;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-md">
      <p className="font-medium">Week of {weekLabel(d.week)}</p>
      <p className="mt-1 tabular-nums">{label}: <span className="font-medium">{d.rate === null ? "not enough events" : `${d.rate}%`}</span> ({d.numerator} of {d.denominator})</p>
      {d.directional && d.rate !== null && <p className="text-muted-foreground">Directional: under 20 events</p>}
    </div>
  );
}

export function RateTrend({ block, label, goodWhen }: { block: RateBlock; label: string; goodWhen?: "high" | "low" }) {
  const [table, setTable] = useState(false);
  const data: Datum[] = useMemo(() => block.points.map((p) => ({ name: weekLabel(p.week), week: p.week, rate: p.rate === null ? null : Math.round(p.rate * 1000) / 10, numerator: p.numerator, denominator: p.denominator, directional: p.directional })), [block.points]);
  const any = data.some((d) => d.denominator > 0);
  return (
    <div className="space-y-2" data-testid="rate-trend">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{label} by week{goodWhen ? <span className="ml-2 text-xs font-normal text-muted-foreground">{goodWhen === "low" ? "Lower is better" : "Higher is better"}</span> : null}</p>
        {block.enough_data && <Button variant="outline" size="sm" className="h-8" onClick={() => setTable((v) => !v)} aria-pressed={table}>{table ? <LineChartIcon /> : <Table2 />}{table ? "Show chart" : "Show table"}</Button>}
      </div>
      {!block.enough_data || !any ? (
        <p className="rounded-md border border-dashed py-8 text-center text-sm text-muted-foreground">{block.note ?? "Not enough data yet."}</p>
      ) : table ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Week of</TableHead><TableHead className="text-right">Events</TableHead><TableHead>{label}</TableHead><TableHead>Notes</TableHead></TableRow></TableHeader>
            <TableBody>
              {data.map((d) => (
                <TableRow key={d.week}>
                  <TableCell className="whitespace-nowrap font-medium">{weekLabel(d.week)}</TableCell>
                  <TableCell className="text-right tabular-nums">{d.denominator}</TableCell>
                  <TableCell className="tabular-nums">{d.denominator === 0 ? "-" : d.rate === null ? `not enough events (${d.numerator} of ${d.denominator})` : `${d.rate}% (${d.numerator} of ${d.denominator})`}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">{d.denominator > 0 && d.directional ? "directional" : "-"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <div style={{ height: H }} role="img" aria-label={`${label} by week. Use Show table for the numbers.`}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 12, right: 24, bottom: 4, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tick={axis} interval="preserveStartEnd" minTickGap={24} />
              <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v) => `${v}%`} width={40} tickLine={false} axisLine={false} tick={axis} />
              <ChartTooltip cursor={{ stroke: "hsl(var(--border))" }} content={<Tip label={label} />} />
              <Line type="linear" dataKey="rate" stroke="hsl(var(--primary))" strokeWidth={2} strokeLinejoin="round" dot={<Dot />} activeDot={false} connectNulls={false} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
      {block.enough_data && any && !table && <p className="text-xs text-muted-foreground">A hollow dot means under 20 events that week. A week with under 5 events has no point.</p>}
    </div>
  );
}

export function ScoreTrend({ points }: { points: { at: string | null; score: number; basis: string }[] }) {
  const [table, setTable] = useState(false);
  const data = points.map((p, i) => ({ name: p.at ? dayLabel(p.at) : `#${i + 1}`, score: p.score, basis: p.basis }));
  return (
    <div className="space-y-2" data-testid="score-trend">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">SOP health score by check</p>
        <Button variant="outline" size="sm" className="h-8" onClick={() => setTable((v) => !v)} aria-pressed={table}>{table ? <LineChartIcon /> : <Table2 />}{table ? "Show chart" : "Show table"}</Button>
      </div>
      {table ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Checked</TableHead><TableHead className="text-right">Score</TableHead><TableHead>Covered</TableHead></TableRow></TableHeader>
            <TableBody>{data.map((d, i) => <TableRow key={i}><TableCell className="font-medium">{d.name}</TableCell><TableCell className="text-right tabular-nums">{d.score}</TableCell><TableCell className="text-xs text-muted-foreground">{d.basis === "complete" ? "All checks" : "Deterministic checks only"}</TableCell></TableRow>)}</TableBody>
          </Table>
        </div>
      ) : (
        <div style={{ height: H }} role="img" aria-label="SOP health score by check. Use Show table for the numbers.">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 12, right: 24, bottom: 4, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tick={axis} interval="preserveStartEnd" minTickGap={24} />
              <YAxis domain={[0, 100]} ticks={[0, 50, 100]} width={32} tickLine={false} axisLine={false} tick={axis} />
              <ChartTooltip cursor={{ stroke: "hsl(var(--border))" }} formatter={(v: number) => [`${v} of 100`, "Score"]} />
              <Line type="linear" dataKey="score" stroke="hsl(var(--primary))" strokeWidth={2} dot={{ r: 4, fill: "hsl(var(--primary))", stroke: "hsl(var(--background))", strokeWidth: 2 }} isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

export function CostTrend({ series }: { series: CostDay[] }) {
  const [table, setTable] = useState(false);
  const data = series.map((s) => ({ ...s, name: dayLabel(s.day), calls: s.bot_calls + s.brain_calls + s.copilot_calls }));
  return (
    <div className="space-y-2" data-testid="cost-trend">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">Model calls per day</p>
        <Button variant="outline" size="sm" className="h-8" onClick={() => setTable((v) => !v)} aria-pressed={table}>{table ? <LineChartIcon /> : <Table2 />}{table ? "Show chart" : "Show table"}</Button>
      </div>
      {table ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>Day</TableHead><TableHead className="text-right">Reply bot</TableHead><TableHead className="text-right">Brain</TableHead><TableHead className="text-right">Pluto</TableHead><TableHead className="text-right">Tokens</TableHead></TableRow></TableHeader>
            <TableBody>{data.map((d) => <TableRow key={d.day}><TableCell className="font-medium">{d.name}</TableCell><TableCell className="text-right tabular-nums">{d.bot_calls}</TableCell><TableCell className="text-right tabular-nums">{d.brain_calls}</TableCell><TableCell className="text-right tabular-nums">{d.copilot_calls}</TableCell><TableCell className="text-right tabular-nums">{d.tokens.toLocaleString()}</TableCell></TableRow>)}</TableBody>
          </Table>
        </div>
      ) : (
        <div style={{ height: H }} role="img" aria-label="Model calls per day, all parts together. Use Show table for the split.">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} margin={{ top: 12, right: 24, bottom: 4, left: 0 }}>
              <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
              <XAxis dataKey="name" tickLine={false} axisLine={false} tick={axis} interval="preserveStartEnd" minTickGap={24} />
              <YAxis allowDecimals={false} width={36} tickLine={false} axisLine={false} tick={axis} />
              <ChartTooltip cursor={{ fill: "hsl(var(--muted))" }} formatter={(v: number) => [v, "Calls"]} />
              <Bar dataKey="calls" fill="hsl(var(--primary))" radius={[3, 3, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
