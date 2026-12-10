/**
 * The availability editor's model: weekly windows per weekday, validation, and the date overrides list. Pure functions
 * (tested in __tests__/availability.test.ts). Windows are wall clock minutes in the schedule's own IANA zone, so they follow daylight
 * saving time by themselves.
 */
import type { ScheduleException, ScheduleWindow } from "@/lib/api/booking-api";
import { DATE_RE, minuteToClock } from "@/lib/calendar-time";

export interface DayWindow {
  start: number;
  end: number;
}

export type WeekModel = Record<number, DayWindow[]>; // 1 = Monday .. 7 = Sunday

export const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function toWeekModel(weekly: Pick<ScheduleWindow, "weekday" | "start_minute" | "end_minute">[]): WeekModel {
  const model: WeekModel = { 1: [], 2: [], 3: [], 4: [], 5: [], 6: [], 7: [] };
  for (const w of weekly) model[w.weekday]?.push({ start: w.start_minute, end: w.end_minute });
  for (const d of Object.keys(model)) model[Number(d)].sort((a, b) => a.start - b.start);
  return model;
}

export function fromWeekModel(model: WeekModel): { weekday: number; start_minute: number; end_minute: number }[] {
  const out: { weekday: number; start_minute: number; end_minute: number }[] = [];
  for (let d = 1; d <= 7; d++) for (const w of model[d] ?? []) out.push({ weekday: d, start_minute: w.start, end_minute: w.end });
  return out;
}

/** Monday to Friday, 09:00 to 17:00: where a new schedule starts. */
export function defaultWeek(): WeekModel {
  return { 1: [{ start: 540, end: 1020 }], 2: [{ start: 540, end: 1020 }], 3: [{ start: 540, end: 1020 }], 4: [{ start: 540, end: 1020 }], 5: [{ start: 540, end: 1020 }], 6: [], 7: [] };
}

/** An error text per weekday for a window that ends before it starts or overlaps the next one. */
export function weekErrors(model: WeekModel): Record<number, string> {
  const out: Record<number, string> = {};
  for (let d = 1; d <= 7; d++) {
    const list = [...(model[d] ?? [])].sort((a, b) => a.start - b.start);
    for (let i = 0; i < list.length; i++) {
      if (list[i].start >= list[i].end) {
        out[d] = `${minuteToClock(list[i].start)} to ${minuteToClock(list[i].end)}: the end must be after the start.`;
        break;
      }
      if (i > 0 && list[i].start < list[i - 1].end) {
        out[d] = `${minuteToClock(list[i - 1].start)} to ${minuteToClock(list[i - 1].end)} overlaps ${minuteToClock(list[i].start)} to ${minuteToClock(list[i].end)}.`;
        break;
      }
    }
  }
  return out;
}

/** Total open hours in a week, for the summary line. */
export function weeklyMinutes(model: WeekModel): number {
  let total = 0;
  for (let d = 1; d <= 7; d++) for (const w of model[d] ?? []) total += Math.max(w.end - w.start, 0);
  return total;
}

/** "Mon to Fri 09:00 to 17:00" style summary of the week, grouping consecutive days with the same hours. */
export function summarizeWeek(model: WeekModel): string {
  const key = (d: number) => (model[d] ?? []).map((w) => `${minuteToClock(w.start)} to ${minuteToClock(w.end)}`).join(", ");
  const short = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const parts: string[] = [];
  let d = 1;
  while (d <= 7) {
    const k = key(d);
    if (!k) {
      d++;
      continue;
    }
    let e = d;
    while (e < 7 && key(e + 1) === k) e++;
    parts.push(`${d === e ? short[d - 1] : `${short[d - 1]} to ${short[e - 1]}`} ${k}`);
    d = e + 1;
  }
  return parts.length ? parts.join("; ") : "No open hours";
}

// -- date overrides ---------------------------------------------------------------------------------------------------------

export interface OverrideDraft {
  kind: "block" | "open";
  date: string;
  allDay: boolean;
  start: number;
  end: number;
  label: string;
}

/** The problem with a new override, or null. `today` is a local date, so only today and later may be added. */
export function overrideProblem(o: OverrideDraft, today: string): string | null {
  if (!DATE_RE.test(o.date)) return "Pick a date.";
  if (o.date < today) return "Pick today or a later date.";
  if (o.kind === "open" && o.allDay) return "Opening extra hours needs a start and an end.";
  if (!o.allDay && o.start >= o.end) return "The end must be after the start.";
  if (o.label.length > 120) return "The label can have at most 120 characters.";
  return null;
}

export function toException(o: OverrideDraft): Omit<ScheduleException, "id"> {
  return { kind: o.kind, date: o.date, start_minute: o.allDay ? 0 : o.start, end_minute: o.allDay ? 1440 : o.end, label: o.label.trim() || null, source: "user" };
}

export function describeException(e: Pick<ScheduleException, "kind" | "start_minute" | "end_minute">): string {
  const allDay = e.start_minute === 0 && e.end_minute === 1440;
  if (e.kind === "block") return allDay ? "Not available all day" : `Not available ${minuteToClock(e.start_minute)} to ${minuteToClock(e.end_minute)}`;
  return `Extra hours ${minuteToClock(e.start_minute)} to ${minuteToClock(e.end_minute)}`;
}

/** Upcoming overrides first (soonest first), plus how many past ones are kept out of sight. The server keeps them all. */
export function splitExceptions<T extends { date: string }>(list: T[], today: string): { upcoming: T[]; pastCount: number } {
  const upcoming = list.filter((e) => e.date >= today).sort((a, b) => a.date.localeCompare(b.date));
  return { upcoming, pastCount: list.length - upcoming.length };
}

/** 90 minutes as "1 hour 30 minutes", 1440 as "1 day": notice periods in words. */
export function noticeLabel(minutes: number): string {
  if (minutes === 0) return "No notice needed";
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minutes`;
}
