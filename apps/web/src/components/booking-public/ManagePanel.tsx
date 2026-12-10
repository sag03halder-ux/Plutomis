"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircleIcon, Loader2Icon, VideoIcon, XCircleIcon } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { publicBookingApi, PublicApiError, type ManagedBooking, type PublicPage, type PublicSlot } from "@/lib/api/booking-public-api";
import { API_URL } from "@/lib/auth-api";
import { browserTimeZone, formatClock, formatDayLong, localDateOf } from "@/lib/calendar-time";
import { prefersHour12, publicErrorMessage } from "@/lib/public-booking";
import { zoneShort } from "@/lib/booking-public-media";
import { cn } from "@/lib/utils";
import { BookingPageHero } from "./BookingPageHero";
import { BookingCard } from "./BookingPageView";
import { AddToCalendar, CheckBadge } from "./Confirmation";
import { usePageLayout } from "./layout";
import { ZoneControls } from "./MeetingCard";
import { LocationIcon, STEP_IN, StepHeading, locationLabel } from "./parts";
import { InvalidLink, LoadFailed, PublicLoading, PublicShell } from "./PublicShell";
import { TimeChooser, type RangeResult } from "./TimeChooser";

const hostPage = (host: string): PublicPage["page"] => ({ title: null, intro: null, accent: "primary", host_name: host, headline: null, about: null, cover_preset: null, photo_url: null, cover_url: null, logo_url: null, links: [] });

