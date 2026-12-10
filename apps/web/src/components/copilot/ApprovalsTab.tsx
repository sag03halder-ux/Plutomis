"use client";

/**
 * The approval inbox: everything that waits for a person, in one place, with counts and deep links. Bulk approve covers INTERNAL items only (tasks,
 * CRM notes and memories): messages, quotes, bookings, profile and bot changes always need their own yes on their own screen.
 */

import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Bot, Brain, CalendarCheck, CheckCheck, ClipboardList, ListChecks, Loader2, MessageSquareWarning, ShieldCheck, Workflow } from "lucide-react";
import { copilotApi, type ApprovalGroup } from "@/lib/api/copilot-api";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useCopilot } from "./CopilotProvider";
import { useQueryClient } from "@tanstack/react-query";

const ICON: Record<ApprovalGroup["key"], typeof Bot> = {
  plans: ListChecks, confirmations: ShieldCheck, memories: Brain, meeting_actions: CalendarCheck, playbook_actions: Workflow, bot_drafts: Bot, bot_handoffs: MessageSquareWarning,
};

export function ApprovalsTab({ onNavigate }: { onNavigate?: () => void }) {
  const { approvals, approvalsLoading, refreshApprovals, name } = useCopilot();
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const bulk = useMutation({
    mutationFn: () => copilotApi.bulkApprove(),
    onSuccess: (r) => {
      qc.setQueryData(["copilot", workspaceId, "approvals"], r.approvals);
      const n = r.approved.memories + r.approved.meeting_actions + (r.approved.playbook_actions ?? 0);
      if (n > 0) toast.success(`Approved ${n} internal item${n === 1 ? "" : "s"}`, { description: "Tasks, CRM notes and memories. Everything else still waits for you." });
      else toast.info("Nothing was safe to approve in bulk");
      if (r.failed.length) toast.warning(`${r.failed.length} could not be approved`, { description: r.failed[0]?.error });
      refreshApprovals();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "That did not work"),
  });

  if (approvalsLoading && !approvals) {
    return <div className="space-y-3 p-4" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>;
  }
  if (approvals?.read_only) {
    return <div className="p-6 text-center text-sm text-muted-foreground">Viewers cannot approve anything. People with edit access see what is waiting here.</div>;
  }
  if (!approvals || approvals.total === 0) {
    return (
      <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
        <span className="flex size-10 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"><CheckCheck className="size-5" /></span>
        <p className="text-sm font-medium">Nothing is waiting for you</p>
        <p className="max-w-xs text-xs text-muted-foreground">Plans, changes {name} prepares, next actions from meetings and reply bot drafts show up here when they need a yes.</p>
      </div>
    );
  }
  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm"><span className="font-semibold tabular-nums">{approvals.total}</span> waiting for you</p>
        {approvals.bulk_approvable > 0 && (
          <Button size="sm" variant="outline" disabled={bulk.isPending} onClick={() => bulk.mutate()} title="Tasks, CRM notes and memories only">
            {bulk.isPending ? <Loader2 className="animate-spin" /> : <CheckCheck />} Approve {approvals.bulk_approvable} internal
          </Button>
        )}
      </div>
      {approvals.bulk_approvable > 0 && <p className="-mt-2 text-xs text-muted-foreground">Bulk approve only covers tasks, CRM notes and memories. Messages, quotes, bookings and settings changes always need their own yes.</p>}
      <ul className="space-y-3">
        {approvals.groups.map((g) => {
          const Icon = ICON[g.key] ?? ClipboardList;
          return (
            <li key={g.key} className="overflow-hidden rounded-xl border bg-card" data-testid={`approvals-${g.key}`}>
              <Link to={g.href} onClick={onNavigate} className="flex items-center gap-2 border-b px-4 py-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50">
                <Icon className="size-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{g.label}</span>
                <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">{g.count}</span>
                <ArrowRight className="size-3" />
              </Link>
              {g.items.length > 0 ? (
                <ul className="divide-y">
                  {g.items.map((it) => (
                    <li key={it.id}>
                      <Link to={it.href} onClick={onNavigate} className="flex items-start gap-2 px-4 py-2.5 text-sm transition-colors hover:bg-muted/50">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{it.title}</span>
                          {it.summary && <span className="block truncate text-xs text-muted-foreground">{it.summary}</span>}
                        </span>
                        {it.internal && <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">internal</span>}
                      </Link>
                    </li>
                  ))}
                  {g.count > g.items.length && <li className="px-4 py-2 text-xs text-muted-foreground">and {g.count - g.items.length} more</li>}
                </ul>
              ) : (
                <p className="px-4 py-2.5 text-xs text-muted-foreground">Open the review page to go through them one by one.</p>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
