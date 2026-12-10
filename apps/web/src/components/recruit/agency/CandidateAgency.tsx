/** The agency part of a candidate's side panel: who owns them in the talent pool, what the client said on each shortlist, and the placement. */
import { useState } from "react";
import { HandCoins } from "lucide-react";
import { StatusBadge } from "@/components/ds";
import { formatDay, timeAgo } from "@/components/crm/crm-format";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { Job } from "@/lib/api/recruit-api";
import { FEEDBACK_LABEL, FEEDBACK_TONE, INVOICE_LABEL, INVOICE_TONE, amountText } from "@/lib/recruit-agency";
import { OwnerNotice } from "./AgencyBits";
import { PlacementDialog } from "./PlacementDialog";
import { ContactDetails } from "./ContactDetails";
import { useCandidateAgency, useMemberNames, useReassignPerson } from "./agency-hooks";

export function CandidateAgency({ candidate, job, canWrite }: { candidate: { id: string; name: string }; job: Job; canWrite: boolean }) {
  const q = useCandidateAgency(candidate.id, true);
  const reassign = useReassignPerson();
  const { me } = useMemberNames();
  const { isAdmin } = useWorkspaceRole();
  const [placing, setPlacing] = useState(false);
  if (q.isLoading) return <div className="space-y-2 border-t px-6 py-4" aria-busy="true" aria-label="Loading agency details"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-10 w-full" /></div>;
  if (!q.data) return null;
  const { person, shortlists, placement } = q.data;
  const canOwn = canWrite && !!person && (isAdmin || !person.owner_id || person.owner_id === me);
  return (
    <>
      {person && (person.owner_id !== me || canOwn) && (
        <section className="space-y-2 border-t px-6 py-4" data-testid="candidate-owner">
          <h3 className="text-sm font-semibold">Talent pool</h3>
          <OwnerNotice what="this candidate" ownerId={person.owner_id} touchedAt={person.last_touched_at} canReassign={canOwn} busy={reassign.isPending} onReassign={(to) => reassign.mutate({ id: person.id, owner: to })} />
          {person.jobs.length > 1 && <p className="text-xs text-muted-foreground">In {person.jobs.length} jobs across the agency.</p>}
        </section>
      )}
      <ContactDetails owner={{ kind: "candidates", id: candidate.id }} />
      <section className="space-y-2 border-t px-6 py-4">
        <h3 className="text-sm font-semibold">With the client</h3>
        {!shortlists.length ? <p className="text-sm text-muted-foreground">Not on a shortlist yet. Add them from the Shortlists tab.</p> : (
          <ul className="space-y-2 text-sm">
            {shortlists.map((s) => (
              <li key={s.shortlist_id} className="rounded-md border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{s.title}</span>{s.feedback ? <StatusBadge tone={FEEDBACK_TONE[s.feedback]}>{FEEDBACK_LABEL[s.feedback]}</StatusBadge> : <span className="text-xs text-muted-foreground">No answer yet</span>}</div>
                {s.comment && <p className="mt-1 text-muted-foreground">"{s.comment}"</p>}
                {s.at && <p className="text-xs text-muted-foreground">{timeAgo(s.at)}</p>}
                {s.name_requested && <p className="mt-1 text-xs font-medium">The client asked for their name.</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-2 border-t px-6 py-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Placement</h3>
          {canWrite && <Button size="sm" variant={placement ? "ghost" : "outline"} onClick={() => setPlacing(true)} className="max-sm:h-11"><HandCoins aria-hidden /> {placement ? "Edit" : "Record placement"}</Button>}
        </div>
        {placement ? (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Starts</dt><dd>{formatDay(placement.start_date)}</dd>
            <dt className="text-muted-foreground">Fee</dt><dd className="font-medium">{amountText(placement.fee_amount, placement.currency)}</dd>
            <dt className="text-muted-foreground">Guarantee ends</dt><dd>{placement.guarantee_end ? formatDay(placement.guarantee_end) : "None"}</dd>
            <dt className="text-muted-foreground">Invoice</dt><dd><StatusBadge tone={INVOICE_TONE[placement.invoice_status]}>{INVOICE_LABEL[placement.invoice_status]}</StatusBadge></dd>
          </dl>
        ) : <p className="text-sm text-muted-foreground">Recording a placement moves them to Placed and adds the fee to your revenue.</p>}
      </section>
      <PlacementDialog open={placing} onOpenChange={setPlacing} candidate={candidate} job={job} existing={placement} />
    </>
  );
}
