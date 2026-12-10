"use client";

import { useState } from "react";
import { ListChecksIcon, Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip, EmptyState } from "@/components/ds";
import { useApproveInternalPlaybook, usePlaybookActions } from "@/hooks/usePlaybooks";
import type { PlaybookAction } from "@/lib/api/playbooks-api";
import { PlaybookActionCard } from "./PlaybookActionCard";

const safe = (a: PlaybookAction) => a.status === "proposed" && (a.kind === "create_task" || (a.kind === "crm_update" && (a.payload.op === "note" || a.payload.op === "field"))) && !a.flags.some((f) => f.severity === "check");

/**
 * The inbox of everything playbooks propose: each step is a card you approve, edit or skip. "Approve all safe ones" only takes tasks and CRM notes or
 * fields with nothing to check. Messages, quotes, meetings, stage moves and SOP changes are always one by one.
 */
export function InboxView({ canApprove }: { canApprove: boolean }) {
  const [show, setShow] = useState<"waiting" | "done">("waiting");
  const q = usePlaybookActions({ status: show, limit: 100 });
  const bulk = useApproveInternalPlaybook();
  const list = q.data?.actions ?? [];
  const safeCount = list.filter(safe).length;
  return (
    <section className="space-y-4" aria-label="Suggested next steps" data-testid="playbook-inbox">
      <div className="flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Show" className="flex gap-1 rounded-lg border p-0.5">
          {([["waiting", "Waiting for you"], ["done", "Done and skipped"]] as const).map(([k, label]) => (
            <button key={k} role="tab" type="button" aria-selected={show === k} onClick={() => setShow(k)} className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${show === k ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {label}{k === "waiting" && show === "waiting" && q.data ? <span className="ml-1.5"><CountChip>{q.data.total}</CountChip></span> : null}
            </button>
          ))}
        </div>
        {canApprove && show === "waiting" && safeCount > 1 && (
          <Button variant="outline" size="sm" className="ml-auto" disabled={bulk.isPending} onClick={() => bulk.mutate({})} data-testid="approve-safe">{bulk.isPending ? <Loader2Icon className="animate-spin" /> : <ListChecksIcon />} Approve all safe ones ({safeCount})</Button>
        )}
      </div>
      {q.isPending ? (
        <div className="space-y-3"><Skeleton className="h-28 w-full" /><Skeleton className="h-28 w-full" /></div>
      ) : q.isError ? (
        <EmptyState variant="error" title="The suggestions could not be loaded" action={{ label: "Try again", onClick: () => void q.refetch() }} />
      ) : list.length === 0 ? (
        show === "waiting" ? (
          <EmptyState title="Nothing is waiting for you" description="When something your playbooks listen for happens, the steps they propose show here for you to approve, edit or skip." secondary={{ label: "See your playbooks", href: "/settings?tab=playbooks" }} />
        ) : <EmptyState title="Nothing decided yet" description="Steps you approved or skipped show here, with Undo for the ones that can be undone." />
      ) : (
        <ul className="space-y-3" data-testid="inbox-list">{list.map((a) => <PlaybookActionCard key={a.id} a={a} canWrite={canApprove} showSubject />)}</ul>
      )}
    </section>
  );
}
