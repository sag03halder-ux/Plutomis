/**
 * The slot engine: a PURE function (no database, no clock, no network) from a schedule, a meeting length and the
 * occupied intervals to the list of start times that may be offered. The service in slots.service.ts loads the inputs.
 *
 * Rules, in the order they are applied:
 *  1. For every local date in the host's zone covering [from, to), take the weekly windows for that weekday, or, when the date
 *     has `date_open` hours, those instead. Subtract `date_block` ranges (a holiday is a block). All of this in wall-clock
 *     minutes, then convert each window to the real-time intervals where the wall clock is inside it, per date, with the zone
 *     database (tz.wallRangeToUtc): never "+ 24 hours". A spring-forward gap is simply not covered; on a fall-back day only
 *     the wall times inside the window are covered.
 *  2. Candidate starts are aligned to the step on the HOST's wall clock (a host in Asia/Kolkata gets :00 and :30 local, which
 *     are :30 and :00 UTC) and the whole meeting [start, start + duration) must lie inside one window.
 *  3. A candidate is dropped when its footprint [start - gap, end + gap) touches any busy interval (provider free/busy), any
 *     active booking or any active hold, where gap = max(buffer before, buffer after). Between two meetings the larger buffer
 *     applies (A then B needs A.after and B.before; the maximum satisfies both).
 *  4. Minimum notice (start >= now + notice) and the horizon (the local date of the start is at most maxDaysAhead after the
 *     local date of now) are applied last, then the per-day cap: a local day that already holds maxPerDay bookings offers nothing.
 * Output is sorted and deterministic for the same input.
 */
import { MS, addDaysToDate, compareDates, isoWeekdayOfDate, localDateOf, minuteOfDay, wallRangeToUtc } from "./tz.js";

export type Interval = { start: number; end: number };
export type WeeklyWindow = { weekday: number; startMinute: number; endMinute: number };
export type DateRange = { date: string; startMinute: number; endMinute: number };

export interface EngineSchedule {
    timezone: string;
    weekly: WeeklyWindow[];
    dateBlocks: DateRange[];
    dateOpens: DateRange[];
    minNoticeMin: number;
    maxDaysAhead: number;
    bufferBeforeMin: number;
    bufferAfterMin: number;
    maxPerDay: number | null;
}

export interface EngineInput {
    /** epoch ms of "now"; passed in so the function stays pure */
    now: number;
    from: number;
    to: number;
    schedule: EngineSchedule;
    durationMin: number;
    stepMin: number;
    busy: Interval[];
    bookings: Interval[];
    holds: Interval[];
    /** upper bound on the number of slots returned (default 2000) */
    limit?: number;
}

export type EngineSlot = { start: number; end: number };

function mergeMinuteRanges(ranges: [number, number][]): [number, number][] {
    const sorted = ranges.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const out: [number, number][] = [];
    for (const [s, e] of sorted) {
        const last = out[out.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else out.push([s, e]);
    }
    return out;
}

function subtractMinuteRanges(windows: [number, number][], blocks: [number, number][]): [number, number][] {
    let result = windows;
    for (const [bs, be] of mergeMinuteRanges(blocks)) {
        const next: [number, number][] = [];
        for (const [ws, we] of result) {
            if (be <= ws || bs >= we) next.push([ws, we]);
            else {
                if (bs > ws) next.push([ws, bs]);
                if (be < we) next.push([be, we]);
            }
        }
        result = next;
    }
    return result;
}

/** Local wall-clock windows for one date, in minutes from midnight. */
export function windowsForDate(schedule: EngineSchedule, date: string): [number, number][] {
    const opens = schedule.dateOpens.filter((r) => r.date === date).map((r) => [r.startMinute, r.endMinute] as [number, number]);
    const base =
        opens.length > 0
            ? opens
            : schedule.weekly.filter((w) => w.weekday === isoWeekdayOfDate(date)).map((w) => [w.startMinute, w.endMinute] as [number, number]);
    const blocks = schedule.dateBlocks.filter((r) => r.date === date).map((r) => [r.startMinute, r.endMinute] as [number, number]);
    return subtractMinuteRanges(mergeMinuteRanges(base), blocks);
}

function mergeIntervals(list: Interval[]): Interval[] {
    const sorted = list.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start || a.end - b.end);
    const out: Interval[] = [];
    for (const i of sorted) {
        const last = out[out.length - 1];
        if (last && i.start <= last.end) last.end = Math.max(last.end, i.end);
        else out.push({ start: i.start, end: i.end });
    }
    return out;
}

