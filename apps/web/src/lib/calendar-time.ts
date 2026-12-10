/**
 * Date and time zone helpers for the calendar, the booking dialogs and the public booking page. Pure functions on top of Intl,
 * no dependency. Rules (research/calendar-booking.md 3.12):
 *  - an instant is a number of milliseconds (UTC); a local date is "YYYY-MM-DD"; a wall time is minutes since local midnight;
 *  - time zones are IANA ids only (never offsets, never "Etc/GMT+5" style ids for people);
 *  - a local day is never "24 hours": it runs from local midnight to the next local midnight (23, 24 or 25 hours, or 23.5 and so on);
 *  - a wall time that does not exist (spring forward) moves forward, one that happens twice (fall back) takes the earlier one.
 */

export const MS_MINUTE = 60_000;
export const MS_DAY = 86_400_000;

export interface ZoneParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 1 = Monday .. 7 = Sunday */
  weekday: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = partsFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
      weekday: "short",
    });
    partsFormatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** The wall clock of an instant in a zone. */
export function partsInZone(ms: number, tz: string): ZoneParts {
  const out: Record<string, string> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(ms))) out[p.type] = p.value;
  return {
    year: Number(out.year),
    month: Number(out.month),
    day: Number(out.day),
    hour: Number(out.hour) % 24,
    minute: Number(out.minute),
    second: Number(out.second),
    weekday: WEEKDAYS[out.weekday] ?? 1,
  };
}

