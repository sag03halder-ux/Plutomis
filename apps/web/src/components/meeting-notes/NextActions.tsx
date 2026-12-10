"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { AlertCircleIcon, ListChecksIcon, Loader2Icon, RefreshCwIcon, SparklesIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountChip, SectionCard } from "@/components/ds";
import { useApproveInternal, useGenerateActions, useNoteActions, useRecordActions } from "@/hooks/useMeetingNotes";
import type { NoteAction } from "@/lib/api/meeting-notes-api";
import { ActionCard, KIND_ICON } from "./ActionCard";

const isInternal = (a: NoteAction) => a.status === "proposed" && (a.kind === "task" || a.kind === "memory" || (a.kind === "crm_update" && a.payload.op === "note")) && !a.flags.some((f) => f.severity === "check");

/**
 * The next actions of one call as cards. The AI proposes, a person decides: approve, edit then approve, or skip. "Approve all internal actions" only
 * covers tasks, CRM notes and memories; messages, quotes, bookings and document changes are always one by one.
 */
export function NextActionsPanel({ noteId, canWrite, onEvidence, id = "next-actions" }: { noteId: string; canWrite: boolean; onEvidence: (ms: number) => void; id?: string }) {
  const q = useNoteActions(noteId);
  const internal = useApproveInternal(noteId);
  const generate = useGenerateActions(noteId);
  const [showDone, setShowDone] = useState(false);
  const d = q.data;
  const waiting = (d?.actions ?? []).filter((a) => a.status === "proposed" || a.status === "failed");
  const decided = (d?.actions ?? []).filter((a) => !(a.status === "proposed" || a.status === "failed"));
  const internalCount = waiting.filter(isInternal).length;
  const regen = canWrite && d?.can_regenerate && d.state !== "pending";

  return (
    <SectionCard
      as="h2"
      title={
        <span id={id} className="flex items-center gap-2">
          Next actions {waiting.length > 0 && <span data-testid="actions-count"><CountChip>{waiting.length}</CountChip></span>}
          {regen && (
            <Button variant="ghost" size="sm" className="ml-1 h-6 px-1.5 text-muted-foreground" disabled={generate.isPending} onClick={() => generate.mutate()} aria-label="Prepare the next actions again" title="Prepare the next actions again">
              {generate.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
            </Button>
          )}
        </span>
      }
      description="Proposed from the call. Nothing happens until you approve it."
      className="scroll-mt-20"
      contentClassName="space-y-3"
    >
      {q.isPending ? (
        <div className="space-y-2"><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></div>
      ) : q.isError ? (
        <p className="text-sm text-muted-foreground">The next actions could not be loaded. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
      ) : d!.state === "pending" ? (
        <div className="flex items-center gap-3 rounded-lg border border-dashed p-4 text-sm text-muted-foreground" role="status" data-testid="actions-pending">
          <Loader2Icon className="size-4 animate-spin text-primary" aria-hidden /> Preparing the next actions. This page updates by itself.
        </div>
      ) : d!.state === "failed" ? (
        <Alert data-testid="actions-failed">
          <AlertCircleIcon className="size-4" /><AlertTitle>The next actions could not be prepared</AlertTitle>
          <AlertDescription className="space-y-2"><p>The brief above is fine. {canWrite ? "Try again in a moment." : ""}</p>{canWrite && d!.can_regenerate && <Button size="sm" variant="outline" disabled={generate.isPending} onClick={() => generate.mutate()}><RefreshCwIcon /> Try again</Button>}</AlertDescription>
        </Alert>
      ) : d!.actions.length === 0 ? (
        <div className="flex items-start gap-3 rounded-lg border border-dashed p-4 text-sm text-muted-foreground" data-testid="actions-empty">
          <SparklesIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>Nothing to follow up on from this call, or every kind of action is switched off in <Link to="/settings?tab=meeting-notes" className="text-primary underline-offset-2 hover:underline">Settings</Link>.</p>
        </div>
      ) : (
        <>
          {canWrite && internalCount > 1 && (
            <Button variant="outline" size="sm" disabled={internal.isPending} onClick={() => internal.mutate()} data-testid="approve-internal">
              {internal.isPending ? <Loader2Icon className="animate-spin" /> : <ListChecksIcon />} Approve all internal actions ({internalCount})
            </Button>
          )}
          {waiting.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="all-decided">Everything here is decided.</p>
          ) : (
            <ul className="space-y-3" data-testid="actions-list">{waiting.map((a) => <ActionCard key={a.id} a={a} noteId={noteId} canWrite={canWrite} onEvidence={onEvidence} />)}</ul>
          )}
          {decided.length > 0 && (
            <div className="space-y-3">
              <Button variant="ghost" size="sm" className="-ml-2 h-7 px-2 text-muted-foreground" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
                {showDone ? "Hide" : "Show"} done and skipped ({decided.length})
              </Button>
              {showDone && <ul className="space-y-3" data-testid="decided-list">{decided.map((a) => <ActionCard key={a.id} a={a} noteId={noteId} canWrite={canWrite} onEvidence={onEvidence} />)}</ul>}
            </div>
          )}
        </>
      )}
    </SectionCard>
  );
}

/**
 * The compact list in the lead modal, the person page and the deal drawer: what still waits for a decision, with a count, and a link to the brief
 * where the cards are. Nothing can be approved from here.
 */
export function NextActionsCompact({ leadId, personId, dealId }: { leadId?: string | null; personId?: string | null; dealId?: string | null }) {
  const q = useRecordActions({ lead_id: leadId, person_id: personId, deal_id: dealId });
  if (q.isPending || q.isError || !q.data || q.data.pending === 0) return null;
  const rows = q.data.actions.slice(0, 4);
  const first = rows[0];
  return (
    <section className="rounded-xl border border-primary/25 bg-primary/5 p-3" aria-label="Next actions" data-testid="next-actions-compact">
      <div className="flex flex-wrap items-center gap-2">
        <SparklesIcon aria-hidden className="size-4 text-primary" />
        <h3 className="text-sm font-semibold">Next actions</h3>
        <CountChip>{q.data.pending}</CountChip>
        <Button asChild variant="ghost" size="sm" className="ml-auto h-7 px-2"><Link to={`/meeting-notes/${first.note_id}#next-actions`}>Open the brief</Link></Button>
      </div>
      <ul className="mt-2 space-y-1">
        {rows.map((a) => {
          const Icon = KIND_ICON[a.kind];
          return (
            <li key={a.id} className="flex items-center gap-2 text-sm">
              <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              <Link to={`/meeting-notes/${a.note_id}#next-actions`} className="min-w-0 flex-1 truncate underline-offset-2 hover:underline">{a.title}</Link>
              <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{a.label}</span>
            </li>
          );
        })}
      </ul>
      {q.data.pending > rows.length && <p className="mt-1.5 text-xs text-muted-foreground">and {q.data.pending - rows.length} more</p>}
    </section>
  );
}
