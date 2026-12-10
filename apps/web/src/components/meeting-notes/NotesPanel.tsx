"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { ExternalLinkIcon, Loader2Icon, MicIcon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useRecordOutcome, useViewerTimeZone } from "@/hooks/useBooking";
import { useInvalidateMeetingNotes, useMeetingNotesList } from "@/hooks/useMeetingNotes";
import { formatInstant } from "@/lib/calendar-time";
import { noteErrorText, type ListParams } from "@/lib/api/meeting-notes-api";
import { NoteStatus } from "./notes-ui";
import { UploadNoteDialog } from "./UploadNoteDialog";

/**
 * Call notes for one meeting (the calendar drawer) or one lead (the lead modal): each note with its status and the start of its summary, and a
 * link to the full note. In the drawer, a ready note that suggests "held" shows a hint with an explicit button; nothing is ever applied by itself.
 */
export function NotesPanel({
  bookingId,
  leadId,
  booking,
  canWrite,
  variant = "drawer",
}: {
  bookingId?: string;
  leadId?: string;
  /** the meeting shown in the drawer: lets the hint know whether an outcome is already set and whether it started */
  booking?: { id: string; starts_at: string; outcome: { value: string } };
  canWrite: boolean;
  variant?: "drawer" | "lead";
}) {
  const [tz] = useViewerTimeZone();
  const [upload, setUpload] = useState(false);
  const params: ListParams = bookingId ? { booking_id: bookingId, limit: 5 } : { lead_id: leadId, limit: 5 };
  const q = useMeetingNotesList(params, { enabled: !!(bookingId || leadId) });
  const invalidate = useInvalidateMeetingNotes();
  const outcome = useRecordOutcome(() => void invalidate());
  const notes = q.data?.notes ?? [];
  const hint = booking && booking.outcome.value === "none" && Date.parse(booking.starts_at) <= Date.now() ? notes.find((n) => n.state === "ready" && n.suggested_outcome === "held") : undefined;

  return (
    <div className="space-y-3" data-testid="notes-panel">
      {q.isPending ? (
        <Skeleton className="h-14 w-full" />
      ) : q.isError ? (
        <p className="text-sm text-muted-foreground">Call notes could not be loaded. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{variant === "lead" ? "No recorded calls with this lead yet." : "No recording for this meeting yet. Record it with the browser extension, or upload a recording."}</p>
      ) : (
        <ul className="divide-y rounded-lg border bg-card">
          {notes.map((n) => (
            <li key={n.id} className="space-y-1.5 px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <MicIcon aria-hidden className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{n.title}</span>
                <NoteStatus note={n} />
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">{n.started_at ? formatInstant(Date.parse(n.started_at), tz) : ""}</p>
              {n.state === "ready" && n.excerpt && <p className="line-clamp-2 text-sm text-muted-foreground">{n.excerpt}</p>}
              {n.state === "failed" && <p className="text-xs text-destructive">{noteErrorText(n.error?.code, n.error?.message)}</p>}
              <Button asChild variant="ghost" size="sm" className="-ml-2 h-7 px-2"><Link to={`/meeting-notes/${n.id}`}><ExternalLinkIcon /> Open the note</Link></Button>
            </li>
          ))}
        </ul>
      )}

      {hint && booking && canWrite && (
        <div className="rounded-lg border border-success/40 bg-success-bg/60 p-3 text-sm" data-testid="held-hint">
          <p className="text-success-fg">This call was recorded, and the notes read like the meeting took place.</p>
          <Button size="sm" className="mt-2" disabled={outcome.isPending} onClick={() => outcome.mutate({ id: booking.id, outcome: "held" })}>
            {outcome.isPending && <Loader2Icon className="animate-spin" />} Mark as held
          </Button>
          <p className="mt-1.5 text-xs text-muted-foreground">Only you can set the outcome. It is not applied automatically.</p>
        </div>
      )}

      {canWrite && bookingId && (
        <>
          <Button size="sm" variant="outline" onClick={() => setUpload(true)}><UploadIcon /> Upload a recording</Button>
          <UploadNoteDialog open={upload} onOpenChange={setUpload} bookingId={bookingId} lockBooking />
        </>
      )}
      {variant === "lead" && notes.length > 0 && <Button asChild variant="link" size="sm" className="h-auto p-0"><Link to={`/meeting-notes?lead_id=${leadId}`}>See all notes for this lead</Link></Button>}
    </div>
  );
}
