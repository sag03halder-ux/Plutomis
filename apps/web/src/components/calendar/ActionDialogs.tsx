"use client";

import { useEffect, useState } from "react";
import { AlertCircleIcon, Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useCancelBooking, useRecordOutcome, useRescheduleBooking } from "@/hooks/useBooking";
import { bookingErrorMessage, isSlotConflict, type Booking, type Slot } from "@/lib/api/booking-api";
import { formatInstant } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { FOCUS_RING, TimeZoneSelect } from "./calendar-ui";
import { SlotPicker } from "./SlotPicker";

const hasInvite = (b: Booking) => !!b.attendee.email && b.attendee.email_confirmed;

function NotifyRow({ booking, value, onChange, id }: { booking: Booking; value: boolean; onChange: (v: boolean) => void; id: string }) {
  const can = hasInvite(booking);
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
      <div className="space-y-0.5">
        <Label htmlFor={id} className="text-sm font-medium">Tell {booking.attendee.name.split(" ")[0] || "the attendee"}</Label>
        <p className="text-xs text-muted-foreground">
          {can ? "Google sends them an updated invite." : booking.attendee.email ? "Their email is not confirmed yet, so no message is sent." : "There is no email on this meeting, so no message can be sent."}
        </p>
      </div>
      <Switch id={id} checked={can && value} disabled={!can} onCheckedChange={onChange} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

export function RescheduleDialog({ booking, hostTz, viewerTz, open, onOpenChange, onDone }: {
  booking: Booking;
  hostTz: string | null;
  viewerTz: string;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onDone?: (b: Booking) => void;
}) {
  const [tz, setTz] = useState(booking.attendee.timezone || viewerTz);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [notify, setNotify] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [conflict, setConflict] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setTz(booking.attendee.timezone || viewerTz);
      setSlot(null);
      setConflict(null);
      setNotify(true);
    }
  }, [open, booking.id, booking.attendee.timezone, viewerTz]);

  const m = useRescheduleBooking((b) => {
    onOpenChange(false);
    onDone?.(b);
  });
  const submit = () => {
    if (!slot) return;
    setConflict(null);
    m.mutate(
      { id: booking.id, starts_at: slot.starts_at, offered_slot_token: slot.slot_token, notify_attendee: notify && hasInvite(booking), version: booking.version },
      {
        onError: (e) => {
          // a taken time: fresh list, nothing selected, a plain sentence
          if (isSlotConflict(e)) {
            setSlot(null);
            setRefresh((n) => n + 1);
          }
          setConflict(bookingErrorMessage(e));
        },
      },
    );
  };
  const then = Date.parse(booking.starts_at);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto max-sm:h-[100dvh] max-sm:max-h-none max-sm:max-w-none max-sm:rounded-none">
        <DialogHeader>
          <DialogTitle>Move meeting with {booking.attendee.name}</DialogTitle>
          <DialogDescription>
            Now: <span className="line-through">{formatInstant(then, tz)}</span>. Pick a new time from the open times below.
          </DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="reschedule-tz">Show times in</Label>
            <TimeZoneSelect id="reschedule-tz" value={tz} onChange={setTz} className="w-full" />
          </div>
          <SlotPicker meetingTypeId={booking.meeting_type_id} tz={tz} hostTz={hostTz} excludeBookingId={booking.id} value={slot} onChange={setSlot} refreshKey={refresh} />
          {slot && (
            <p className="rounded-md bg-muted/60 px-3 py-2 text-sm" aria-live="polite">
              New time: <span className="font-medium">{formatInstant(Date.parse(slot.starts_at), tz)}</span>
            </p>
          )}
          <NotifyRow booking={booking} value={notify} onChange={setNotify} id="reschedule-notify" />
          {conflict && (
            <Alert variant="destructive" role="alert">
              <AlertCircleIcon className="size-4" />
              <AlertDescription>{conflict}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep current time</Button>
          <Button onClick={submit} disabled={!slot || m.isPending}>
            {m.isPending && <Loader2Icon className="animate-spin" />} Move meeting
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

export function CancelDialog({ booking, open, onOpenChange, onDone }: { booking: Booking; open: boolean; onOpenChange: (o: boolean) => void; onDone?: (b: Booking) => void }) {
  const [reason, setReason] = useState("");
  const [notify, setNotify] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason("");
      setNotify(true);
      setError(null);
    }
  }, [open, booking.id]);
  const m = useCancelBooking((b) => {
    onOpenChange(false);
    onDone?.(b);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-sm:max-w-[calc(100vw-1.5rem)]">
        <DialogHeader>
          <DialogTitle>Cancel meeting with {booking.attendee.name}?</DialogTitle>
          <DialogDescription>
            {formatInstant(Date.parse(booking.starts_at), booking.attendee.timezone)}. The time becomes free again. This cannot be undone, but you can book a new meeting.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="cancel-reason">Reason (optional)</Label>
            <Textarea id="cancel-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} placeholder="Shown to the attendee if you tell them" rows={3} />
          </div>
          <NotifyRow booking={booking} value={notify} onChange={setNotify} id="cancel-notify" />
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertCircleIcon className="size-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Keep meeting</Button>
          <Button
            variant="destructive"
            disabled={m.isPending}
            onClick={() => m.mutate({ id: booking.id, reason: reason.trim() || undefined, notify_attendee: notify && hasInvite(booking), version: booking.version }, { onError: (e) => setError(bookingErrorMessage(e)) })}
          >
            {m.isPending && <Loader2Icon className="animate-spin" />} Cancel meeting
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------------------------------------------------

const OUTCOMES = [
  { value: "held", label: "Held", hint: "The meeting took place." },
  { value: "no_show", label: "No show", hint: "They did not come. Follow-ups pause." },
  { value: "rescheduled", label: "Rescheduled", hint: "It moved to another time outside this app." },
] as const;

export function OutcomeDialog({ booking, open, onOpenChange, onDone }: { booking: Booking; open: boolean; onOpenChange: (o: boolean) => void; onDone?: (b: Booking) => void }) {
  const started = Date.parse(booking.starts_at) <= Date.now();
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]["value"] | null>(null);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setOutcome(null);
      setNotes("");
      setError(null);
    }
  }, [open, booking.id]);
  const m = useRecordOutcome((b) => {
    onOpenChange(false);
    onDone?.(b);
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-sm:max-w-[calc(100vw-1.5rem)]">
        <DialogHeader>
          <DialogTitle>How did the meeting with {booking.attendee.name} go?</DialogTitle>
          <DialogDescription>One tap keeps your records and the funnel honest.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div role="radiogroup" aria-label="Outcome" className="grid gap-2">
            {OUTCOMES.map((o) => {
              const disabled = !started && o.value !== "rescheduled";
              const active = outcome === o.value;
              return (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={disabled}
                  onClick={() => setOutcome(o.value)}
                  className={cn(
                    "flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                    FOCUS_RING,
                    active ? "border-primary bg-primary/5" : "hover:bg-muted",
                  )}
                >
                  <span className="text-sm font-medium">{o.label}</span>
                  <span className="text-xs text-muted-foreground">{disabled ? "Available once the meeting has started." : o.hint}</span>
                </button>
              );
            })}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="outcome-notes">Note (optional)</Label>
            <Textarea id="outcome-notes" value={notes} maxLength={4000} onChange={(e) => setNotes(e.target.value)} rows={3} />
          </div>
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertCircleIcon className="size-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter className="gap-2 sm:gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>Skip for now</Button>
          <Button disabled={!outcome || m.isPending} onClick={() => outcome && m.mutate({ id: booking.id, outcome, notes: notes.trim() || undefined }, { onError: (e) => setError(bookingErrorMessage(e)) })}>
            {m.isPending && <Loader2Icon className="animate-spin" />} Save outcome
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
