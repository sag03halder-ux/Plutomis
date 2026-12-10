"use client";

import { useEffect, useMemo, useRef } from "react";
import { AlertTriangleIcon, CheckIcon, CircleHelpIcon, VideoIcon, VideoOffIcon, XIcon } from "lucide-react";
import type { Booking } from "@/lib/api/booking-api";
import { gridScrollTarget, inviteState, layoutLanes, meetingLink, nowPosition, segmentsForDate, statusMeta, type BusyBlock } from "@/lib/calendar-view";
import { clockShiftMinutes, formatClock, formatDayShort, minuteToClock, parseDate, weekdayShort, weekdayOf } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { FOCUS_RING, toneClasses } from "./calendar-ui";

/** How far above an hour line the grid is opened, so the hour label sitting on that line is not hidden under the sticky header. */
export const HOUR_LABEL_CLEARANCE_PX = 10;

export const HOUR_PX = 52;
const TOTAL_PX = HOUR_PX * 24;

interface Props {
  dates: string[];
  today: string;
  tz: string;
  nowMs: number;
  bookings: Booking[];
  /** busy time from the host's Google Calendar: drawn hatched with no title. Null when the server has none. */
  busy: BusyBlock[] | null;
  nameOfType: (id: string) => string;
  onOpen: (b: Booking) => void;
  onOpenDay?: (date: string) => void;
  /** the first working minute of the host whose hours the view follows, in the shown zone; null when unknown */
  workStartMin?: number | null;
}

