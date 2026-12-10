"use client";

import { useMemo } from "react";
import type { Booking } from "@/lib/api/booking-api";
import { bucketByDate, statusMeta } from "@/lib/calendar-view";
import { formatClock, formatDayShort, isSameMonth, parseDate, weekdayOf, weekdayShort } from "@/lib/calendar-time";
import { cn } from "@/lib/utils";
import { FOCUS_RING, toneClasses } from "./calendar-ui";

const MAX_CHIPS = 3;

interface Props {
  dates: string[];
  anchor: string;
  today: string;
  tz: string;
  bookings: Booking[];
  nameOfType: (id: string) => string;
  onOpen: (b: Booking) => void;
  onOpenDay: (date: string) => void;
}

/** Six weeks of day cells. Meetings are chips with the time and the attendee; busy time from Google is not drawn here (see the week and day views). */
export function MonthView({ dates, anchor, today, tz, bookings, nameOfType, onOpen, onOpenDay }: Props) {
  const byDate = useMemo(() => bucketByDate(bookings, dates, tz), [bookings, dates, tz]);
  return (
    <div role="grid" aria-label="Month" className="overflow-hidden rounded-xl border bg-card">
      <div role="row" className="grid grid-cols-7 border-b bg-muted/40">
        {dates.slice(0, 7).map((d) => (
          <div key={d} role="columnheader" className="px-2 py-2 text-center text-xs font-medium text-muted-foreground">
            {weekdayShort(weekdayOf(d))}
          </div>
        ))}
      </div>
      {Array.from({ length: 6 }, (_, row) => (
        <div role="row" key={row} className="grid grid-cols-7 [&:not(:last-child)]:border-b">
          {dates.slice(row * 7, row * 7 + 7).map((d, col) => {
            const items = byDate.get(d) ?? [];
            const inMonth = isSameMonth(d, anchor);
            const isToday = d === today;
            const { d: dayNum } = parseDate(d);
            return (
              <div
                key={d}
                role="gridcell"
                className={cn("min-h-[5.5rem] min-w-0 p-1 sm:min-h-[7.5rem] sm:p-1.5", col < 6 && "border-r", !inMonth && "bg-muted/30")}
              >
                <button
                  type="button"
                  onClick={() => onOpenDay(d)}
                  aria-label={`${formatDayShort(d)}, ${items.length === 0 ? "no meetings" : `${items.length} meeting${items.length === 1 ? "" : "s"}`}. Open the day`}
                  aria-current={isToday ? "date" : undefined}
                  className={cn(
                    "mb-1 flex size-6 items-center justify-center rounded-full text-xs font-medium tabular-nums transition-colors hover:bg-muted",
                    FOCUS_RING,
                    !inMonth && "text-muted-foreground",
                    isToday && "bg-primary text-primary-foreground hover:bg-primary/90",
                  )}
                >
                  {dayNum}
                </button>
                <ul className="hidden space-y-0.5 sm:block">
                  {items.slice(0, MAX_CHIPS).map((b) => (
                    <li key={b.id}>
                      <MonthChip booking={b} tz={tz} typeName={nameOfType(b.meeting_type_id)} onOpen={onOpen} />
                    </li>
                  ))}
                  {items.length > MAX_CHIPS && (
                    <li>
                      <button type="button" onClick={() => onOpenDay(d)} className={cn("w-full rounded px-1.5 py-0.5 text-left text-xs text-muted-foreground hover:bg-muted hover:text-foreground", FOCUS_RING)}>
                        +{items.length - MAX_CHIPS} more
                      </button>
                    </li>
                  )}
                </ul>
                {/* On a phone the cell is too narrow for chips: a count that opens the day */}
                {items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onOpenDay(d)}
                    aria-label={`${items.length} meeting${items.length === 1 ? "" : "s"} on ${formatDayShort(d)}. Open the day`}
                    className={cn("mx-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/10 px-1 text-[11px] font-semibold tabular-nums text-primary sm:hidden", FOCUS_RING)}
                  >
                    {items.length}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function MonthChip({ booking, tz, typeName, onOpen }: { booking: Booking; tz: string; typeName: string; onOpen: (b: Booking) => void }) {
  const meta = statusMeta(booking.status);
  const dim = booking.status === "cancelled";
  const t = toneClasses(meta.tone);
  const time = formatClock(Date.parse(booking.starts_at), tz);
  return (
    <button
      type="button"
      onClick={() => onOpen(booking)}
      title={`${time} ${booking.attendee.name}, ${typeName}, ${meta.label}`}
      aria-label={`${time}, ${booking.attendee.name}, ${typeName}, ${meta.label}. Open details`}
      className={cn(
        "flex w-full min-w-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-xs transition-colors hover:bg-muted",
        FOCUS_RING,
        booking.status === "needs_attention" && "bg-amber-500/10",
        dim && "text-muted-foreground line-through",
      )}
    >
      <span className={cn("size-1.5 shrink-0 rounded-full", t.dot)} aria-hidden />
      <span className="shrink-0 tabular-nums text-muted-foreground">{time}</span>
      <span className="truncate font-medium">{booking.attendee.name}</span>
    </button>
  );
}
