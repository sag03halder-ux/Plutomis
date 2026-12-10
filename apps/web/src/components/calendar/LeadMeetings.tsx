"use client";

import { useState } from "react";
import { CalendarPlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MeetingsAndNotes } from "@/components/meeting-notes/MeetingsAndNotes";
import { useViewerTimeZone } from "@/hooks/useBooking";
import { NewMeetingDialog, type LeadPreset } from "./NewMeetingDialog";

/**
 * The "Meetings and notes" section of the Outreach lead modal: every meeting with this person, each with its call notes (summary, action items,
 * objections, next steps, outcome suggestion, transcript) or a hint to record one, and a New meeting button.
 */
export function LeadMeetings({ lead, canWrite }: { lead: LeadPreset; canWrite: boolean }) {
  const [tz] = useViewerTimeZone();
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-3" data-testid="lead-meetings">
      <MeetingsAndNotes leadId={lead.id} personId={lead.personId} canWrite={canWrite} />
      {canWrite && (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}><CalendarPlusIcon /> New meeting</Button>
      )}
      <NewMeetingDialog open={open} onOpenChange={setOpen} viewerTz={tz} lead={lead} />
    </div>
  );
}