/** The week and day views: one column per local day, wall clock hours down the side, overlapping meetings side by side. */
export function TimeGrid({ dates, today, tz, nowMs, bookings, busy, nameOfType, onOpen, onOpenDay, workStartMin = null }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const columns = useMemo(
    () =>
      dates.map((date) => ({
        date,
        laid: layoutLanes(segmentsForDate(bookings, date, tz)),
        busy: busy ? segmentsForDate(busy, date, tz) : [],
        now: nowPosition(nowMs, date, tz),
        shift: clockShiftMinutes(date, tz),
      })),
    [dates, bookings, busy, tz, nowMs],
  );

  // Open at the working day: one hour before the host's first working hour, never at the small hours because of one early meeting.
  // Earlier hours are one scroll away. Re-aimed when the visible days or the hours the view follows change, not on every refetch.
  const firstKey = `${columns.map((c) => c.date).join("|")}@${workStartMin ?? "none"}`;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // a few pixels short of the hour line: the line's label is centred on it, and the sticky day header would cover its top half
    el.scrollTop = Math.max(0, (gridScrollTarget(workStartMin) / 60) * HOUR_PX - HOUR_LABEL_CLEARANCE_PX);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstKey]);

  const narrow = dates.length > 1;
  const labelCol = "3.25rem";
  const gridCols = { gridTemplateColumns: `${labelCol} repeat(${dates.length}, minmax(${narrow ? "7.5rem" : "0"}, 1fr))` };

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div ref={scroller} className="max-h-[max(26rem,calc(100vh-13rem))] min-h-[24rem] overflow-auto" role="region" aria-label={dates.length === 1 ? "Day schedule" : "Week schedule"} tabIndex={0}>
        <div className="min-w-fit" style={narrow ? { minWidth: `calc(${labelCol} + ${dates.length} * 7.5rem)` } : undefined}>
          {/* header */}
          <div className="sticky top-0 z-20 grid border-b bg-card" style={gridCols} role="row">
            <div className="border-r" aria-hidden />
            {columns.map((c) => {
              const { d } = parseDate(c.date);
              const isToday = c.date === today;
              return (
                <div key={c.date} role="columnheader" className="flex min-w-0 flex-col items-center gap-0.5 border-r px-1 py-2 last:border-r-0">
                  <button
                    type="button"
                    disabled={!onOpenDay}
                    onClick={() => onOpenDay?.(c.date)}
                    aria-label={`${formatDayShort(c.date)}${isToday ? ", today" : ""}. Open the day`}
                    className={cn("flex flex-col items-center rounded-md px-2 py-0.5 text-xs", onOpenDay && "hover:bg-muted", FOCUS_RING)}
                  >
                    <span className="text-muted-foreground">{weekdayShort(weekdayOf(c.date))}</span>
                    <span className={cn("mt-0.5 flex size-7 items-center justify-center rounded-full text-sm font-semibold tabular-nums", isToday && "bg-primary text-primary-foreground")}>{d}</span>
                  </button>
                  {c.shift !== 0 && (
                    <span className="rounded-full bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300" title="The clock changes on this day, so it has a different number of hours">
                      Clocks {c.shift > 0 ? "forward" : "back"} {Math.abs(c.shift) === 60 ? "1 h" : `${Math.abs(c.shift)} min`}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {/* body */}
          <div className="relative grid" style={{ ...gridCols, height: TOTAL_PX }}>
            <div className="relative border-r" aria-hidden>
              {Array.from({ length: 24 }, (_, h) => (
                <div key={h} className="absolute right-1.5 -translate-y-1/2 text-[11px] tabular-nums text-muted-foreground" style={{ top: h * HOUR_PX }}>
                  {h === 0 ? "" : minuteToClock(h * 60)}
                </div>
              ))}
            </div>
            {columns.map((c) => (
              <div key={c.date} className="relative border-r last:border-r-0" role="gridcell" aria-label={formatDayShort(c.date)}>
                {Array.from({ length: 24 }, (_, h) => (
                  <div key={h} className="absolute inset-x-0 border-t border-border/60" style={{ top: h * HOUR_PX }} aria-hidden />
                ))}
                {c.busy.map((s, i) => (
                  <div
                    key={`b${i}`}
                    className="pointer-events-none absolute inset-x-0.5 rounded-sm border border-dashed border-muted-foreground/30 bg-[repeating-linear-gradient(135deg,transparent,transparent_5px,hsl(var(--muted-foreground)/0.12)_5px,hsl(var(--muted-foreground)/0.12)_9px)]"
                    style={{ top: (s.startMin / 60) * HOUR_PX, height: Math.max(((s.endMin - s.startMin) / 60) * HOUR_PX, 8) }}
                    aria-label={s.item.title ? `${s.item.title}, busy in Google Calendar` : "Busy in Google Calendar"}
                  >
                    {s.item.title && <span className="block truncate px-1 text-[10px] text-muted-foreground">{s.item.title}</span>}
                  </div>
                ))}
                {c.laid.map((l) => (
                  <EventBlock key={l.item.id} laid={l} tz={tz} typeName={nameOfType(l.item.meeting_type_id)} onOpen={onOpen} />
                ))}
                {c.now !== null && (
                  <div className="pointer-events-none absolute inset-x-0 z-10 flex items-center" style={{ top: (c.now / 60) * HOUR_PX }} aria-hidden>
                    <span className="-ml-1 size-2 rounded-full bg-red-500" />
                    <span className="h-px flex-1 bg-red-500" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function EventBlock({ laid, tz, typeName, onOpen }: { laid: ReturnType<typeof layoutLanes<Booking>>[number]; tz: string; typeName: string; onOpen: (b: Booking) => void }) {
  const b = laid.item;
  const meta = statusMeta(b.status);
  const link = meetingLink(b);
  const invite = b.status === "confirmed" || b.status === "needs_attention" ? inviteState(b) : null;
  const t = toneClasses(meta.tone);
  const top = (laid.startMin / 60) * HOUR_PX;
  const height = Math.max(((laid.endMin - laid.startMin) / 60) * HOUR_PX - 2, 18);
  const width = 100 / laid.lanes;
  const time = `${formatClock(Date.parse(b.starts_at), tz)} to ${formatClock(Date.parse(b.ends_at), tz)}`;
  const short = height < 40;
  return (
    <button
      type="button"
      onClick={() => onOpen(b)}
      aria-label={`${time}, ${b.attendee.name}, ${typeName}, ${meta.label}${invite && invite.kind !== "no_invite" ? `, ${invite.label.toLowerCase()}` : ""}${link.kind === "link" ? ", has a meeting link" : link.kind === "missing" || link.kind === "missing_no_calendar" ? ", no meeting link" : ""}. Open details`}
      title={`${time} ${b.attendee.name}\n${typeName}, ${meta.label}${invite ? `\n${invite.label}` : ""}${link.kind === "link" ? "\nMeeting link ready" : link.kind === "missing" || link.kind === "missing_no_calendar" ? "\nNo meeting link" : ""}`}
      className={cn(
        "absolute overflow-hidden rounded-md border border-l-4 bg-card px-1.5 py-0.5 text-left text-xs shadow-sm transition-colors hover:bg-muted",
        FOCUS_RING,
        b.status === "confirmed" && "border-l-primary bg-primary/10 hover:bg-primary/15",
        b.status === "pending" && "border-l-blue-500 bg-[repeating-linear-gradient(135deg,transparent,transparent_6px,hsl(var(--primary)/0.10)_6px,hsl(var(--primary)/0.10)_10px)]",
        b.status === "rescheduled" && "border-l-blue-500 bg-blue-500/10",
        b.status === "completed" && "border-l-emerald-500 bg-emerald-500/10",
        b.status === "no_show" && "border-l-red-500 bg-red-500/10",
        b.status === "needs_attention" && "border-amber-500/60 border-l-amber-500 bg-amber-500/10",
        b.status === "cancelled" && "border-l-slate-400 bg-muted/60 text-muted-foreground line-through",
      )}
      style={{ top, height, left: `calc(${laid.lane * width}% + 2px)`, width: `calc(${width}% - 4px)` }}
    >
      <span className="flex items-center gap-1">
        {b.status === "needs_attention" && <AlertTriangleIcon className="size-3 shrink-0 text-amber-600" aria-hidden />}
        <span className="truncate font-medium">{b.attendee.name}</span>
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          {invite?.kind === "accepted" && <CheckIcon className="size-3 shrink-0 text-emerald-600" aria-hidden />}
          {invite?.kind === "declined" && <XIcon className="size-3 shrink-0 text-red-600" aria-hidden />}
          {invite?.kind === "maybe" && <CircleHelpIcon className="size-3 shrink-0 text-amber-600" aria-hidden />}
          {link.kind === "link" && <VideoIcon className="size-3 shrink-0 text-primary" aria-hidden />}
          {(link.kind === "missing" || link.kind === "missing_no_calendar") && <VideoOffIcon className="size-3 shrink-0 text-amber-600" aria-hidden />}
        </span>
      </span>
      {!short && (
        <>
          <span className="block truncate tabular-nums text-muted-foreground">{time}</span>
          {height > 62 && <span className="block truncate text-muted-foreground">{typeName}</span>}
        </>
      )}
      <span className={cn("sr-only", t.chip)}>{meta.label}</span>
    </button>
  );
}
