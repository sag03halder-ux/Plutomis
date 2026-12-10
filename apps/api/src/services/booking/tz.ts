/**
 * IANA time zone arithmetic for bookings, built on Intl.DateTimeFormat (no dependency).
 *
 * Rules (research/calendar-booking.md section 3.12):
 *  - zones are IANA ids only ("Europe/Berlin"); fixed offsets ("+05:30", "UTC-05:00"), abbreviations ("EST") and POSIX style
 *    ids ("Etc/GMT+5", whose sign is inverted) are rejected. NEVER use lib/working-hours.ts TIMEZONE_MAP for bookings.
 *  - a wall-clock time is converted to an instant per DATE with the zone database, never by adding 24 hours;
 *  - a wall time that does not exist (spring-forward gap) maps to the transition instant, the first real moment after the
 *    gap, so no slot is ever offered inside the gap;
 *  - a wall time that happens twice (fall-back overlap) maps to the EARLIER occurrence.
 * All instants here are epoch milliseconds.
 */

const MINUTE = 60_000;
const SECOND = 1000;
const DAY = 24 * 60 * MINUTE;

const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){1,2}$/;
const formatters = new Map<string, Intl.DateTimeFormat>();
const validity = new Map<string, boolean>();

export function isValidIanaTimeZone(tz: unknown): tz is string {
    if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return false;
    const cached = validity.get(tz);
    if (cached !== undefined) return cached;
    let ok = tz === "UTC" || (IANA_SHAPE.test(tz) && !/^Etc\//.test(tz));
    if (ok) {
        try {
            new Intl.DateTimeFormat("en-US", { timeZone: tz });
        } catch {
            ok = false;
        }
    }
    if (validity.size < 2000) validity.set(tz, ok);
    return ok;
}

export function assertIanaTimeZone(tz: unknown, field = "timezone"): string {
    if (!isValidIanaTimeZone(tz)) throw new RangeError(`${field} must be an IANA time zone id such as Europe/Berlin`);
    return tz;
}

function formatter(tz: string): Intl.DateTimeFormat {
    let f = formatters.get(tz);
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
        });
        formatters.set(tz, f);
    }
    return f;
}

export type LocalParts = { year: number; month: number; day: number; hour: number; minute: number; second: number; isoWeekday: number };

export function localParts(ms: number, tz: string): LocalParts {
    const parts = formatter(tz).formatToParts(new Date(ms));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
    const year = get("year");
    const month = get("month");
    const day = get("day");
    const hour = get("hour") % 24;
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return { year, month, day, hour, minute: get("minute"), second: get("second"), isoWeekday: dow === 0 ? 7 : dow };
}

