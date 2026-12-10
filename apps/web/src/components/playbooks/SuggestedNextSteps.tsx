"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { ListChecksIcon, Loader2Icon, ThumbsDownIcon, ThumbsUpIcon, WorkflowIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CountChip } from "@/components/ds";
import { useApproveInternalPlaybook, useMeetingPrompts, useMeetingResult, usePlaybookActions } from "@/hooks/usePlaybooks";
import { PlaybookActionCard } from "./PlaybookActionCard";

/**
 * "Suggested next steps" in the Meetings and notes area of a lead, person or deal: what the playbooks propose for this record, as the same cards meeting
 * note actions use, plus "How did it go?" for a held meeting nobody has said anything about. Renders nothing when there is nothing to show.
 */
export function SuggestedNextSteps({ leadId, personId, dealId, canWrite }: { leadId?: string | null; personId?: string | null; dealId?: string | null; canWrite: boolean }) {
  const q = usePlaybookActions({ status: "waiting", lead_id: leadId, person_id: leadId ? null : personId, deal_id: leadId || personId ? null : dealId, limit: 30 }, !!(leadId || personId || dealId));
  const prompts = useMeetingPrompts({ lead_id: leadId, person_id: personId });
  const result = useMeetingResult();
  const bulk = useApproveInternalPlaybook();
  const [all, setAll] = useState(false);
  const list = q.data?.actions ?? [];
  const asked = prompts.data?.prompts ?? [];
  if ((q.isPending && prompts.isPending) || (list.length === 0 && asked.length === 0) || (q.isError && asked.length === 0)) return null;
  const shown = all ? list : list.slice(0, 3);
  const safe = list.filter((a) => a.status === "proposed" && (a.kind === "create_task" || (a.kind === "crm_update" && (a.payload.op === "note" || a.payload.op === "field"))) && !a.flags.some((f) => f.severity === "check")).length;
  return (
    <section className="space-y-3 rounded-xl border border-primary/25 bg-primary/5 p-3" aria-label="Suggested next steps" data-testid="suggested-next-steps">
      <div className="flex flex-wrap items-center gap-2">
        <WorkflowIcon aria-hidden className="size-4 text-primary" />
        <h3 className="text-sm font-semibold">Suggested next steps</h3>
        {list.length > 0 && <CountChip>{q.data?.total ?? list.length}</CountChip>}
        <Button asChild variant="ghost" size="sm" className="ml-auto h-7 px-2"><Link to="/settings?tab=playbooks&view=inbox">Open the inbox</Link></Button>
      </div>
      {asked.map((p) => (
        <div key={p.booking_id} className="flex flex-wrap items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm" data-testid="how-did-it-go">
          <span className="min-w-0 flex-1 basis-48">How did the meeting with {p.attendee_name} go? Your playbooks use the answer.</span>
          <Button size="sm" variant="outline" className="h-8" disabled={!canWrite || result.isPending} onClick={() => result.mutate({ bookingId: p.booking_id, result: "went_well" })}><ThumbsUpIcon /> Went well</Button>
          <Button size="sm" variant="outline" className="h-8" disabled={!canWrite || result.isPending} onClick={() => result.mutate({ bookingId: p.booking_id, result: "not_now" })}><ThumbsDownIcon /> Not now</Button>
        </div>
      ))}
      {list.length > 0 && (
        <>
          {canWrite && safe > 1 && (
            <Button variant="outline" size="sm" disabled={bulk.isPending} onClick={() => bulk.mutate({ lead_id: leadId ?? undefined, person_id: leadId ? undefined : personId ?? undefined, deal_id: leadId || personId ? undefined : dealId ?? undefined })}>
              {bulk.isPending ? <Loader2Icon className="animate-spin" /> : <ListChecksIcon />} Approve all safe ones ({safe})
            </Button>
          )}
          <ul className="space-y-3">{shown.map((a) => <PlaybookActionCard key={a.id} a={a} canWrite={canWrite} />)}</ul>
          {list.length > 3 && <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${list.length}`}</Button>}
        </>
      )}
    </section>
  );
}
