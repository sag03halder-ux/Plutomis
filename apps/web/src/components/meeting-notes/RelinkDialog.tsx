"use client";

import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePatchNote } from "@/hooks/useMeetingNotes";
import type { NoteListItem } from "@/lib/api/meeting-notes-api";
import { BookingPicker } from "./BookingPicker";

/** Change the title or the booked meeting a note belongs to. A note always stays tied to a meeting (only an admin can detach it). */
export function RelinkDialog({ note, open, onOpenChange }: { note: NoteListItem; open: boolean; onOpenChange: (o: boolean) => void }) {
  const [booking, setBooking] = useState<string | null>(note.booking?.id ?? null);
  const [title, setTitle] = useState(note.custom_title ?? "");
  useEffect(() => {
    if (open) {
      setBooking(note.booking?.id ?? null);
      setTitle(note.custom_title ?? "");
    }
  }, [open, note.id, note.booking?.id, note.custom_title]);
  const save = usePatchNote(() => onOpenChange(false));
  const bookingChanged = booking !== (note.booking?.id ?? null);
  const titleChanged = title.trim() !== (note.custom_title ?? "");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit details</DialogTitle>
          <DialogDescription>Name the note and choose the booked meeting it belongs to. The people who can see that meeting can see this note.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="mn-edit-title">Title</Label>
            <Input id="mn-edit-title" value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} placeholder={note.title} />
          </div>
          <div className="space-y-1.5">
            <Label>Booked meeting</Label>
            <BookingPicker value={booking} onChange={setBooking} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button
            disabled={save.isPending || (!bookingChanged && !titleChanged) || !booking}
            onClick={() => save.mutate({ id: note.id, body: { ...(titleChanged ? { title: title.trim() || null } : {}), ...(bookingChanged ? { booking_id: booking, lead_id: null } : {}) } })}
          >
            {save.isPending && <Loader2Icon className="animate-spin" />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