/** Offset of the zone from UTC at an instant, in milliseconds (positive east of Greenwich). */
export function offsetMsAt(ms: number, tz: string): number {
    const p = localParts(ms, tz);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return wall - Math.floor(ms / SECOND) * SECOND;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function localDateOf(ms: number, tz: string): string {
    const p = localParts(ms, tz);
    return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

export function minuteOfDay(ms: number, tz: string): number {
    const p = localParts(ms, tz);
    return p.hour * 60 + p.minute;
}

function parseDate(date: string): [number, number, number] {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
    if (!m) throw new RangeError(`Invalid local date: ${date}`);
    return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Calendar arithmetic on a local date string; independent of any zone. */
export function addDaysToDate(date: string, days: number): string {
    const [y, m, d] = parseDate(date);
    const t = new Date(Date.UTC(y, m - 1, d + days));
    return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 1 = Monday .. 7 = Sunday. */
export function isoWeekdayOfDate(date: string): number {
    const [y, m, d] = parseDate(date);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return dow === 0 ? 7 : dow;
}

export function compareDates(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The instant at which the wall clock of `tz` reads `minutes` after midnight on local `date` (minutes may be 1440 for the
 * end of the day). Nonexistent wall times resolve to the transition instant; ambiguous ones to the earlier occurrence.
 */
export function wallToUtc(date: string, minutes: number, tz: string): number {
    const [y, m, d] = parseDate(date);
    const guess = Date.UTC(y, m - 1, d, 0, 0, 0) + minutes * MINUTE;
    const before = offsetMsAt(guess - DAY, tz);
    const after = offsetMsAt(guess + DAY, tz);
    const candidates = before === after ? [guess - before] : [guess - before, guess - after];
    const valid = candidates.filter((c) => offsetMsAt(c, tz) === guess - c);
    if (valid.length > 0) return Math.min(...valid);
    // Gap: guess - after < transition <= guess - before. Find the first second at which the new offset applies.
    let lo = guess - after;
    let hi = guess - before;
    while (hi - lo > SECOND) {
        const mid = lo + Math.floor((hi - lo) / 2 / SECOND) * SECOND;
        if (mid === lo) break;
        if (offsetMsAt(mid, tz) === after) hi = mid;
        else lo = mid;
    }
    return hi;
}

/**
 * The real-time intervals during which the wall clock of `tz` reads between `startMin` (inclusive) and `endMin` (exclusive)
 * on local `date`. On an ordinary day that is one interval. Across a spring-forward gap the missing wall times are simply not
 * covered (the result has no moment inside the gap); across a fall-back overlap only the wall times inside the window are
 * covered, so a window starting at 02:30 does not include the second pass through 02:00 to 02:30.
 */
export function wallRangeToUtc(date: string, startMin: number, endMin: number, tz: string): [number, number][] {
    const [y, m, d] = parseDate(date);
    const midnight = Date.UTC(y, m - 1, d, 0, 0, 0);
    const wallS = midnight + startMin * MINUTE;
    const wallE = midnight + endMin * MINUTE;
    const oA = offsetMsAt(wallS - DAY - offsetGuess(wallS - DAY, tz), tz);
    const oB = offsetMsAt(wallE + DAY - offsetGuess(wallE + DAY, tz), tz);
    if (oA === oB) return wallE > wallS ? [[wallS - oA, wallE - oA]] : [];
    // one transition lies between: find the first second at which the new offset applies
    let lo = wallS - oA - DAY;
    let hi = wallE - oB + DAY;
    while (hi - lo > SECOND) {
        const mid = lo + Math.floor((hi - lo) / 2 / SECOND) * SECOND;
        if (mid === lo) break;
        if (offsetMsAt(mid, tz) === oB) hi = mid;
        else lo = mid;
    }
    const transition = hi;
    const out: [number, number][] = [];
    const a: [number, number] = [wallS - oA, Math.min(wallE - oA, transition)];
    const b: [number, number] = [Math.max(wallS - oB, transition), wallE - oB];
    if (a[1] > a[0]) out.push(a);
    if (b[1] > b[0]) {
        if (out.length > 0 && out[0][1] === b[0]) out[0][1] = b[1];
        else out.push(b);
    }
    return out;
}

/** A first guess of the offset around a wall-clock moment, read as if the wall time were an instant. */
function offsetGuess(wallAsInstant: number, tz: string): number {
    return offsetMsAt(wallAsInstant, tz);
}

export type LocalPresentation = { date: string; time: string; weekday: string; zone: string; offset_minutes: number; label: string };

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** How an instant reads in a zone: date, 24 hour time, weekday and UTC offset, for display next to the slot. */
export function presentInstant(ms: number, tz: string): LocalPresentation {
    const p = localParts(ms, tz);
    const offsetMin = Math.round(offsetMsAt(ms, tz) / MINUTE);
    const sign = offsetMin < 0 ? "-" : "+";
    const abs = Math.abs(offsetMin);
    const date = `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
    const time = `${pad(p.hour)}:${pad(p.minute)}`;
    const weekday = WEEKDAYS[p.isoWeekday - 1];
    return { date, time, weekday, zone: tz, offset_minutes: offsetMin, label: `${weekday} ${date} ${time} (${tz}, UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})` };
}

export const MS = { MINUTE, SECOND, DAY };
