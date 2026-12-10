/**
 * Period boundaries in the viewer's time zone, computed in Node (the database server's time zone tables are not
 * relied on) and handed to SQL as UTC instants.
 *
 * A period is two calendar dates, `from` and `to` (both inclusive, YYYY-MM-DD, the viewer's local days). Its bounds are
 * [start of `from`, start of the day after `to`) as UTC instants, so a 23 or 25 hour day (daylight saving), a half hour
 * zone (Asia/Kolkata) or a 45 minute zone (Asia/Kathmandu) all give the right local day. A local midnight that does not
 * exist (a zone that jumps over 00:00) starts at the first instant after the jump; one that happens twice starts at
 * the first of the two.
 *
 * Only Intl is used: no date library, no database time zone tables.
 */
import { badRequest } from "../crm/common.js";

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The longest period a funnel is asked for (the query reads leads, not events, but a bounded period keeps results meaningful). */
export const MAX_PERIOD_DAYS = 731;

export function isValidTimeZone(tz: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
    let f = formatters.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
        formatters.set(tz, f);
    }
    return f;
}

/** The local wall clock of an instant, read as if it were UTC (so a difference of two of them is a duration in wall time). */
function wallMs(instant: number, tz: string): number {
    const parts: Record<string, number> = {};
    for (const p of formatter(tz).formatToParts(new Date(instant))) if (p.type !== "literal") parts[p.type] = Number(p.value);
    return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour! % 24, parts.minute!, parts.second!);
}

/** Offset of the zone at an instant, in ms (local minus UTC), whole seconds. */
function offsetAt(instant: number, tz: string): number {
    return wallMs(Math.floor(instant / 1000) * 1000, tz) - Math.floor(instant / 1000) * 1000;
}

/** The UTC instant (ms) at which the local calendar day y-m-d starts in `tz`. */
export function startOfLocalDay(y: number, m: number, d: number, tz: string): number {
    const target = Date.UTC(y, m - 1, d, 0, 0, 0);
    const offsets = new Set([offsetAt(target - 86_400_000, tz), offsetAt(target, tz), offsetAt(target + 86_400_000, tz)]);
    const candidates = [...offsets].map((o) => target - o);
    const exact = candidates.filter((t) => wallMs(t, tz) === target);
    if (exact.length > 0) return Math.min(...exact);
    // local midnight does not exist (clock jumped over it): the first instant after the jump
    return Math.max(...candidates);
}

export type DayParts = { y: number; m: number; d: number };

export function parseDate(value: string, what = "date"): DayParts {
    if (!DATE_RE.test(value)) throw badRequest(`${what} must be a date like 2026-10-31`);
    const [y, m, d] = value.split("-").map(Number) as [number, number, number];
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) throw badRequest(`${what} is not a real date`);
    return { y, m, d };
}

