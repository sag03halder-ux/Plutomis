/**
 * Logic of the public booking page that does not need React: which part of a month to ask the API for, how slots group into the
 * visitor's local days, which URL reference is a lead-bound link, and the plain-words errors. Tested in __tests__/public-booking.test.ts.
 */
import { addMonths, dayBounds, localDateOf, monthGrid } from "./calendar-time";

/** The URL reference after /book/: lead-bound link tokens start with `bkl_` (a slug can never contain an underscore). */
export function isLinkToken(ref: string): boolean {
  return /^bkl_[A-Za-z0-9_-]{20,}$/.test(ref);
}

export function monthStart(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

/**
 * The instants to ask for when the visitor looks at a month: from the later of "now" and the start of the month's first local day,
 * to the start of the next month's first local day, both in the visitor's zone. Null when the month is already over.
 */
export function monthRange(month: string, tz: string, now: number): { from: string; to: string } | null {
  const first = monthStart(month);
  const start = dayBounds(first, tz).start;
  const end = dayBounds(addMonths(first, 1), tz).start;
  if (end <= now) return null;
  return { from: new Date(Math.max(start, now)).toISOString(), to: new Date(end).toISOString() };
}

/** Slots grouped by the visitor's local date, each list in time order. */
export function groupSlotsByDate<T extends { starts_at: string }>(slots: T[], tz: string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const s of [...slots].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))) {
    const d = localDateOf(Date.parse(s.starts_at), tz);
    const list = map.get(d);
    if (list) list.push(s);
    else map.set(d, [s]);
  }
  return map;
}

/** The 42 cells of a month with what each can do: selectable (has times) or not, and whether it belongs to the month. */
export function monthCells(month: string, available: Set<string>): { date: string; inMonth: boolean; available: boolean }[] {
  const prefix = month.slice(0, 7);
  return monthGrid(month).map((date) => ({ date, inMonth: date.startsWith(prefix), available: available.has(date) }));
}

/** 12 hour clocks for locales that use them, read from the browser. */
export function prefersHour12(): boolean {
  try {
    const hc = (Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions() as { hourCycle?: string }).hourCycle;
    return hc === "h12" || hc === "h11";
  } catch {
    return false;
  }
}

export interface PublicErrorLike {
  status: number;
  code: string | null;
  message: string;
}

/** One calm sentence for each answer the public routes give. */
export function publicErrorMessage(e: PublicErrorLike): string {
  if (e.status === 0) return "We could not reach the server. Check your connection and try again.";
  if (e.status === 404) return "This link is not valid.";
  if (e.status === 429) return e.code === "too_many_bookings" ? "Too many bookings were made with this email today. Please try again tomorrow." : "You are going a bit fast. Wait a minute and try again.";
  if (e.status === 409) {
    if (e.code === "reschedule_limit") return "This meeting was already moved twice. Please ask the host to move it.";
    if (e.code === "too_late") return "This meeting can no longer be changed here.";
    if (e.code === "invalid_state") return "This meeting can no longer be changed here.";
    return "That time was just taken. Here are the times that are still free.";
  }
  if (e.status === 400) return e.message || "Please check the details and try again.";
  return "Something went wrong on our side. Please try again in a moment.";
}
