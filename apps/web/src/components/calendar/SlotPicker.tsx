"use client";

import { safeExternalUrl } from "@/lib/safe-link";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircleIcon, CalendarOffIcon, ExternalLinkIcon, Loader2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { bookingApi, type Slot } from "@/lib/api/booking-api";
import { formatClock, formatDayShort, formatInstant, localDateOf, zoneAbbreviation } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { FOCUS_RING } from "./calendar-ui";

const STEP_DAYS = 14;
const MAX_DAYS = 56;

interface Props {
  meetingTypeId: string | null;
  /** the zone the times are shown in (the attendee's) */
  tz: string;
  /** the host's own zone, shown as a second line when it differs */
  hostTz?: string | null;
  excludeBookingId?: string;
  value: Slot | null;
  onChange: (slot: Slot | null) => void;
  /** bumped by the parent after a 409 so the list is fetched again */
  refreshKey?: number;
}

/** Valid start times from the booking engine, by day, in the attendee's zone. Nothing here is computed in the browser. */
export function SlotPicker({ meetingTypeId, tz, hostTz, excludeBookingId, value, onChange, refreshKey = 0 }: Props) {
  const { workspaceId } = useWorkspace();
  const [days, setDays] = useState(STEP_DAYS);
  const [day, setDay] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["booking", workspaceId, "slots", meetingTypeId, tz, excludeBookingId ?? null, days, refreshKey],
    enabled: !!workspaceId && !!meetingTypeId,
    retry: false,
    staleTime: 0,
    queryFn: ({ signal }) => {
      const from = new Date(Date.now() + 60_000).toISOString();
      const to = new Date(Date.now() + days * 86_400_000).toISOString();
      return bookingApi.slots({ meeting_type_id: meetingTypeId!, from, to, attendee_timezone: tz, exclude_booking_id: excludeBookingId, limit: 500 }, signal);
    },
  });

  const slots = useMemo<Slot[]>(() => (q.data?.mode === "slots" ? q.data.slots : []), [q.data]);
  const byDay = useMemo(() => {
    const map = new Map<string, Slot[]>();
    for (const s of slots) {
      const d = localDateOf(Date.parse(s.starts_at), tz);
      map.set(d, [...(map.get(d) ?? []), s]);
    }
    return map;
  }, [slots, tz]);
  const dayList = useMemo(() => [...byDay.keys()].sort(), [byDay]);

  // keep a selected day that still has times; otherwise the day of the chosen slot, else the first day
  useEffect(() => {
    if (day && byDay.has(day)) return;
    const chosen = value ? localDateOf(Date.parse(value.starts_at), tz) : null;
    setDay(chosen && byDay.has(chosen) ? chosen : dayList[0] ?? null);
  }, [byDay, dayList, day, value, tz]);

  // a chosen slot that is no longer offered is dropped
  useEffect(() => {
    if (value && q.data && !q.isFetching && !slots.some((s) => s.starts_at === value.starts_at)) onChange(null);
  }, [slots, value, q.data, q.isFetching, onChange]);

  if (!meetingTypeId) return <p className="text-sm text-muted-foreground">Choose a meeting type to see open times.</p>;

  if (q.isPending) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading open times">
        <div className="flex gap-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-14 w-16" />)}</div>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
      </div>
    );
  }

  if (q.isError) {
    return (
      <Alert variant="destructive">
        <AlertCircleIcon className="size-4" />
        <AlertTitle>We could not load open times</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center gap-3">
          {(q.error as Error).message}
          <Button type="button" size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button>
        </AlertDescription>
      </Alert>
    );
  }

  const data = q.data!;
  if (data.mode === "link_only") {
    return (
      <Alert>
        <ExternalLinkIcon className="size-4" />
        <AlertTitle>This meeting type is booked on another page</AlertTitle>
        <AlertDescription>
          It uses an external booking link, so there are no times to pick here. <a className="font-medium underline underline-offset-2" href={safeExternalUrl(data.url) ?? undefined} target="_blank" rel="noopener noreferrer">Open the booking page</a>
        </AlertDescription>
      </Alert>
    );
  }

  const degraded = data.provider_degraded;
  const revoked = degraded && data.degraded_reason === "auth_revoked";
  const todaySlots = day ? byDay.get(day) ?? [] : [];
  const hostDiffers = !!hostTz && hostTz !== tz;

  return (
    <div className="space-y-3">
      {degraded && (
        <Alert variant={revoked ? "destructive" : "default"} className={cn(!revoked && "border-amber-500/40 bg-amber-500/5")}>
          <AlertCircleIcon className="size-4" />
          <AlertTitle>{revoked ? "Booking is paused for this host" : "Google Calendar could not be fully checked"}</AlertTitle>
          <AlertDescription>
            {revoked
              ? "The host's Google Calendar needs to be reconnected, so no times are offered. This stops anyone from being double booked."
              : "These times come from Plutomis's own records. A conflict in Google Calendar is checked again when you confirm."}
          </AlertDescription>
        </Alert>
      )}

      {slots.length === 0 && !revoked ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
          <CalendarOffIcon className="size-6 text-muted-foreground" aria-hidden />
          <p className="text-sm font-medium">{data.degraded_reason === "no_schedule" ? "This host has no availability set" : `No open times in the next ${days} days`}</p>
          <p className="max-w-sm text-sm text-muted-foreground">
            {data.degraded_reason === "no_schedule" ? "Add weekly hours under Settings, Availability, then come back." : "Check the availability and the notice period, or look further ahead."}
          </p>
          {days < MAX_DAYS && data.degraded_reason !== "no_schedule" && (
            <Button type="button" size="sm" variant="outline" onClick={() => setDays((d) => Math.min(d + STEP_DAYS, MAX_DAYS))}>Look further ahead</Button>
          )}
        </div>
      ) : (
        slots.length > 0 && (
          <>
            <div role="radiogroup" aria-label="Day" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
              {dayList.map((d) => {
                const active = d === day;
                const [wd, num, mon] = formatDayShort(d).split(" ");
                return (
                  <button
                    key={d}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={`${formatDayShort(d)}, ${byDay.get(d)!.length} times`}
                    onClick={() => setDay(d)}
                    className={cn(
                      "flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-lg border text-xs transition-colors",
                      FOCUS_RING,
                      active ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                    )}
                  >
                    <span className={active ? "opacity-90" : "text-muted-foreground"}>{wd}</span>
                    <span className="text-base font-semibold tabular-nums leading-tight">{num}</span>
                    <span className={active ? "opacity-90" : "text-muted-foreground"}>{mon}</span>
                  </button>
                );
              })}
              {days < MAX_DAYS && (
                <Button type="button" variant="ghost" className="h-14 shrink-0 px-3 text-xs" onClick={() => setDays((d) => Math.min(d + STEP_DAYS, MAX_DAYS))} disabled={q.isFetching}>
                  {q.isFetching ? <Loader2Icon className="animate-spin" /> : "More days"}
                </Button>
              )}
            </div>

            <div role="radiogroup" aria-label={day ? `Times on ${formatDayShort(day)}` : "Times"} className="grid grid-cols-3 gap-2 sm:grid-cols-4">
              {todaySlots.map((s) => {
                const ms = Date.parse(s.starts_at);
                const active = value?.starts_at === s.starts_at;
                return (
                  <button
                    key={s.starts_at}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={formatInstant(ms, tz) + (hostDiffers ? `, ${formatClock(ms, hostTz!)} ${zoneAbbreviation(ms, hostTz!)} for the host` : "")}
                    onClick={() => onChange(active ? null : s)}
                    className={cn(
                      "flex min-h-9 flex-col items-center justify-center rounded-md border px-2 py-1 text-sm font-medium tabular-nums transition-colors",
                      FOCUS_RING,
                      active ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:border-primary/50 hover:bg-muted",
                    )}
                  >
                    {formatClock(ms, tz)}
                    {hostDiffers && <span className={cn("text-[10px] font-normal", active ? "opacity-90" : "text-muted-foreground")}>host {formatClock(ms, hostTz!)}</span>}
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Times are in {tz.replace(/_/g, " ")} ({zoneAbbreviation(Date.now(), tz)}).{hostDiffers ? ` The host's own time (${hostTz!.replace(/_/g, " ")}) is under each time.` : ""}
            </p>
          </>
        )
      )}
    </div>
  );
}