const nextDay = (p: DayParts): DayParts => {
    const t = new Date(Date.UTC(p.y, p.m - 1, p.d + 1));
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

export type PeriodBounds = { from: Date; to: Date; tz: string; days: number };

/**
 * Bounds of the local days from..to (inclusive) in `tz`: `from` is the first instant of the first day, `to` is the first
 * instant AFTER the last day (use `>= from AND < to`). `days` is the number of local calendar days.
 */
export function periodBounds(from: string, to: string, tz: string): PeriodBounds {
    if (!isValidTimeZone(tz)) throw badRequest("tz must be an IANA time zone such as Europe/Berlin");
    const a = parseDate(from, "from");
    const b = parseDate(to, "to");
    const last = Date.UTC(b.y, b.m - 1, b.d);
    const first = Date.UTC(a.y, a.m - 1, a.d);
    if (last < first) throw badRequest("from must not be after to");
    const days = Math.round((last - first) / 86_400_000) + 1;
    if (days > MAX_PERIOD_DAYS) throw badRequest(`A period can cover at most ${MAX_PERIOD_DAYS} days`);
    const end = nextDay(b);
    return {
        from: new Date(startOfLocalDay(a.y, a.m, a.d, tz)),
        to: new Date(startOfLocalDay(end.y, end.m, end.d, tz)),
        tz,
        days,
    };
}

/** The local calendar date (YYYY-MM-DD) of an instant in `tz`. Used for the default period and by the tests. */
export function localDate(instant: Date, tz: string): string {
    const w = new Date(wallMs(instant.getTime(), tz));
    return `${w.getUTCFullYear()}-${String(w.getUTCMonth() + 1).padStart(2, "0")}-${String(w.getUTCDate()).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------- trend buckets and compare

export const BUCKETS = ["day", "week", "month"] as const;
export type Bucket = (typeof BUCKETS)[number];
export const MAX_BUCKETS = 400;

const fmtDay = (p: DayParts) => `${String(p.y).padStart(4, "0")}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
const addDays = (p: DayParts, n: number): DayParts => {
    const t = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
const dayNumber = (p: DayParts) => Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86_400_000);

/** The date `n` days after (or before, negative) a YYYY-MM-DD date. Calendar arithmetic: no time zone, no DST. */
export function shiftDate(value: string, n: number): string {
    return fmtDay(addDays(parseDate(value), n));
}

/** The period of the same number of local days that ends the day before `from` (for "compare to the previous period"). */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
    const a = parseDate(from, "from");
    const b = parseDate(to, "to");
    const days = dayNumber(b) - dayNumber(a) + 1;
    const prevTo = addDays(a, -1);
    return { from: fmtDay(addDays(prevTo, -(days - 1))), to: fmtDay(prevTo) };
}

export type BucketBound = { label: string; start: Date; end: Date; days: number; partial: boolean };

/**
 * Splits the local days from..to (inclusive) into day, week (Monday start) or month buckets in `tz`. Every bucket is a
 * half open UTC interval [start, end) that begins at a local midnight, so a 23 or 25 hour day, a half hour or 45 minute zone
 * and a southern hemisphere zone all bucket correctly, and the number of day buckets equals the number of local days. The
 * first and last bucket are cut to the period and marked `partial` when that removed days of the natural week or month.
 */
export function bucketBounds(from: string, to: string, tz: string, bucket: Bucket, maxBuckets = MAX_BUCKETS): BucketBound[] {
    if (!(BUCKETS as readonly string[]).includes(bucket)) throw badRequest("bucket must be day, week or month");
    const p = periodBounds(from, to, tz); // validates the zone and the dates
    void p;
    const a = parseDate(from, "from");
    const last = parseDate(to, "to");
    const endExclusive = addDays(last, 1);
    const starts: Array<{ start: DayParts; natural: DayParts; naturalEnd: DayParts }> = [];
    let cursor = a;
    while (dayNumber(cursor) < dayNumber(endExclusive)) {
        let natural = cursor;
        let naturalEnd = addDays(cursor, 1);
        if (bucket === "week") {
            const dow = (new Date(Date.UTC(cursor.y, cursor.m - 1, cursor.d)).getUTCDay() + 6) % 7; // 0 = Monday
            natural = addDays(cursor, -dow);
            naturalEnd = addDays(natural, 7);
        } else if (bucket === "month") {
            natural = { y: cursor.y, m: cursor.m, d: 1 };
            naturalEnd = cursor.m === 12 ? { y: cursor.y + 1, m: 1, d: 1 } : { y: cursor.y, m: cursor.m + 1, d: 1 };
        }
        starts.push({ start: cursor, natural, naturalEnd });
        cursor = dayNumber(naturalEnd) < dayNumber(endExclusive) ? naturalEnd : endExclusive;
        if (starts.length > maxBuckets) throw badRequest(`That period has more than ${maxBuckets} ${bucket}s. Choose a longer bucket or a shorter period`);
    }
    return starts.map((s, i) => {
        const end = i + 1 < starts.length ? starts[i + 1]!.start : endExclusive;
        return {
            label: fmtDay(s.start),
            start: new Date(startOfLocalDay(s.start.y, s.start.m, s.start.d, tz)),
            end: new Date(startOfLocalDay(end.y, end.m, end.d, tz)),
            days: dayNumber(end) - dayNumber(s.start),
            partial: dayNumber(s.start) !== dayNumber(s.natural) || dayNumber(end) !== dayNumber(s.naturalEnd),
        };
    });
}
