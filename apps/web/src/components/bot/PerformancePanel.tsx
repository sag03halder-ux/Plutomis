"use client";

/**
 * Bot > Performance: what the bot did per day, in plain counts. Tiles for the window, a daily table with small bars, and (workspace page)
 * the split by campaign. A rate below 20 items is marked "directional only". Counts come from the daily rollups of the server.
 */
import { useState } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useBotMetrics } from "@/hooks/useBotAutonomy";
import type { MetricsTotals } from "@/lib/api/bot-api";
import { compact, formatCount, performanceTiles, type Rate } from "@/lib/bot-autonomy";
import { Section } from "./BotBits";

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
const rateText = (r: Rate) => (r.percent ? `${r.percent}${r.directional ? ", directional only" : ""}` : "Not enough data");
const rateValue = (r: Rate) => r.percent ?? "None yet";

function Bar({ value, max }: { value: number; max: number }) {
  return (
    <span className="inline-flex w-full min-w-16 items-center gap-2">
      <span className="h-1.5 flex-1 rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${max > 0 ? Math.max(value > 0 ? 6 : 0, (value / max) * 100) : 0}%` }} /></span>
      <span className="w-8 text-right tabular-nums">{value}</span>
    </span>
  );
}

const COLUMNS: { key: keyof MetricsTotals; label: string }[] = [
  { key: "drafts", label: "Drafts" }, { key: "approved", label: "Approved" }, { key: "edited", label: "Edited" }, { key: "rejected", label: "Rejected" },
  { key: "auto_sent", label: "Sent by itself" }, { key: "handoffs", label: "Handoffs" }, { key: "stop_requests", label: "Stop requests" }, { key: "sampled_good", label: "Marked good" }, { key: "sampled_bad", label: "Marked bad" },
];

export function PerformancePanel({ campaignId }: { campaignId: string | null }) {
  const [days, setDays] = useState(14);
  const q = useBotMetrics(campaignId, days);
  if (q.isPending) return <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (q.isError || !q.data) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load the performance numbers</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">Try again.<Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button></AlertDescription>
      </Alert>
    );
  }
  const m = q.data;
  const t = performanceTiles(m.totals);
  const active = [...m.days].reverse();
  const max = (k: keyof MetricsTotals) => Math.max(0, ...m.days.map((d) => d[k]));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Days are UTC days. Today is still counting.</p>
        <ToggleGroup type="single" variant="outline" size="sm" value={String(days)} onValueChange={(v) => v && setDays(Number(v))} aria-label="Window">
          {[7, 14, 30].map((n) => <ToggleGroupItem key={n} value={String(n)}>{n} days</ToggleGroupItem>)}
        </ToggleGroup>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Replies sent" value={formatCount(t.sent)} sub={`${formatCount(m.totals.auto_sent)} by itself, ${formatCount(m.totals.approved + m.totals.edited)} by you`} />
        <Tile label="Sent by itself" value={rateValue(t.autoShare)} sub={rateText(t.autoShare)} />
        <Tile label="Edited before sending" value={rateValue(t.editRate)} sub={rateText(t.editRate)} />
        <Tile label="Marked bad" value={rateValue(t.badRate)} sub={`${rateText(t.badRate)}. ${m.totals.sampled_good + m.totals.sampled_bad} reviewed`} />
        <Tile label="Handed to you" value={formatCount(m.totals.handoffs)} sub={rateText(t.handoffRate) + " of turns"} />
        <Tile label="Stop requests" value={formatCount(t.stops)} />
        <Tile label="Failed safety checks" value={formatCount(t.auditFailures)} />
        <Tile label="Model tokens" value={compact(t.tokens)} />
      </div>

      <Section title="Per day" description="Newest first.">
        {m.totals.turns === 0 && m.totals.auto_sent === 0 && m.totals.approved === 0 ? (
          <p className="text-sm text-muted-foreground">No bot activity in this window yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  {COLUMNS.map((c) => <TableHead key={c.key} className="min-w-24">{c.label}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {active.map((d) => (
                  <TableRow key={d.day}>
                    <TableCell className="whitespace-nowrap font-medium">{new Date(`${d.day}T00:00:00Z`).toLocaleDateString([], { month: "short", day: "numeric", timeZone: "UTC" })}</TableCell>
                    {COLUMNS.map((c) => <TableCell key={c.key}><Bar value={d[c.key]} max={max(c.key)} /></TableCell>)}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Section>

      {!campaignId && m.by_campaign.length > 0 && (
        <Section title="By campaign">
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Campaign</TableHead>
                  {COLUMNS.map((c) => <TableHead key={c.key} className="text-right">{c.label}</TableHead>)}
                </TableRow>
              </TableHeader>
              <TableBody>
                {m.by_campaign.map((c) => (
                  <TableRow key={c.campaign_id}>
                    <TableCell className="max-w-56 truncate font-medium">{c.name}</TableCell>
                    {COLUMNS.map((col) => <TableCell key={col.key} className="text-right tabular-nums">{c[col.key]}</TableCell>)}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </Section>
      )}
    </div>
  );
}
