"use client";

import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { AlertCircleIcon, CopyIcon, ListChecksIcon, Loader2Icon, PencilIcon, RefreshCwIcon, Trash2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, EmptyState, KeyValueList, PageContainer, PageHeader, SectionCard } from "@/components/ds";
import { Skeleton } from "@/components/ui/skeleton";
import { useViewerTimeZone } from "@/hooks/useBooking";
import { useDeleteNote, useMeetingNote, useRegenerateSummary, useRetryNote } from "@/hooks/useMeetingNotes";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useAuth } from "@/contexts/AuthContext";
import { formatInstant } from "@/lib/calendar-time";
import { noteErrorText, STEP_LABEL, type NoteDetail as Detail } from "@/lib/api/meeting-notes-api";
import { ApiError } from "@/lib/api/http";
import { outreachLeadLink } from "@/components/calendar/lead-link";
import { ActionItems } from "./ActionItems";
import { formatMinutes, NoteStatus, sourceTag } from "./notes-ui";
import { OutcomeCard } from "./OutcomeCard";
import { RelinkDialog } from "./RelinkDialog";
import { BriefSections } from "./Brief";
import { NextActionsPanel } from "./NextActions";
import { ShowTranscriptButton, TranscriptWindow } from "./Transcript";

function BulletList({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return <ul className="list-disc space-y-1.5 pl-5 text-sm">{items.map((t) => <li key={t}>{t}</li>)}</ul>;
}

export function NoteDetail({ id }: { id: string }) {
  const q = useMeetingNote(id);
  const [tz] = useViewerTimeZone();
  const { user } = useAuth();
  const { isAdmin, canWrite } = useWorkspaceRole();
  const navigate = useNavigate();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [relink, setRelink] = useState(false);
  const [tx, setTx] = useState<{ open: boolean; at: number | null }>({ open: false, at: null });
  const openTranscript = (at: number | null = null) => setTx({ open: true, at });
  const location = useLocation();
  const loaded = !!q.data;
  useEffect(() => {
    if (location.hash !== "#next-actions" || !loaded) return;
    const t = setTimeout(() => document.getElementById("next-actions")?.scrollIntoView({ block: "start" }), 200);
    return () => clearTimeout(t);
  }, [location.hash, loaded]);
  const retry = useRetryNote();
  const regen = useRegenerateSummary();
  const del = useDeleteNote(() => navigate("/meeting-notes"));

  if (q.isPending) {
    return (
      <PageContainer>
        <PageHeader title="Meeting note" breadcrumb={[{ label: "Meeting notes", to: "/meeting-notes" }, { label: "Loading" }]} />
        <Skeleton className="h-32 w-full" /><Skeleton className="h-64 w-full" />
      </PageContainer>
    );
  }
  if (q.isError) {
    const notFound = q.error instanceof ApiError && q.error.status === 404;
    return (
      <PageContainer>
        <PageHeader title="Meeting note" breadcrumb={[{ label: "Meeting notes", to: "/meeting-notes" }, { label: "Not found" }]} />
        <EmptyState
          variant={notFound ? "no-results" : "error"}
          title={notFound ? "This meeting note does not exist" : "This meeting note could not be loaded"}
          description={notFound ? "It may have been deleted, or you may not have access to the meeting it belongs to." : (q.error as Error).message}
          action={notFound ? { label: "Back to meeting notes", href: "/meeting-notes" } : { label: "Try again", onClick: () => void q.refetch() }}
        />
      </PageContainer>
    );
  }

  const { note, summary, transcript } = q.data as Detail;
  const mine = note.created_by === user?.id;
  const canChange = canWrite && (isAdmin || mine);
  const started = note.started_at ? formatInstant(Date.parse(note.started_at), tz) : "";
  const meta = [started, formatMinutes(note.duration_ms), mine ? "recorded by you" : ""].filter(Boolean).join(" · ");
  const processing = note.state === "processing" || note.state === "recording";
  const leadHref = note.lead ? outreachLeadLink({ lead_id: note.lead.id, person_id: note.person_id }, note.lead.name ?? "") : null;
  const copySummary = async () => {
    if (!summary) return;
    const b = summary.brief;
    const text = [
      note.title, "", summary.summary, "",
      ...(b?.takeaways.length ? ["Key takeaways:", ...b.takeaways.map((t) => `- ${t.text}`), ""] : []),
      ...(b?.commitments.ours.length ? ["We said we would:", ...b.commitments.ours.map((t) => `- ${t.text}${t.due_text ? ` (${t.due_text})` : ""}`), ""] : []),
      ...(b ? (b.next_steps.length ? ["Next steps:", ...b.next_steps.map((t) => `- ${t.text}`)] : []) : [...(summary.action_items.length ? ["Action items:", ...summary.action_items.map((a) => `- ${a.text}`), ""] : []), ...(summary.next_steps.length ? ["Next steps:", ...summary.next_steps.map((s: any) => `- ${typeof s === "string" ? s : s.text}`)] : [])]),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text.trim());
      toast.success("Summary copied");
    } catch {
      toast.error("Could not copy");
    }
  };

  return (
    <PageContainer width="wide">
      <PageHeader
        title={note.title}
        documentTitle={note.title}
        breadcrumb={[{ label: "Meeting notes", to: "/meeting-notes" }, { label: note.title }]}
        status={<NoteStatus note={note} />}
        description={meta}
        actions={
          <>
            {summary?.brief && note.actions && note.actions.proposed > 0 && <Button variant="outline" size="sm" asChild><a href="#next-actions"><ListChecksIcon /> {note.actions.proposed} next {note.actions.proposed === 1 ? "action" : "actions"}</a></Button>}
            {summary && <Button variant="outline" size="sm" onClick={copySummary}><CopyIcon /> Copy summary</Button>}
            {canChange && note.state === "ready" && note.error?.code !== "no_speech" && (
              <Button variant="outline" size="sm" disabled={regen.isPending || note.summary_state === "pending"} onClick={() => regen.mutate(note.id)}>
                {regen.isPending || note.summary_state === "pending" ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} Write the summary again
              </Button>
            )}
            {canChange && <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}><Trash2Icon /> Delete</Button>}
          </>
        }
      />

      {processing && (
        <SectionCard title="Working on it" description="This page updates by itself. You can leave it and come back.">
          <div className="flex items-center gap-3" role="status">
            <Loader2Icon className="size-5 animate-spin text-primary" aria-hidden />
            <p className="text-sm">{note.step ? STEP_LABEL[note.step] ?? note.step : "Processing"}{note.step === "transcribing" && note.progress.total > 1 ? `, part ${Math.min(note.progress.done + 1, note.progress.total)} of ${note.progress.total}` : ""}</p>
          </div>
        </SectionCard>
      )}

      {note.state === "failed" && (
        <Alert variant="destructive" data-testid="failed-note">
          <AlertCircleIcon className="size-4" />
          <AlertTitle>This recording could not be transcribed</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{noteErrorText(note.error?.code, note.error?.message)}</p>
            <p className="text-xs">{note.can_retry ? "The audio is still here for a short time, so you can try again." : note.audio_deleted ? "The audio was deleted after 24 hours. Upload the recording again to get a transcript." : "Upload the recording again to get a transcript."}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {note.can_retry && canChange && <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(note.id)}>{retry.isPending ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />} Try again</Button>}
              {canChange && <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>Delete this note</Button>}
            </div>
          </AlertDescription>
        </Alert>
      )}

      {note.error?.code === "no_speech" && note.state === "ready" && (
        <Alert><AlertCircleIcon className="size-4" /><AlertTitle>No speech was found</AlertTitle><AlertDescription>The recording had no words in it, so there is no transcript or summary. If the call did happen, check that the right tab was recorded.</AlertDescription></Alert>
      )}

      {note.state === "ready" && note.summary_state === "failed" && (
        <Alert data-testid="summary-failed">
          <AlertCircleIcon className="size-4" /><AlertTitle>The summary could not be written</AlertTitle>
          <AlertDescription className="space-y-2"><p>The transcript is safe: use Show transcript. {canChange ? "Try writing the summary again." : ""}</p>{canChange && <Button size="sm" variant="outline" onClick={() => regen.mutate(note.id)}><RefreshCwIcon /> Write the summary again</Button>}</AlertDescription>
        </Alert>
      )}

      <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_25rem] xl:grid-cols-[minmax(0,1fr)_28rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {summary ? (
            <>
              <SectionCard title="Summary" actions={note.state === "ready" && note.error?.code !== "no_speech" ? <ShowTranscriptButton onClick={() => openTranscript()} lines={transcript.length} /> : undefined}>
                <p className="whitespace-pre-wrap text-sm leading-6" data-testid="summary-text">{summary.summary}</p>
              </SectionCard>
              {summary.brief ? (
                <BriefSections brief={summary.brief} onEvidence={openTranscript} />
              ) : (
                <>
                  <SectionCard title="Action items" description="Each one can become a task.">
                    <ActionItems note={note} items={summary.action_items} canWrite={canWrite} />
                  </SectionCard>
                  <div className="grid gap-6 md:grid-cols-2">
                    <SectionCard title="Objections">
                      {summary.objections.length === 0 ? <p className="text-sm text-muted-foreground">No objections came up.</p> : (
                        <ul className="space-y-3 text-sm">{summary.objections.map((o) => <li key={o.text}><p>{o.text}</p>{o.response && <p className="mt-0.5 text-xs text-muted-foreground">Answer: {o.response}</p>}</li>)}</ul>
                      )}
                    </SectionCard>
                    <SectionCard title="Questions they asked"><BulletList items={summary.questions as unknown as string[]} empty="They did not ask any questions." /></SectionCard>
                  </div>
                  <SectionCard title="Next steps"><BulletList items={summary.next_steps as unknown as string[]} empty="No next steps were agreed." /></SectionCard>
                  <p className="text-xs text-muted-foreground">This note was summarized before briefs existed. Write the summary again to get the full brief and next actions.</p>
                </>
              )}
            </>
          ) : (
            note.state === "ready" && note.summary_state === "pending" && <SectionCard title="Summary"><Skeleton className="h-20 w-full" /></SectionCard>
          )}
          {!summary && note.state === "ready" && note.error?.code !== "no_speech" && transcript.length > 0 && (
            <SectionCard title="Transcript" description="The words are kept even though no summary was written."><ShowTranscriptButton onClick={() => openTranscript()} lines={transcript.length} /></SectionCard>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-6">
          {summary && note.state === "ready" && summary.brief && <NextActionsPanel noteId={note.id} canWrite={canWrite} onEvidence={openTranscript} />}
          <SectionCard title="Meeting" actions={canChange ? <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => setRelink(true)}><PencilIcon /> Edit</Button> : undefined}>
            <KeyValueList
              items={[
                { label: "Meeting", value: note.booking ? <Link to={`/calendar?booking=${note.booking.id}`} className="text-primary underline-offset-2 hover:underline">{note.booking.attendee_name ?? "Booked meeting"}</Link> : "Not tied to a booking" },
                { label: "Lead", value: note.lead ? (leadHref ? <Link to={leadHref} className="text-primary underline-offset-2 hover:underline">{note.lead.name ?? "Lead"}</Link> : note.lead.name) : "None" },
                { label: "Where", value: <span className="flex flex-wrap items-center gap-1">{sourceTag(note)}</span> },
                ...(note.language ? [{ label: "Language", value: note.language }] : []),
              ]}
            />
          </SectionCard>
          {summary && note.state === "ready" && (
            <SectionCard title="Outcome"><OutcomeCard note={note} suggested={summary.suggested_outcome} reason={summary.outcome_reason} canWrite={canWrite} /></SectionCard>
          )}
          <SectionCard title="Privacy">
            <p className="text-sm text-muted-foreground">
              {note.audio_deleted
                ? "The audio was deleted as soon as the transcript was saved."
                : processing
                  ? "The audio is deleted as soon as the transcript is saved."
                  : note.can_retry
                    ? "The audio is kept for a retry and deleted within 24 hours of the failure."
                    : "No audio is kept for this note."}{" "}
              The transcript stays until you delete it or the workspace retention period ends.
            </p>
          </SectionCard>
        </aside>
      </div>

      <RelinkDialog note={note} open={relink} onOpenChange={setRelink} />
      <TranscriptWindow noteId={note.id} open={tx.open} onOpenChange={(open) => setTx((t) => ({ ...t, open }))} atMs={tx.at} />
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete "${note.title}"?`}
        description="The transcript and the summary are deleted for everyone. The meeting stays as it is. This cannot be undone."
        confirmLabel="Delete note"
        destructive
        onConfirm={async () => { await del.mutateAsync(note.id); }}
      />
    </PageContainer>
  );
}
