"use client";

import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarIcon, ExternalLinkIcon, SettingsIcon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusChip } from "@/components/calendar/calendar-ui";
import { useBookingList, useViewerTimeZone } from "@/hooks/useBooking";
import { useMeetingNotesList } from "@/hooks/useMeetingNotes";
import { leadFallbackId, mergeById } from "@/lib/meeting-links";
import { formatInstant } from "@/lib/calendar-time";
import type { Booking } from "@/lib/api/booking-api";
import type { NoteListItem } from "@/lib/api/meeting-notes-api";
import { InlineNote } from "./InlineNote";
import { NextActionsCompact } from "./NextActions";
import { SuggestedNextSteps } from "@/components/playbooks/SuggestedNextSteps";
import { UploadNoteDialog } from "./UploadNoteDialog";

const OUTCOME: Record<string, string> = { held: "Held", no_show: "No show", rescheduled: "Rescheduled" };

/**
 * "Meetings and notes" for a lead, a person or a deal: every meeting with this person, each with its call notes (summary, action items, objections,
 * next steps, outcome suggestion, transcript), or a hint to record or upload one. Notes follow the same permissions as everywhere else, so a person
 * hidden from you shows nothing here.
 */
export function MeetingsAndNotes({ leadId, personId, dealId, canWrite, header }: { leadId?: string | null; personId?: string | null; dealId?: string | null; canWrite: boolean; header?: React.ReactNode }) {
  const [tz] = useViewerTimeZone();
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const bookingParams = personId ? { range: "all" as const, person_id: personId, limit: 20 } : leadId ? { range: "all" as const, lead_id: leadId, limit: 20 } : null;
  const bookings = useBookingList(bookingParams ?? { range: "all", limit: 1 });
  const notesParams = dealId ? { deal_id: dealId, limit: 50 } : personId ? { person_id: personId, limit: 50 } : { lead_id: leadId ?? undefined, limit: 50 };
  const notes = useMeetingNotesList(notesParams, { enabled: !!(dealId || personId || leadId) });
  // bookings (and their notes) tied to the lead but not to a person are missed by the person filter, so ask by lead as well
  const fallbackLeadId = leadFallbackId({ personId, leadId, dealId });
  const leadBookings = useBookingList({ range: "all", lead_id: fallbackLeadId ?? "", limit: 20 }, { enabled: !!fallbackLeadId });
  const leadNotes = useMeetingNotesList({ lead_id: fallbackLeadId ?? undefined, limit: 50 }, { enabled: !!fallbackLeadId });

  const meetings = useMemo(() => {
    const list: Booking[] = mergeById(bookings.data?.bookings, leadBookings.data?.bookings);
    const byBooking = new Map<string, NoteListItem[]>();
    const loose: NoteListItem[] = [];
    for (const n of mergeById(notes.data?.notes, leadNotes.data?.notes)) {
      if (n.booking && list.some((b) => b.id === n.booking!.id)) byBooking.set(n.booking.id, [...(byBooking.get(n.booking.id) ?? []), n]);
      else if (n.booking) {
        // a note whose meeting is not among the listed bookings (older than the list) still shows, under its own date
        byBooking.set(n.booking.id, [...(byBooking.get(n.booking.id) ?? []), n]);
      } else loose.push(n);
    }
    const rows = list.map((b) => ({ key: b.id, booking: b as Booking | null, when: Date.parse(b.starts_at), notes: byBooking.get(b.id) ?? [] }));
    for (const [id, ns] of byBooking) if (!rows.some((r) => r.key === id)) rows.push({ key: id, booking: null, when: Date.parse(ns[0].booking?.starts_at ?? ns[0].started_at ?? "") || 0, notes: ns });
    if (loose.length) rows.push({ key: "loose", booking: null, when: Date.parse(loose[0].started_at ?? "") || 0, notes: loose });
    return rows.sort((a, b) => b.when - a.when);
  }, [bookings.data, leadBookings.data, notes.data, leadNotes.data]);

  const loading = notes.isPending || (bookingParams ? bookings.isPending : false) || (fallbackLeadId ? leadBookings.isPending || leadNotes.isPending : false);
  const failed = notes.isError || (bookingParams ? bookings.isError : false) || (fallbackLeadId ? leadBookings.isError || leadNotes.isError : false);
  const first = meetings.find((m) => m.notes.length > 0)?.key;

  return (
    <div className="space-y-3" data-testid="meetings-and-notes">
      {header}
      {!loading && !failed && <NextActionsCompact dealId={dealId} personId={dealId ? null : personId} leadId={dealId || personId ? null : leadId} />}
      {!loading && !failed && <SuggestedNextSteps dealId={dealId} personId={dealId ? null : personId} leadId={dealId || personId ? null : leadId} canWrite={canWrite} />}
      {loading ? (
        <div className="space-y-2"><Skeleton className="h-16 w-full" /><Skeleton className="h-16 w-full" /></div>
      ) : failed ? (
        <p className="text-sm text-muted-foreground">Meetings and notes could not be loaded. <button className="underline" onClick={() => { void notes.refetch(); void bookings.refetch(); if (fallbackLeadId) { void leadNotes.refetch(); void leadBookings.refetch(); } }}>Try again</button></p>
      ) : meetings.length === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">No meetings yet. When one is booked it shows here, and so do the notes of the call once you record it.</p>
      ) : (
        <ul className="space-y-3">
          {meetings.map((m) => {
            const b = m.booking;
            const started = b ? Date.parse(b.starts_at) <= Date.now() : true;
            return (
              <li key={m.key} className="space-y-2 rounded-xl border bg-background p-3" data-testid="meeting-card">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <CalendarIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 text-sm font-medium tabular-nums">{m.when ? formatInstant(m.when, tz) : m.key === "loose" ? "Recording not tied to a meeting" : "Meeting"}</span>
                  {b && <StatusChip status={b.status} />}
                  {b && OUTCOME[b.outcome.value] && <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">Outcome: {OUTCOME[b.outcome.value]}</span>}
                  {b && <Button asChild variant="ghost" size="sm" className="h-7 px-2"><Link to={`/calendar?booking=${b.id}`}><ExternalLinkIcon /> Meeting</Link></Button>}
                </div>
                {m.notes.length > 0 ? (
                  <div className="space-y-2">{m.notes.map((n) => <InlineNote key={n.id} note={n} canWrite={canWrite} defaultOpen={m.key === first && n === m.notes[0]} />)}</div>
                ) : b && b.status !== "cancelled" && b.status !== "rescheduled" ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground" data-testid="no-notes-hint">
                    <span className="min-w-0 flex-1 basis-56">{started ? "No notes for this meeting. Record the next one with the browser extension, or upload the recording." : "Open the call in Chrome or Edge and press the extension to record it. The notes appear here."}</span>
                    {canWrite && started && <Button size="sm" variant="outline" className="h-8" onClick={() => setUploadFor(b.id)}><UploadIcon /> Upload a recording</Button>}
                    {!started && <Button asChild size="sm" variant="ghost" className="h-8"><Link to="/settings?tab=meeting-notes"><SettingsIcon /> Set up the extension</Link></Button>}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <UploadNoteDialog open={!!uploadFor} onOpenChange={(o) => !o && setUploadFor(null)} bookingId={uploadFor} lockBooking />
    </div>
  );
}
