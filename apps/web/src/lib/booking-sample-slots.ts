/**
 * Made-up open times for the host's settings preview. They are generated here, labelled as a preview on screen, never sent
 * anywhere and never bookable. Weekdays 9:00 to 17:00 in the viewer's zone, with a few gaps so the list looks like a real day.
 * Tested in __tests__/booking-sample-slots.test.ts.
 */
import type { PublicSlot } from "@/lib/api/booking-public-api";
import { addDays, dayBounds, localDateOf, MS_MINUTE, weekdayOf, wallToUtc } from "@/lib/calendar-time";
import { hashString } from "@/lib/booking-public-media";

export function sampleSlots(range: { from: string; to: string }, tz: string, durationMin: number, now = Date.now()): PublicSlot[] {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const step = Math.max(15, durationMin >= 45 ? durationMin : 30);
  const out: PublicSlot[] = [];
  let date = localDateOf(from, tz);
  for (let guard = 0; guard < 70 && dayBounds(date, tz).start < to; guard++, date = addDays(date, 1)) {
    const wd = weekdayOf(date);
    if (wd > 5 || hashString(`day-${date}`) % 7 === 0) continue;
    for (let minute = 9 * 60; minute + durationMin <= 17 * 60; minute += step) {
      if (hashString(`${date}-${minute}`) % 5 === 0) continue;
      const start = wallToUtc(date, minute, tz);
      if (start <= now + 60 * MS_MINUTE || start < from || start >= to) continue;
      const hh = String(Math.floor(minute / 60)).padStart(2, "0");
      const mm = String(minute % 60).padStart(2, "0");
      out.push({ starts_at: new Date(start).toISOString(), ends_at: new Date(start + durationMin * MS_MINUTE).toISOString(), slot_token: `sample-${start}`, local: { zone: tz, date, time: `${hh}:${mm}` } });
    }
  }
  return out;
}
