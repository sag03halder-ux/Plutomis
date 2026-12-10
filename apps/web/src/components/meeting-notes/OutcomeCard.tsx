"use client";

import { useState } from "react";
import { Link } from "react-router-dom";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInvalidateMeetingNotes } from "@/hooks/useMeetingNotes";
import { useRecordOutcome } from "@/hooks/useBooking";
import type { NoteListItem, SuggestedOutcome } from "@/lib/api/meeting-notes-api";
import { SuggestedOutcomeChip } from "./notes-ui";

const LABEL: Record<string, string> = { held: "held", no_show: "a no show", rescheduled: "rescheduled", none: "not set" };

/**
 * The suggested outcome and an explicit Apply button that records it on the booking through the normal outcome call.
 * Nothing here ever applies it by itself.
 */
export function OutcomeCard({ note, suggested, reason, canWrite }: { note: NoteListItem; suggested: SuggestedOutcome; reason: string | null; canWrite: boolean }) {
  const invalidate = useInvalidateMeetingNotes();
  const [applied, setApplied] = useState(false);
  const record = useRecordOutcome(() => {
    setApplied(true);
    void invalidate();
  });
  const booking = note.booking;
  const current = booking?.outcome ?? "none";
  const started = booking?.starts_at ? Date.parse(booking.starts_at) <= Date.now() : false;
  const apply = suggested === "held" || suggested === "no_show";
  const same = current === suggested;
  return (
    <div className="space-y-3" data-testid="outcome-card">
      <SuggestedOutcomeChip outcome={suggested} />
      {reason && <p className="text-sm text-muted-foreground">{reason}</p>}
      {!booking ? (
        <p className="text-sm text-muted-foreground">Link this note to a booked meeting to record its outcome.</p>
      ) : (
        <>
          <p className="text-sm">
            The meeting with {booking.attendee_name ?? "the attendee"} is currently marked <span className="font-medium">{LABEL[current] ?? current}</span>.{" "}
            <Link to={`/calendar?booking=${booking.id}`} className="text-primary underline-offset-2 hover:underline">Open it</Link>
          </p>
          {apply && canWrite && !same && !applied && (
            <Button size="sm" disabled={record.isPending || !started} onClick={() => record.mutate({ id: booking.id, outcome: suggested as "held" | "no_show" })}>
              {record.isPending && <Loader2Icon className="animate-spin" />} Apply: mark as {LABEL[suggested]}
            </Button>
          )}
          {apply && !started && <p className="text-xs text-muted-foreground">The meeting has not started yet, so it cannot have an outcome.</p>}
          {(same || applied) && <p className="text-sm text-success-fg">The outcome is recorded.</p>}
          {!apply && <p className="text-xs text-muted-foreground">You can still set the outcome yourself on the meeting.</p>}
          <p className="text-xs text-muted-foreground">This is only a suggestion from the transcript. Nothing changes until you press the button.</p>
        </>
      )}
    </div>
  );
}