/** The visitor's own page: the meeting, and a way to move or cancel it, reached by the manage link. */
export function ManagePanel({ token }: { token: string }) {
  const qc = useQueryClient();
  const layout = usePageLayout();
  const q = useQuery({ queryKey: ["public-manage", token], retry: false, staleTime: 0, queryFn: ({ signal }) => publicBookingApi.manage(token, signal) });
  const [tz, setTz] = useState(() => browserTimeZone());
  const [hour12, setHour12] = useState(() => prefersHour12());
  const [mode, setMode] = useState<"view" | "move">("view");
  const [slot, setSlot] = useState<PublicSlot | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const key = useRef(0);

  if (q.isPending) return <PublicLoading label="Loading your meeting" />;
  if (q.isError) {
    if (q.error instanceof PublicApiError && q.error.notFound) return <InvalidLink />;
    return <LoadFailed title="Your meeting" what="your meeting" onRetry={() => void q.refetch()} />;
  }

  const b: ManagedBooking = q.data.booking;
  const start = Date.parse(b.starts_at);
  const end = Date.parse(b.ends_at);
  const cancelled = b.status === "cancelled";
  const host = b.host ?? "the host";

  const loadRange = async (range: { from: string; to: string }, zone: string): Promise<RangeResult> => {
    const r = await publicBookingApi.manageSlots(token, { ...range, attendee_timezone: zone });
    return { slots: r.slots, degraded: r.provider_degraded, linkOnlyUrl: r.link_only_url };
  };

  const move = async () => {
    if (!slot) return;
    setBusy(true);
    setMessage(null);
    try {
      await publicBookingApi.manageReschedule(token, { starts_at: slot.starts_at, slot_token: slot.slot_token });
      await qc.invalidateQueries({ queryKey: ["public-manage", token] });
      setMode("view");
      setSlot(null);
      setMessage({ kind: "ok", text: "Your meeting was moved. Add the new time to your calendar below." });
    } catch (err) {
      if (err instanceof PublicApiError && err.slotGone) {
        setSlot(null);
        setRefresh((n) => n + 1);
        key.current += 1;
      }
      setMessage({ kind: "error", text: err instanceof PublicApiError ? publicErrorMessage(err) : "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await publicBookingApi.manageCancel(token, { reason: reason.trim() || undefined });
      await qc.invalidateQueries({ queryKey: ["public-manage", token] });
      setCancelOpen(false);
      setMessage({ kind: "ok", text: "Your meeting was cancelled. The host has been told." });
    } catch (err) {
      setCancelOpen(false);
      setMessage({ kind: "error", text: err instanceof PublicApiError ? publicErrorMessage(err) : "Something went wrong. Please try again." });
    } finally {
      setBusy(false);
    }
  };

  const phone = layout === "phone";
  return (
    <PublicShell title="Your meeting">
      <div className={cn("mx-auto flex w-full flex-1 flex-col", layout === "desktop" && "max-w-3xl")}>
        <BookingCard>
          <BookingPageHero page={hostPage(host)} apiBase={API_URL} variant="done" />
          <div className={cn("flex-1", phone ? "px-5 pb-8 pt-5" : "px-8 pb-10 pt-6")} data-testid="manage-panel">
            <div className="mx-auto max-w-xl">
              <div className="flex flex-col items-center text-center">
                {cancelled ? <span className="flex size-16 items-center justify-center rounded-full bg-secondary text-muted-foreground"><XCircleIcon className="size-8" aria-hidden /></span> : <CheckBadge />}
                <StepHeading as="h1" className="mt-5 text-2xl">{cancelled ? "This meeting was cancelled" : "Your meeting"}</StepHeading>
                <p className="mt-1.5 text-sm text-muted-foreground">{q.data.meeting_type.name} with {host}</p>
              </div>

              {message && (
                <Alert className="mt-5 rounded-xl" variant={message.kind === "error" ? "destructive" : "default"} role={message.kind === "error" ? "alert" : "status"}>
                  {message.kind === "error" && <AlertCircleIcon className="size-4" />}
                  <AlertDescription>{message.text}</AlertDescription>
                </Alert>
              )}

              <div className="mt-6 space-y-4 rounded-2xl border bg-card p-5 text-sm shadow-sm">
                <div>
                  <p className="text-xs font-medium text-muted-foreground">When</p>
                  <p className={cn("font-semibold", cancelled && "line-through")}>{formatDayLong(localDateOf(start, tz))}</p>
                  <p className={cn("tabular-nums", cancelled && "line-through")}>{formatClock(start, tz, hour12)} to {formatClock(end, tz, hour12)} <span className="text-muted-foreground">{zoneShort(start, tz)}</span></p>
                  <p className="text-xs text-muted-foreground">{tz.replace(/_/g, " ")}</p>
                </div>
                {!cancelled && (
                  <>
                    <div className="border-t" />
                    <div className="flex items-start gap-3">
                      <LocationIcon kind={b.location.kind} className="mt-0.5 text-muted-foreground" />
                      <div>
                        <p className="text-xs font-medium text-muted-foreground">Where</p>
                        <p className="font-semibold">{locationLabel(b.location.kind)}</p>
                        {!b.meet_url && b.location.kind !== "meet" && b.location.value && <p className="break-words text-foreground/80">{b.location.value}</p>}
                        {safeExternalUrl(b.meet_url) && <Button asChild variant="outline" size="sm" className="mt-2 rounded-lg"><a href={safeExternalUrl(b.meet_url) ?? undefined} target="_blank" rel="noopener noreferrer"><VideoIcon /> Join with Google Meet</a></Button>}
                      </div>
                    </div>
                  </>
                )}
                <div className="border-t pt-4"><ZoneControls tz={tz} onTz={setTz} hour12={hour12} onHour12={setHour12} /></div>
              </div>

              {mode === "view" ? (
                <div className={cn("mt-6 space-y-5", STEP_IN)}>
                  {!cancelled && <AddToCalendar booking={b} />}
                  {!cancelled && (
                    <div className="flex flex-wrap gap-2">
                      {b.can_reschedule && <Button className="h-11 rounded-xl" onClick={() => { setMode("move"); setMessage(null); }}>Move to another time</Button>}
                      {b.can_cancel && <Button variant="outline" className="h-11 rounded-xl text-destructive hover:text-destructive" onClick={() => setCancelOpen(true)}>Cancel meeting</Button>}
                    </div>
                  )}
                  {!cancelled && !b.can_reschedule && b.can_cancel && <p className="text-xs text-muted-foreground">{b.reschedules_left === 0 ? "This meeting was already moved twice, so it cannot be moved again here. Ask the host, or cancel it." : "This meeting is still being confirmed, so it cannot be moved yet."}</p>}
                  {!cancelled && !b.can_cancel && <p className="text-xs text-muted-foreground">This meeting has started or is over, so it can no longer be changed here.</p>}
                </div>
              ) : (
                <div className="mt-8 space-y-5 border-t pt-6">
                  <TimeChooser scope={`manage:${token.slice(0, 8)}`} tz={tz} hour12={hour12} loadRange={loadRange} selected={slot} onSelect={setSlot} refreshKey={refresh} heading="Pick a new time" hostName={host} />
                  {slot && (
                    <p className="rounded-xl bg-muted/60 px-4 py-3 text-sm" aria-live="polite">
                      New time: <span className="font-medium">{formatDayLong(localDateOf(Date.parse(slot.starts_at), tz))}, {formatClock(Date.parse(slot.starts_at), tz, hour12)} {zoneShort(Date.parse(slot.starts_at), tz)}</span>
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <Button className="h-11 rounded-xl" disabled={!slot || busy} onClick={() => void move()}>{busy && <Loader2Icon className="animate-spin" />} Confirm new time</Button>
                    <Button variant="ghost" className="h-11 rounded-xl" disabled={busy} onClick={() => { setMode("view"); setSlot(null); }}>Keep the current time</Button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </BookingCard>
      </div>

      <AlertDialog open={cancelOpen} onOpenChange={setCancelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel this meeting?</AlertDialogTitle>
            <AlertDialogDescription>{host} is told and the time becomes free again.</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="mp-reason">Reason (optional)</Label>
            <Textarea id="mp-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Keep meeting</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); void cancel(); }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {busy && <Loader2Icon className="animate-spin" />} Cancel meeting
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PublicShell>
  );
}