/** Minutes the zone is ahead of UTC at this instant (330 for India, -300 for New York in winter). */
export function offsetMinutes(ms: number, tz: string): number {
  const p = partsInZone(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / MS_MINUTE);
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function dateString(y: number, m: number, d: number): string {
  return `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseDate(date: string): { y: number; m: number; d: number } {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d };
}

/** The local date of an instant in a zone. */
export function localDateOf(ms: number, tz: string): string {
  const p = partsInZone(ms, tz);
  return dateString(p.year, p.month, p.day);
}

export function addDays(date: string, n: number): string {
  const { y, m, d } = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return dateString(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

export function addMonths(date: string, n: number): string {
  const { y, m } = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return dateString(t.getUTCFullYear(), t.getUTCMonth() + 1, 1);
}

/** 1 = Monday .. 7 = Sunday */
export function weekdayOf(date: string): number {
  const { y, m, d } = parseDate(date);
  const w = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return w === 0 ? 7 : w;
}

export function startOfWeek(date: string, weekStart: 1 | 7 = 1): string {
  const w = weekdayOf(date);
  const back = weekStart === 1 ? w - 1 : w % 7;
  return addDays(date, -back);
}

export function daysBetween(a: string, b: string): number {
  const pa = parseDate(a);
  const pb = parseDate(b);
  return Math.round((Date.UTC(pb.y, pb.m - 1, pb.d) - Date.UTC(pa.y, pa.m - 1, pa.d)) / MS_DAY);
}

export function isSameMonth(a: string, b: string): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/** The instant of a local wall time. A time that does not exist moves forward; one that happens twice takes the earlier. */
export function wallToUtc(date: string, minuteOfDay: number, tz: string): number {
  const { y, m, d } = parseDate(date);
  const guess = Date.UTC(y, m - 1, d, 0, minuteOfDay);
  const before = offsetMinutes(guess - MS_DAY, tz);
  const after = offsetMinutes(guess + MS_DAY, tz);
  const candidates = [...new Set([before, after])].map((o) => guess - o * MS_MINUTE).filter((t) => guess - offsetMinutes(t, tz) * MS_MINUTE === t);
  if (candidates.length > 0) return Math.min(...candidates);
  // inside a gap: use the offset from before the change, which lands after the gap
  return guess - before * MS_MINUTE;
}

/** From local midnight to the next local midnight. */
export function dayBounds(date: string, tz: string): { start: number; end: number } {
  return { start: wallToUtc(date, 0, tz), end: wallToUtc(addDays(date, 1), 0, tz) };
}

/** Minutes the clock moves during this local day: +60 spring forward, -60 fall back, 30 for half-hour zones, otherwise 0. */
export function clockShiftMinutes(date: string, tz: string): number {
  const { start, end } = dayBounds(date, tz);
  return offsetMinutes(end, tz) - offsetMinutes(start, tz);
}

/** Wall minute of an instant within a given local date, clipped to 0..1440 when the instant is on another date. */
export function wallMinuteOn(ms: number, date: string, tz: string): number {
  const d = localDateOf(ms, tz);
  if (d < date) return 0;
  if (d > date) return 1440;
  const p = partsInZone(ms, tz);
  return p.hour * 60 + p.minute;
}

/** The 42 dates (6 weeks) shown for the month of `date`. */
export function monthGrid(date: string, weekStart: 1 | 7 = 1): string[] {
  const first = `${date.slice(0, 7)}-01`;
  const start = startOfWeek(first, weekStart);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function weekDates(date: string, weekStart: 1 | 7 = 1): string[] {
  const start = startOfWeek(date, weekStart);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

// -- zones ---------------------------------------------------------------------------------------------------------------

/** The same shape rule as the API (services/booking/tz.ts): "UTC" or Area/Place, never an offset like "+05:30" or an Etc/ id. */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){1,2}$/;

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
  if (tz !== "UTC" && (!IANA_SHAPE.test(tz) || tz.startsWith("Etc/"))) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Zone ids the picker never offers: POSIX style ids (their sign is inverted) and deprecated pseudo zones. */
const EXCLUDED_ZONE = /^(Etc\/|SystemV\/|US\/|Canada\/|Brazil\/|Chile\/|Mexico\/|GMT[+-]|UCT$|Zulu$|Universal$|Greenwich$|GB|NZ|PRC|ROC|ROK|PST8PDT|EST|MST|HST|EET|CET|MET|WET|CST6CDT|EST5EDT|MST7MDT)/;

/** The browser reports some zones under an old name; the picker shows the current one. */
const PREFERRED: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Europe/Kiev": "Europe/Kyiv",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Pacific/Truk": "Pacific/Chuuk",
};

export function canonicalZone(tz: string): string {
  return PREFERRED[tz] ?? tz;
}

const FALLBACK_ZONES = [
  "UTC", "Europe/London", "Europe/Dublin", "Europe/Lisbon", "Europe/Paris", "Europe/Berlin", "Europe/Madrid", "Europe/Rome", "Europe/Amsterdam", "Europe/Zurich", "Europe/Stockholm",
  "Europe/Warsaw", "Europe/Athens", "Europe/Helsinki", "Europe/Kyiv", "Europe/Istanbul", "Europe/Moscow", "Africa/Cairo", "Africa/Lagos", "Africa/Johannesburg", "Africa/Nairobi",
  "Asia/Dubai", "Asia/Karachi", "Asia/Kolkata", "Asia/Kathmandu", "Asia/Dhaka", "Asia/Bangkok", "Asia/Jakarta", "Asia/Singapore", "Asia/Hong_Kong", "Asia/Shanghai", "Asia/Manila",
  "Asia/Tokyo", "Asia/Seoul", "Australia/Perth", "Australia/Adelaide", "Australia/Sydney", "Pacific/Auckland", "Pacific/Honolulu", "America/Anchorage", "America/Los_Angeles",
  "America/Denver", "America/Chicago", "America/New_York", "America/Halifax", "America/St_Johns", "America/Mexico_City", "America/Bogota", "America/Lima", "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires", "America/Toronto", "America/Vancouver",
];

let zoneCache: string[] | null = null;

/** Every IANA zone the picker offers, sorted, current names only. */
export function listTimeZones(): string[] {
  if (zoneCache) return zoneCache;
  let raw: string[] = [];
  try {
    raw = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    raw = [];
  }
  const set = new Set<string>();
  for (const z of [...raw, ...FALLBACK_ZONES]) {
    const c = canonicalZone(z);
    if (EXCLUDED_ZONE.test(c) || !isValidTimeZone(c)) continue;
    if (c !== "UTC" && !c.includes("/")) continue;
    set.add(c);
  }
  zoneCache = [...set].sort((a, b) => a.localeCompare(b));
  return zoneCache;
}

export function browserTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidTimeZone(tz) ? canonicalZone(tz) : "UTC";
  } catch {
    return "UTC";
  }
}

/** "UTC+5:30", "UTC-4", "UTC". */
export function formatOffset(minutes: number): string {
  if (minutes === 0) return "UTC";
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `UTC${sign}${h}${m ? `:${pad(m)}` : ""}`;
}

/** The zone's short name at an instant: CET, CEST, EST, or "GMT+5:30" where the zone has no common abbreviation. */
export function zoneAbbreviation(ms: number, tz: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(ms));
    return parts.find((p) => p.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
}

/** "Europe/Berlin (CET, UTC+1)": the label the zone pickers and time displays use, so a zone is never just an offset. */
export function zoneLabel(tz: string, atMs: number = Date.now()): string {
  const abbr = zoneAbbreviation(atMs, tz);
  const off = formatOffset(offsetMinutes(atMs, tz));
  const short = abbr.startsWith("GMT") || abbr === "UTC" ? off : `${abbr}, ${off}`;
  return tz === "UTC" ? "UTC" : `${tz.replace(/_/g, " ")} (${short})`;
}

// -- formatting ----------------------------------------------------------------------------------------------------------

const clockFormatters = new Map<string, Intl.DateTimeFormat>();
function clockFormatter(tz: string, hour12: boolean) {
  const k = `${tz}|${hour12}`;
  let f = clockFormatters.get(k);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: hour12 ? "numeric" : "2-digit", minute: "2-digit", hourCycle: hour12 ? "h12" : "h23" });
    clockFormatters.set(k, f);
  }
  return f;
}

export function formatClock(ms: number, tz: string, hour12 = false): string {
  const s = clockFormatter(tz, hour12).format(new Date(ms));
  return hour12 ? s.replace(/\s?(am|pm)/i, (m) => ` ${m.trim().toUpperCase()}`) : s;
}

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAYS_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const weekdayShort = (weekday: number) => WEEKDAYS_SHORT[weekday - 1];
export const weekdayLong = (weekday: number) => WEEKDAYS_LONG[weekday - 1];
export const monthLong = (month: number) => MONTHS_LONG[month - 1];

/** "Tue 4 Nov": always weekday and day number, so a wrong month is obvious. */
export function formatDayShort(date: string): string {
  const { m, d } = parseDate(date);
  return `${weekdayShort(weekdayOf(date))} ${d} ${MONTHS_SHORT[m - 1]}`;
}

export function formatDayLong(date: string): string {
  const { y, m, d } = parseDate(date);
  return `${weekdayLong(weekdayOf(date))} ${d} ${MONTHS_LONG[m - 1]} ${y}`;
}

export function formatMonthYear(date: string): string {
  const { y, m } = parseDate(date);
  return `${MONTHS_LONG[m - 1]} ${y}`;
}

/** "Mon 3 Nov to Sun 9 Nov 2025" */
export function formatRange(a: string, b: string): string {
  const pa = parseDate(a);
  const pb = parseDate(b);
  const left = `${weekdayShort(weekdayOf(a))} ${pa.d} ${MONTHS_SHORT[pa.m - 1]}${pa.y !== pb.y ? ` ${pa.y}` : ""}`;
  return `${left} to ${weekdayShort(weekdayOf(b))} ${pb.d} ${MONTHS_SHORT[pb.m - 1]} ${pb.y}`;
}

/** "Tue 4 Nov, 14:00 CET" for an instant in a zone. */
export function formatInstant(ms: number, tz: string, opts: { hour12?: boolean; withZone?: boolean } = {}): string {
  const date = localDateOf(ms, tz);
  const zone = opts.withZone === false ? "" : ` ${zoneAbbreviation(ms, tz)}`;
  return `${formatDayShort(date)}, ${formatClock(ms, tz, opts.hour12)}${zone}`;
}

/** "14:00 to 14:30 CET" */
export function formatTimeRange(startMs: number, endMs: number, tz: string, hour12 = false): string {
  return `${formatClock(startMs, tz, hour12)} to ${formatClock(endMs, tz, hour12)} ${zoneAbbreviation(startMs, tz)}`;
}

/** Minutes from wall minutes to "9:00" / "09:00" style text. */
export function minuteToClock(minute: number): string {
  if (minute >= 1440) return "24:00";
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

/** "09:00" to 540. Returns null for anything else. "24:00" is 1440 (end of day). */
export function clockToMinute(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (min > 59 || h > 24 || (h === 24 && min !== 0)) return null;
  return h * 60 + min;
}

export function hoursMinutesLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
