"use client";

import { Link } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, StatusBadge, type Tone } from "@/components/ds";
import { usePlaybookRuns } from "@/hooks/usePlaybooks";
import type { Run } from "@/lib/api/playbooks-api";
import { relTime } from "./format";

const STATUS: Record<Run["status"], { tone: Tone; label: string }> = {
  pending: { tone: "info", label: "Starting" }, scheduled: { tone: "info", label: "Waiting for its time" }, active: { tone: "warning", label: "Waiting for you" },
  done: { tone: "success", label: "Done" }, skipped: { tone: "neutral", label: "Held back" }, failed: { tone: "danger", label: "Failed" },
};

/** Every time a rule matched: what happened, and why nothing was proposed when a limit held it back. */
export function RunHistory({ playbookId }: { playbookId: string }) {
  const q = usePlaybookRuns(playbookId);
  if (q.isPending) return <div className="space-y-2"><Skeleton className="h-12 w-full" /><Skeleton className="h-12 w-full" /></div>;
  if (q.isError) return <EmptyState variant="error" title="The history could not be loaded" action={{ label: "Try again", onClick: () => void q.refetch() }} />;
  const runs = q.data.runs;
  if (runs.length === 0) return <EmptyState title="Nothing has run yet" description="When something this playbook listens for happens, it shows here with what it proposed. You can try it first with Test with a recent lead." />;
  return (
    <ul className="divide-y rounded-lg border" data-testid="run-history">
      {runs.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
          <div className="min-w-0 flex-1 basis-56">
            <p className="font-medium">{r.rule_title ?? "A rule that was removed"}</p>
            <p className="text-xs text-muted-foreground">{r.trigger_label}{r.subject ? ` · ${r.subject}` : ""}</p>
          </div>
          <StatusBadge tone={STATUS[r.status].tone}>{STATUS[r.status].label}</StatusBadge>
          <p className="min-w-0 basis-56 text-xs text-muted-foreground sm:flex-1">
            {r.reason_text ?? (r.actions > 0 ? `${r.actions} step${r.actions === 1 ? "" : "s"} proposed${r.executed ? `, ${r.executed} done` : ""}${r.waiting ? `, ${r.waiting} waiting` : ""}` : r.status === "scheduled" ? `Due ${relTime(r.due_at)}` : "")}
            {r.waiting > 0 && <> <Link className="underline underline-offset-2" to="/settings?tab=playbooks&view=inbox">Open the inbox</Link></>}
          </p>
          <time className="shrink-0 text-xs tabular-nums text-muted-foreground" dateTime={r.created_at ?? undefined}>{relTime(r.created_at)}</time>
        </li>
      ))}
    </ul>
  );
}
