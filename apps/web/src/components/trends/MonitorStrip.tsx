"use client";

/**
 * Monitor health: the truth about whether trends are being collected.
 * Replaces the old "Live AI Monitoring" banner and stat cards, which claimed
 * everything was running even when every analysis run was failing.
 */

import { formatDistanceToNow } from "date-fns";
import { AlertTriangle, ChevronRight, Loader2, Play } from "lucide-react";
import type { TrendMonitor } from "@/lib/api/trends-api";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { keywordsOf, monitorHealth, monitorNote, nextRunUtc, type MonitorHealth } from "@/components/trends/trend-utils";

const HEALTH: Record<MonitorHealth, { dot: string; label: string }> = {
  ok: { dot: "bg-emerald-500", label: "Healthy" },
  failed: { dot: "bg-red-500", label: "Last run failed" },
  waiting: { dot: "bg-amber-500", label: "Waiting for first run" },
  paused: { dot: "bg-slate-400", label: "Paused" },
};

function runSummary(m: TrendMonitor): string {
  if (!m.last_run_at) return "Has not run yet";
  const when = formatDistanceToNow(new Date(m.last_run_at), { addSuffix: true });
  const read = m.last_run_items_analyzed ?? 0;
  const found = m.last_run_trends_persisted ?? 0;
  return `Ran ${when} · read ${read} article${read === 1 ? "" : "s"} · found ${found} trend${found === 1 ? "" : "s"}`;
}

export function MonitorStrip({
  monitors,
  runningId,
  onRun,
  onManage,
}: {
  monitors: TrendMonitor[];
  runningId: string | null;
  onRun: (m: TrendMonitor) => void;
  onManage: () => void;
}) {
  const next = nextRunUtc();
  const shown = monitors.slice(0, 4);

  return (
    <section aria-label="Monitors" className="rounded-xl border bg-card">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">Monitors</h2>
          <p className="text-xs text-muted-foreground">
            Next scheduled run {formatDistanceToNow(next, { addSuffix: true })} (
            {next.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, twice a day)
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={onManage}>
          Manage <ChevronRight />
        </Button>
      </div>

      <ul className="divide-y">
        {shown.map((m) => {
          const health = monitorHealth(m);
          const h = HEALTH[health];
          const kws = keywordsOf(m);
          const note = m.last_error && health !== "failed" ? monitorNote(m.last_error)?.text ?? null : null;
          return (
            <li key={m.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium">
                    <span className={cn("size-2 rounded-full", h.dot)} />
                    <span className="truncate">{m.name}</span>
                  </span>
                  <span className="text-xs text-muted-foreground">{h.label}</span>
                  {kws.slice(0, 3).map((k) => (
                    <span key={k} className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                      {k}
                    </span>
                  ))}
                  {kws.length > 3 && <span className="text-[11px] text-muted-foreground">+{kws.length - 3}</span>}
                </div>
                <p className="text-xs text-muted-foreground">{runSummary(m)}</p>
                {health === "failed" && (
                  <p className="flex items-start gap-1.5 text-xs text-red-600 dark:text-red-400">
                    <AlertTriangle className="mt-0.5 size-3 shrink-0" />
                    <span className="break-words [overflow-wrap:anywhere]">{m.last_error}</span>
                  </p>
                )}
                {note && <p className="text-xs text-muted-foreground">{note}</p>}
              </div>

              {m.enabled === 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  className="self-start sm:self-center"
                  onClick={() => onRun(m)}
                  disabled={runningId !== null}
                >
                  {runningId === m.id ? <Loader2 className="animate-spin" /> : <Play />}
                  Run now
                </Button>
              )}
            </li>
          );
        })}
      </ul>

      {monitors.length > shown.length && (
        <button
          type="button"
          onClick={onManage}
          className="w-full border-t px-4 py-2 text-left text-xs text-muted-foreground hover:bg-muted/40"
        >
          +{monitors.length - shown.length} more monitor{monitors.length - shown.length === 1 ? "" : "s"}
        </button>
      )}
    </section>
  );
}
