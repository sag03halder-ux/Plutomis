"use client";

/** The breakdown of a funnel by campaign, lead sheet or LinkedIn account: a table on desktop, one card per row on a phone. */
import { Link } from "react-router-dom";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FunnelBreakdownRow, FunnelRate } from "@/lib/api/funnel-api";
import { describeRate, drillUrl, EVENT_STAGE_KEYS, STAGE_LABELS, type FunnelDrill } from "@/lib/funnel";
import { cn } from "@/lib/utils";

const BASE_COLUMNS = ["accepted", "first_message", "replied"];
type Ctx = Omit<FunnelDrill, "stage" | "state" | "campaign" | "sheet">;
const n = (v: number) => v.toLocaleString();

function Cell({ reached, step, href }: { reached: number; step: FunnelRate | null; href: string | null }) {
  const r = describeRate(step);
  const count = href ? (
    <Link to={href} className="rounded font-medium tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{n(reached)}</Link>
  ) : (
    <span className="font-medium tabular-nums">{n(reached)}</span>
  );
  return (
    <div className="text-sm">
      {count}
      {step && (
        <div className={cn("text-xs tabular-nums text-muted-foreground")}>
          {r.counts}
          {r.percent ? `, ${r.percent}` : ""}
          {r.directional && r.percent ? " (directional)" : ""}
        </div>
      )}
    </div>
  );
}

export function FunnelBreakdown({ dimension, rows, truncated, ctx, columns, linkFor }: {
  dimension: "campaign" | "lead_sheet" | "account" | "actor";
  rows: FunnelBreakdownRow[];
  truncated: boolean;
  ctx?: Ctx;
  /** Saved funnels: the steps to show as columns (their keys are in the rows) instead of the built-in stages. */
  columns?: Array<{ key: string; label: string }>;
  /** Saved funnels: the Outreach link of a cell (the row's campaign or lead sheet and one step). */
  linkFor?: (row: { id: string; kind: "campaign" | "lead_sheet" }, stageKey: string) => string;
}) {
  const noun = dimension === "campaign" ? "Campaign" : dimension === "lead_sheet" ? "Lead sheet" : dimension === "actor" ? "Handled by" : "LinkedIn account";
  // the bot, meeting and deal columns appear when the workspace tracks them (their keys are in the rows)
  const COLUMNS = columns ? columns.map((c) => c.key).filter((k) => rows.some((r) => r.stages[k])) : [...BASE_COLUMNS, ...EVENT_STAGE_KEYS.filter((k) => rows.some((r) => r.stages[k]))];
  const nameOf = (k: string) => columns?.find((c) => c.key === k)?.label ?? STAGE_LABELS[k] ?? k;
  const link = (row: FunnelBreakdownRow, stage: string): string | null => {
    if (!row.id || dimension === "account" || dimension === "actor") return null;
    if (linkFor) return stage === "added" ? null : linkFor({ id: row.id, kind: dimension === "campaign" ? "campaign" : "lead_sheet" }, stage);
    return drillUrl({ ...(ctx ?? {}), ...(dimension === "campaign" ? { campaign: row.id } : { sheet: row.id }), stage, state: "reached" });
  };
  if (rows.length === 0) return <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No leads to break down yet.</p>;
  return (
    <div className="space-y-2">
      <div className="hidden rounded-xl border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{noun}</TableHead>
              <TableHead className="text-right">Leads</TableHead>
              {COLUMNS.map((c) => <TableHead key={c}>{nameOf(c)}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id ?? row.label}>
                <TableCell className="max-w-[16rem] truncate font-medium" title={row.label}>{row.label}</TableCell>
                <TableCell className="text-right">
                  {link(row, "added") ? (
                    <Link to={link(row, "added")!} className="rounded font-medium tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{n(row.leads)}</Link>
                  ) : (
                    <span className="font-medium tabular-nums">{n(row.leads)}</span>
                  )}
                </TableCell>
                {COLUMNS.map((c) => (
                  <TableCell key={c}><Cell reached={row.stages[c]?.reached ?? 0} step={row.stages[c]?.step ?? null} href={link(row, c)} /></TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="space-y-2 md:hidden">
        {rows.map((row) => (
          <li key={row.id ?? row.label} className="rounded-xl border bg-card p-3">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-sm font-medium">{row.label}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{n(row.leads)} leads</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-2">
              {COLUMNS.map((c) => (
                <div key={c}>
                  <dt className="text-xs text-muted-foreground">{nameOf(c)}</dt>
                  <dd><Cell reached={row.stages[c]?.reached ?? 0} step={row.stages[c]?.step ?? null} href={link(row, c)} /></dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Each cell shows the leads that reached the step and, under it, how many of the leads that reached the step before did. Small samples are marked directional.
        {dimension === "account" || dimension === "actor" ? " This breakdown does not open a list." : ""}
        {dimension === "actor" ? " Bot-assisted means the bot sent a message to the lead or booked its meeting." : ""}
        {truncated ? " Smaller rows are grouped under Other." : ""}
      </p>
    </div>
  );
}