/** True when [start, end) intersects any interval of a sorted, merged list. */
function intersects(sorted: Interval[], start: number, end: number): boolean {
    let lo = 0;
    let hi = sorted.length;
    // first interval whose end is after `start`
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid].end > start) hi = mid;
        else lo = mid + 1;
    }
    return lo < sorted.length && sorted[lo].start < end;
}

export function computeSlotsPure(input: EngineInput): EngineSlot[] {
    const { schedule, durationMin, stepMin } = input;
    if (!(input.to > input.from)) return [];
    if (!Number.isInteger(durationMin) || durationMin < 1) throw new RangeError("durationMin must be a positive integer");
    if (!Number.isInteger(stepMin) || stepMin < 1) throw new RangeError("stepMin must be a positive integer");
    const tz = schedule.timezone;
    const duration = durationMin * MS.MINUTE;
    const gap = Math.max(schedule.bufferBeforeMin, schedule.bufferAfterMin) * MS.MINUTE;
    const earliest = Math.max(input.from, input.now + schedule.minNoticeMin * MS.MINUTE);
    const horizonDate = addDaysToDate(localDateOf(input.now, tz), schedule.maxDaysAhead);
    const limit = input.limit ?? 2000;

    const occupied = mergeIntervals([...input.busy, ...input.bookings, ...input.holds]);

    const perDay = new Map<string, number>();
    if (schedule.maxPerDay !== null) {
        for (const b of input.bookings) {
            const d = localDateOf(b.start, tz);
            perDay.set(d, (perDay.get(d) ?? 0) + 1);
        }
    }

    const firstDate = addDaysToDate(localDateOf(input.from, tz), -1);
    const lastDate = addDaysToDate(localDateOf(input.to, tz), 1);
    const slots: EngineSlot[] = [];

    for (let date = firstDate; compareDates(date, lastDate) <= 0; date = addDaysToDate(date, 1)) {
        if (compareDates(date, horizonDate) > 0) break;
        if (schedule.maxPerDay !== null && (perDay.get(date) ?? 0) >= schedule.maxPerDay) continue;
        const realWindows = windowsForDate(schedule, date).flatMap(([startMin, endMin]) => wallRangeToUtc(date, startMin, endMin, tz));
        for (const [windowStart, windowEnd] of realWindows) {
            let t = Math.max(windowStart, earliest);
            t = Math.ceil(t / MS.MINUTE) * MS.MINUTE;
            const align = (x: number) => {
                while (minuteOfDay(x, tz) % stepMin !== 0) x += MS.MINUTE;
                return x;
            };
            t = align(t);
            while (t + duration <= windowEnd && t < input.to) {
                if (t >= input.from && localDateOf(t, tz) === date && !intersects(occupied, t - gap, t + duration + gap)) {
                    slots.push({ start: t, end: t + duration });
                    if (slots.length >= limit) return slots;
                }
                t = align(t + stepMin * MS.MINUTE);
            }
        }
    }
    // dates are visited in order and windows within a date are sorted, so the output is already ascending; keep it explicit
    slots.sort((a, b) => a.start - b.start);
    const unique: EngineSlot[] = [];
    for (const s of slots) if (unique.length === 0 || unique[unique.length - 1].start !== s.start) unique.push(s);
    return unique;
}
