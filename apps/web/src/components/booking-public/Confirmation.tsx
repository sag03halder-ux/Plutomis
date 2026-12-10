"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { Link } from "react-router-dom";
import { CalendarPlusIcon, ClockIcon, DownloadIcon, SettingsIcon, VideoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FOCUS_RING } from "@/components/calendar/calendar-ui";
import { publicUrl, type PublicBooking } from "@/lib/api/booking-public-api";
import { eventOf, googleCalendarUrl, outlookCalendarUrl } from "@/lib/booking-calendar-links";
import { canonicalZone, formatClock, formatDayLong, localDateOf } from "@/lib/calendar-time";
import { zoneShort } from "@/lib/booking-public-media";
import { cn } from "@/lib/utils";
import { LocationIcon, STEP_IN, StepHeading, locationLabel } from "./parts";

/** A check that draws itself: a filled disc with a ring that rings out once, then the tick. Reduced motion shows it finished. */
export function CheckBadge({ className }: { className?: string }) {
  return (
    <span className={cn("relative inline-flex size-16 items-center justify-center", className)} data-testid="check-badge">
      <span className="bk-ring absolute inset-0 rounded-full border-2 border-primary" aria-hidden />
      <span className="bk-pop flex size-16 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-[0_10px_30px_-8px_hsl(var(--primary)/0.7)]">
        <svg viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path className="bk-check" pathLength="34" d="M5.5 12.8l4.2 4.2L18.8 7.8" />
        </svg>
      </span>
    </span>
  );
}

function TimeRow({ label, tz, start, end, hour12 }: { label: string; tz: string; start: number; end: number; hour12: boolean }) {
  return (
    <div className="flex items-start gap-3">
      <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="font-semibold">{formatDayLong(localDateOf(start, tz))}</p>
        <p className="tabular-nums">{formatClock(start, tz, hour12)} to {formatClock(end, tz, hour12)} <span className="text-muted-foreground">{zoneShort(start, tz)}</span></p>
        <p className="text-xs text-muted-foreground">{tz.replace(/_/g, " ")}</p>
      </div>
    </div>
  );
}

/** Google and Outlook open a pre-filled new event; Apple and everything else get the .ics file. */
export function AddToCalendar({ booking, preview, className }: { booking: PublicBooking; preview?: boolean; className?: string }) {
  const event = eventOf(booking);
  const inert = preview ? { "aria-disabled": true, tabIndex: -1, onClick: (e: React.MouseEvent) => e.preventDefault() } : {};
  const calBtn = "h-11 justify-start gap-2.5 rounded-xl bg-card px-4 text-sm font-medium";
  return (
    <section aria-labelledby="bk-addcal" className={className}>
        <h3 id="bk-addcal" className="mb-2.5 text-sm font-semibold">Add to calendar</h3>
        <div className="grid gap-2 sm:grid-cols-3">
          <Button asChild variant="outline" className={calBtn}>
            <a href={googleCalendarUrl(event)} target="_blank" rel="noopener noreferrer" {...inert}><CalendarPlusIcon /> Google</a>
          </Button>
          <Button asChild variant="outline" className={calBtn}>
            <a href={outlookCalendarUrl(event)} target="_blank" rel="noopener noreferrer" {...inert}><CalendarPlusIcon /> Outlook</a>
          </Button>
          <Button asChild variant="outline" className={calBtn}>
            <a href={publicUrl(booking.ics_path)} download="meeting.ics" {...inert}><DownloadIcon /> Apple or other</a>
          </Button>
        </div>
    </section>

  );
}

interface Props {
  booking: PublicBooking;
  hostName: string;
  tz: string;
  hour12: boolean;
  /** the host's own zone, when it is known; shown only when it differs from the visitor's */
  hostTimeZone?: string | null;
  /** the settings preview shows the screen with sample data and leaves the links inert */
  preview?: boolean;
}

/** "You are booked", the time in the visitor's zone (and the host's when it differs), where, and a way into any calendar. */
export function Confirmation({ booking, hostName, tz, hour12, hostTimeZone, preview }: Props) {
  const start = Date.parse(booking.starts_at);
  const end = Date.parse(booking.ends_at);
  const received = booking.status === "received";
  const hostZone = hostTimeZone ?? booking.host_timezone ?? null;
  const showHost = !!hostZone && canonicalZone(hostZone) !== canonicalZone(tz);
  const inert = preview ? { "aria-disabled": true, tabIndex: -1, onClick: (e: React.MouseEvent) => e.preventDefault() } : {};

  return (
    <div className={cn("mx-auto w-full max-w-xl", STEP_IN)} data-testid="booking-confirmation" role="status">
      <div className="flex flex-col items-center text-center">
        <CheckBadge />
        <StepHeading focusOnMount className="mt-5 text-balance text-2xl">{received ? "We received your booking" : `You are booked with ${hostName}`}</StepHeading>
        <p className="mt-1.5 text-sm text-muted-foreground">
          {received ? `${hostName} will confirm it shortly. You will get an email.` : `${booking.meeting_type ?? "Your meeting"} is booked. Add it to your calendar below.`}
        </p>
      </div>

      <div className="mt-7 space-y-4 rounded-2xl border bg-card p-5 text-sm shadow-sm">
        <TimeRow label={showHost ? "Your time" : "When"} tz={tz} start={start} end={end} hour12={hour12} />
        {showHost && (
          <>
            <div className="border-t" />
            <TimeRow label={`${hostName}'s time`} tz={hostZone!} start={start} end={end} hour12={hour12} />
          </>
        )}
        {(booking.meet_url || booking.location.value || booking.location.kind) && (
          <>
            <div className="border-t" />
            <div className="flex items-start gap-3">
              <LocationIcon kind={booking.location.kind} className="mt-0.5 text-muted-foreground" />
              <div className="min-w-0">
                <p className="text-xs font-medium text-muted-foreground">Where</p>
                <p className="font-semibold">{locationLabel(booking.location.kind)}</p>
                {!booking.meet_url && booking.location.kind !== "meet" && booking.location.value && <p className="break-words text-foreground/80">{booking.location.value}</p>}
                {safeExternalUrl(booking.meet_url) && (
                  <Button asChild variant="outline" size="sm" className="mt-2 rounded-lg"><a href={safeExternalUrl(booking.meet_url) ?? undefined} target="_blank" rel="noopener noreferrer" {...inert}><VideoIcon /> Join with Google Meet</a></Button>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {booking.confirmation_message && (
        <blockquote className="mt-4 whitespace-pre-wrap break-words rounded-2xl border-l-4 border-primary/50 bg-muted/50 px-5 py-4 text-left text-sm leading-relaxed text-foreground/85">
          {booking.confirmation_message}
        </blockquote>
      )}

      <AddToCalendar booking={booking} preview={preview} className="mt-6" />

      {booking.manage_token && (
        <div className="mt-6 flex flex-col items-center gap-1 border-t pt-5 text-center">
          <Link to={`/m/${booking.manage_token}`} className={cn("inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground", FOCUS_RING)} {...(preview ? { onClick: (e: React.MouseEvent) => e.preventDefault() } : {})}>
            <SettingsIcon className="size-4" aria-hidden /> Manage booking
          </Link>
          <p className="max-w-sm text-xs text-muted-foreground">Move or cancel it from there. Keep this link: it is the only way to change the meeting without asking {hostName}.</p>
        </div>
      )}
    </div>
  );
}
