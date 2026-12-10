/**
 * The slot engine (pure). Fixtures for every DST and zone trap in research/calendar-booking.md 3.12, rule tests (notice,
 * horizon, buffers, per-day cap, busy, holds, bookings, exceptions) and a property suite: random schedules in 12 zones around
 * real transition dates, checked against an ORACLE that does not use the engine's window arithmetic (it walks minutes on the
 * wall clock), for soundness (every slot is valid) and completeness (every valid aligned start is offered).
 */
import { describe, expect, it } from "vitest";
import { computeSlotsPure, type EngineInput, type EngineSchedule, type Interval } from "../services/booking/slot-engine.js";
import { addDaysToDate, isoWeekdayOfDate, localDateOf, localParts, minuteOfDay, wallToUtc } from "../services/booking/tz.js";

const MIN = 60_000;
const H = 60;
const iso = (ms: number) => new Date(ms).toISOString();

const workWeek = (start = 9 * H, end = 17 * H) => [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: start, endMinute: end }));
const schedule = (timezone: string, over: Partial<EngineSchedule> = {}): EngineSchedule => ({
    timezone, weekly: workWeek(), dateBlocks: [], dateOpens: [], minNoticeMin: 0, maxDaysAhead: 365, bufferBeforeMin: 0, bufferAfterMin: 0, maxPerDay: null, ...over,
});
const run = (over: Partial<EngineInput> & { schedule: EngineSchedule; from: string; to: string }) =>
    computeSlotsPure({ now: Date.parse("2026-01-01T00:00:00Z"), durationMin: 30, stepMin: 30, busy: [], bookings: [], holds: [], ...over, from: Date.parse(over.from), to: Date.parse(over.to) });
const starts = (slots: { start: number }[]) => slots.map((s) => iso(s.start));

describe("fixtures", () => {
    it("a plain Monday in Berlin: 16 half-hour slots from 09:00 to 16:30 local (08:00Z to 15:30Z in winter)", () => {
        const slots = run({ schedule: schedule("Europe/Berlin"), from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z" });
        expect(slots).toHaveLength(16);
        expect(iso(slots[0].start)).toBe("2026-11-02T08:00:00.000Z");
        expect(iso(slots[15].start)).toBe("2026-11-02T15:30:00.000Z");
        expect(slots.every((s) => s.end - s.start === 30 * MIN)).toBe(true);
    });

    it("spring-forward gap (New York 2026-03-08): a 01:00 to 04:00 window offers nothing inside the missing hour", () => {
        const s = schedule("America/New_York", { weekly: [{ weekday: 7, startMinute: 1 * H, endMinute: 4 * H }] });
        const slots = run({ schedule: s, from: "2026-03-08T00:00:00Z", to: "2026-03-09T00:00:00Z" });
        expect(starts(slots)).toEqual(["2026-03-08T06:00:00.000Z", "2026-03-08T06:30:00.000Z", "2026-03-08T07:00:00.000Z", "2026-03-08T07:30:00.000Z"]);
        // 01:00 EST, 01:30 EST, 03:00 EDT, 03:30 EDT
        expect(slots.map((x) => `${localParts(x.start, "America/New_York").hour}:${String(localParts(x.start, "America/New_York").minute).padStart(2, "0")}`)).toEqual(["1:00", "1:30", "3:00", "3:30"]);
    });

    it("a window that starts inside the gap starts at the first real moment after it", () => {
        const s = schedule("America/New_York", { weekly: [{ weekday: 7, startMinute: 2 * H + 30, endMinute: 4 * H }] });
        const slots = run({ schedule: s, from: "2026-03-08T00:00:00Z", to: "2026-03-09T00:00:00Z" });
        expect(starts(slots)).toEqual(["2026-03-08T07:00:00.000Z", "2026-03-08T07:30:00.000Z"]); // 03:00 and 03:30 EDT
    });

    it("fall-back overlap (New York 2026-11-01): the repeated hour is offered once per real hour, 8 slots in a 00:00 to 03:00 window", () => {
        const s = schedule("America/New_York", { weekly: [{ weekday: 7, startMinute: 0, endMinute: 3 * H }] });
        const slots = run({ schedule: s, from: "2026-11-01T00:00:00Z", to: "2026-11-02T00:00:00Z" });
        expect(slots).toHaveLength(8);
        expect(iso(slots[0].start)).toBe("2026-11-01T04:00:00.000Z"); // 00:00 EDT
        expect(iso(slots[7].start)).toBe("2026-11-01T07:30:00.000Z"); // 01:30 EST, the second 01:30
        expect(new Set(slots.map((x) => x.start)).size).toBe(8);
    });

    it("half-hour zones: a Kolkata host's grid is :00 and :30 LOCAL, which is :30 and :00 UTC", () => {
        const s = schedule("Asia/Kolkata", { weekly: [{ weekday: 2, startMinute: 9 * H, endMinute: 12 * H }] });
        const hourly = run({ schedule: s, stepMin: 60, durationMin: 60, from: "2026-11-03T00:00:00Z", to: "2026-11-04T00:00:00Z" });
        expect(starts(hourly)).toEqual(["2026-11-03T03:30:00.000Z", "2026-11-03T04:30:00.000Z", "2026-11-03T05:30:00.000Z"]);
        const halves = run({ schedule: s, from: "2026-11-03T00:00:00Z", to: "2026-11-04T00:00:00Z" });
        expect(halves).toHaveLength(6);
        expect(halves.every((x) => minuteOfDay(x.start, "Asia/Kolkata") % 30 === 0)).toBe(true);
    });

    it("Adelaide DST start (2026-10-04, 02:00 ACST to 03:00 ACDT): 01:00 to 05:00 is three real hours, six slots, none in the gap", () => {
        const s = schedule("Australia/Adelaide", { weekly: [{ weekday: 7, startMinute: 1 * H, endMinute: 5 * H }] });
        const slots = run({ schedule: s, from: "2026-10-03T00:00:00Z", to: "2026-10-05T00:00:00Z" });
        expect(slots).toHaveLength(6);
        const wall = slots.map((x) => minuteOfDay(x.start, "Australia/Adelaide"));
        expect(wall).toEqual([60, 90, 180, 210, 240, 270]);
    });

    it("regression (found by the property suite): on a fall-back day a window starting inside the repeated hour does not include the second pass before its start", () => {
        // Sydney 2026-04-05: 03:00 AEDT falls back to 02:00 AEST at 16:00Z. A 02:30 to 06:00 window is 02:30 to 03:00 AEDT (15:30Z),
        // then 02:30 to 06:00 AEST (16:30Z to 20:00Z). 16:00Z is the second 02:00 and must not be offered.
        const s = schedule("Australia/Sydney", { weekly: [{ weekday: 7, startMinute: 2 * H + 30, endMinute: 6 * H }] });
        const slots = run({ schedule: s, from: "2026-04-04T12:00:00Z", to: "2026-04-05T12:00:00Z" });
        expect(starts(slots)).toEqual(["2026-04-04T15:30:00.000Z", "2026-04-04T16:30:00.000Z", "2026-04-04T17:00:00.000Z", "2026-04-04T17:30:00.000Z", "2026-04-04T18:00:00.000Z", "2026-04-04T18:30:00.000Z", "2026-04-04T19:00:00.000Z", "2026-04-04T19:30:00.000Z"]);
    });

    it("southern hemisphere: Sydney 09:00 is 22:00Z in January and 23:00Z in July", () => {
        const s = schedule("Australia/Sydney", { weekly: [{ weekday: 1, startMinute: 9 * H, endMinute: 10 * H }] });
        expect(iso(run({ schedule: s, from: "2026-01-11T00:00:00Z", to: "2026-01-12T12:00:00Z" })[0].start)).toBe("2026-01-11T22:00:00.000Z");
        expect(iso(run({ schedule: s, from: "2026-07-12T00:00:00Z", to: "2026-07-13T12:00:00Z" })[0].start)).toBe("2026-07-12T23:00:00.000Z");
    });

    it("date line: an Auckland Monday window is still Monday for the host while it is Sunday in Pago Pago", () => {
        const s = schedule("Pacific/Auckland", { weekly: [{ weekday: 1, startMinute: 9 * H, endMinute: 10 * H }] });
        const slots = run({ schedule: s, from: "2026-11-01T00:00:00Z", to: "2026-11-03T00:00:00Z" });
        expect(starts(slots)).toEqual(["2026-11-01T20:00:00.000Z", "2026-11-01T20:30:00.000Z"]);
        expect(localDateOf(slots[0].start, "Pacific/Pago_Pago")).toBe("2026-11-01");
        expect(localDateOf(slots[0].start, "Pacific/Auckland")).toBe("2026-11-02");
    });

    it("3 week US/EU mismatch: the host's wall clock grid does not move when the attendee's zone changes", () => {
        const s = schedule("America/New_York", { weekly: workWeek(9 * H, 10 * H) });
        for (const [day, utcHour] of [["2026-03-03", 14], ["2026-03-10", 13], ["2026-03-31", 13]] as const) {
            const slots = run({ schedule: s, from: `${day}T00:00:00Z`, to: `${addDaysToDate(day, 1)}T00:00:00Z` });
            expect(iso(slots[0].start)).toBe(`${day}T${String(utcHour).padStart(2, "0")}:00:00.000Z`);
        }
    });
});

describe("rules", () => {
    const base = { schedule: schedule("Europe/Berlin"), from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z" };

    it("minimum notice hides slots earlier than now + notice", () => {
        const now = Date.parse("2026-11-02T10:10:00Z"); // 11:10 Berlin
        const slots = run({ ...base, now, schedule: schedule("Europe/Berlin", { minNoticeMin: 120 }) });
        expect(iso(slots[0].start)).toBe("2026-11-02T12:30:00.000Z"); // first aligned start at or after 13:10 local is 13:30
    });

    it("the horizon is counted in local days: maxDaysAhead 1 offers today and tomorrow only", () => {
        const now = Date.parse("2026-11-02T06:00:00Z");
        const slots = run({ schedule: schedule("Europe/Berlin", { maxDaysAhead: 1 }), now, from: "2026-11-02T00:00:00Z", to: "2026-11-09T00:00:00Z" });
        expect([...new Set(slots.map((s) => localDateOf(s.start, "Europe/Berlin")))]).toEqual(["2026-11-02", "2026-11-03"]);
    });

    it("busy time removes overlapping starts and a buffer widens the hole on both sides", () => {
        const busy: Interval[] = [{ start: Date.parse("2026-11-02T10:00:00Z"), end: Date.parse("2026-11-02T11:00:00Z") }];
        const plain = run({ ...base, busy });
        expect(starts(plain)).not.toContain("2026-11-02T10:00:00.000Z");
        expect(starts(plain)).not.toContain("2026-11-02T10:30:00.000Z");
        expect(starts(plain)).toContain("2026-11-02T09:30:00.000Z"); // ends exactly when the busy block starts
        expect(starts(plain)).toContain("2026-11-02T11:00:00.000Z");
        const buffered = run({ ...base, busy, schedule: schedule("Europe/Berlin", { bufferBeforeMin: 15, bufferAfterMin: 10 }) });
        // the gap is max(before, after) = 15 minutes either side: 09:30 (ends 10:00, touches the block) and 11:00 are gone
        expect(starts(buffered)).not.toContain("2026-11-02T09:30:00.000Z");
        expect(starts(buffered)).not.toContain("2026-11-02T11:00:00.000Z");
        expect(starts(buffered)).toContain("2026-11-02T09:00:00.000Z");
        expect(starts(buffered)).toContain("2026-11-02T11:30:00.000Z");
    });

    it("existing bookings and active holds block exactly like busy time", () => {
        const at = (h: number) => ({ start: Date.parse(`2026-11-02T${h}:00:00Z`), end: Date.parse(`2026-11-02T${h}:30:00Z`) });
        const slots = run({ ...base, bookings: [at(10)], holds: [at(12)] });
        expect(starts(slots)).not.toContain("2026-11-02T10:00:00.000Z");
        expect(starts(slots)).not.toContain("2026-11-02T12:00:00.000Z");
        expect(slots).toHaveLength(14);
    });

    it("per-day cap: a local day with maxPerDay bookings offers nothing, the next day is untouched", () => {
        const b = (iso_: string) => ({ start: Date.parse(iso_), end: Date.parse(iso_) + 30 * MIN });
        const slots = run({ schedule: schedule("Europe/Berlin", { maxPerDay: 2 }), from: "2026-11-02T00:00:00Z", to: "2026-11-04T00:00:00Z", bookings: [b("2026-11-02T08:00:00Z"), b("2026-11-02T09:00:00Z")] });
        expect([...new Set(slots.map((s) => localDateOf(s.start, "Europe/Berlin")))]).toEqual(["2026-11-03"]);
    });

    it("the per-day cap counts days in the HOST's zone: a booking at 23:30 UTC is already tomorrow in Berlin", () => {
        const slots = run({
            schedule: schedule("Europe/Berlin", { maxPerDay: 1 }), from: "2026-11-02T00:00:00Z", to: "2026-11-04T00:00:00Z",
            bookings: [{ start: Date.parse("2026-11-02T23:30:00Z"), end: Date.parse("2026-11-03T00:00:00Z") }],
        });
        expect([...new Set(slots.map((s) => localDateOf(s.start, "Europe/Berlin")))]).toEqual(["2026-11-02"]);
    });

    it("date exceptions: a blocked day (holiday), a partial block and a replaced day", () => {
        const s = schedule("Europe/Berlin", {
            dateBlocks: [{ date: "2026-11-02", startMinute: 0, endMinute: 1440 }, { date: "2026-11-03", startMinute: 12 * H, endMinute: 13 * H }],
            dateOpens: [{ date: "2026-11-04", startMinute: 18 * H, endMinute: 19 * H }],
        });
        const slots = run({ schedule: s, from: "2026-11-02T00:00:00Z", to: "2026-11-05T00:00:00Z" });
        const days = slots.map((x) => `${localDateOf(x.start, "Europe/Berlin")} ${String(Math.floor(minuteOfDay(x.start, "Europe/Berlin") / 60)).padStart(2, "0")}`);
        expect(days.filter((d) => d.startsWith("2026-11-02"))).toHaveLength(0);
        expect(days.filter((d) => d === "2026-11-03 12")).toHaveLength(0);
        expect(days.filter((d) => d.startsWith("2026-11-03"))).toHaveLength(14);
        expect(days.filter((d) => d.startsWith("2026-11-04"))).toEqual(["2026-11-04 18", "2026-11-04 18"]); // replaces the 09:00 to 17:00 day
    });

    it("several windows per day and a window that touches midnight", () => {
        const s = schedule("UTC", { weekly: [{ weekday: 1, startMinute: 8 * H, endMinute: 10 * H }, { weekday: 1, startMinute: 14 * H, endMinute: 24 * H }] });
        const slots = run({ schedule: s, from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z" });
        expect(slots).toHaveLength(4 + 20);
        expect(iso(slots[slots.length - 1].start)).toBe("2026-11-02T23:30:00.000Z");
    });

    it("a meeting longer than any window is never offered; a 45 minute meeting on a 15 minute grid", () => {
        const s = schedule("UTC", { weekly: [{ weekday: 1, startMinute: 9 * H, endMinute: 9 * H + 30 }] });
        expect(run({ schedule: s, durationMin: 45, stepMin: 15, from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z" })).toHaveLength(0);
        const slots = run({ schedule: schedule("UTC", { weekly: [{ weekday: 1, startMinute: 9 * H, endMinute: 11 * H }] }), durationMin: 45, stepMin: 15, from: "2026-11-02T00:00:00Z", to: "2026-11-03T00:00:00Z" });
        expect(starts(slots)).toEqual(["2026-11-02T09:00:00.000Z", "2026-11-02T09:15:00.000Z", "2026-11-02T09:30:00.000Z", "2026-11-02T09:45:00.000Z", "2026-11-02T10:00:00.000Z", "2026-11-02T10:15:00.000Z"]);
    });

    it("is deterministic and rejects nonsense input", () => {
        const a = run(base);
        const b = run(base);
        expect(a).toEqual(b);
        expect(run({ ...base, from: "2026-11-03T00:00:00Z", to: "2026-11-02T00:00:00Z" })).toEqual([]);
        expect(() => run({ ...base, durationMin: 0 })).toThrow();
    });
});

// ---------------------------------------------------------------------------------------------------------------------
// Property tests against an independent oracle
// ---------------------------------------------------------------------------------------------------------------------

function mulberry32(seed: number) {
    return () => {
        seed |= 0;
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const ZONES = ["America/New_York", "Europe/Berlin", "Asia/Kolkata", "Australia/Adelaide", "Australia/Sydney", "Pacific/Auckland", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Australia/Lord_Howe", "Asia/Kathmandu", "America/Sao_Paulo", "UTC"];
// real transition dates plus ordinary weeks
const ANCHORS = ["2026-03-06", "2026-03-27", "2026-10-23", "2026-10-30", "2026-04-03", "2026-10-02", "2026-06-15", "2026-12-28"];
const DURATIONS = [15, 20, 30, 45, 60, 90];
const STEPS = [5, 10, 15, 20, 30, 60];

function makeCase(rnd: () => number, days: number) {
    const pick = <T,>(list: T[]) => list[Math.floor(rnd() * list.length)];
    const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
    const tz = pick(ZONES);
    const weekly: EngineSchedule["weekly"] = [];
    for (let wd = 1; wd <= 7; wd++) {
        if (rnd() < 0.3) continue;
        let cursor = int(0, 10) * 30;
        for (let i = 0, n = int(1, 3); i < n; i++) {
            const start = cursor + int(0, 6) * 15;
            const end = Math.min(1440, start + int(2, 12) * 30);
            if (start >= end) break;
            weekly.push({ weekday: wd, startMinute: start, endMinute: end });
            cursor = end + int(0, 4) * 30;
            if (cursor >= 1440) break;
        }
    }
    const anchor = pick(ANCHORS);
    const dateAt = (offset: number) => addDaysToDate(anchor, offset);
    const dateBlocks: EngineSchedule["dateBlocks"] = [];
    const dateOpens: EngineSchedule["dateOpens"] = [];
    for (let i = 0, n = int(0, 3); i < n; i++) {
        const s = int(0, 40) * 30;
        dateBlocks.push({ date: dateAt(int(0, days)), startMinute: s, endMinute: Math.min(1440, s + int(1, 16) * 30) });
    }
    if (rnd() < 0.3) {
        const s = int(0, 30) * 30;
        dateOpens.push({ date: dateAt(int(0, days)), startMinute: s, endMinute: Math.min(1440, s + int(2, 10) * 30) });
    }
    const sched: EngineSchedule = {
        timezone: tz, weekly, dateBlocks, dateOpens,
        minNoticeMin: pick([0, 0, 30, 240, 1440]), maxDaysAhead: pick([365, 365, 3, 10]),
        bufferBeforeMin: pick([0, 0, 10, 15, 30]), bufferAfterMin: pick([0, 0, 5, 15, 30]), maxPerDay: pick([null, null, 1, 3]),
    };
    const from = Date.parse(`${anchor}T00:00:00Z`) - int(0, 24) * 60 * MIN;
    const to = from + days * 24 * 60 * MIN;
    const now = from - int(-2, 40) * 60 * MIN;
    const intervals = (n: number, maxLen: number): Interval[] =>
        Array.from({ length: n }, () => {
            const start = from + int(0, days * 24 * 12) * 5 * MIN;
            return { start, end: start + int(1, maxLen) * 15 * MIN };
        });
    return { sched, from, to, now, durationMin: pick(DURATIONS), stepMin: pick(STEPS), busy: intervals(int(0, 12), 8), bookings: intervals(int(0, 6), 4), holds: intervals(int(0, 4), 4) };
}

/** Independent wall-clock oracle: is this local minute inside the working hours of the schedule? */
function wallOpen(s: EngineSchedule, date: string, wallMin: number): boolean {
    for (const b of s.dateBlocks) if (b.date === date && wallMin >= b.startMinute && wallMin < b.endMinute) return false;
    const opens = s.dateOpens.filter((o) => o.date === date);
    if (opens.length > 0) return opens.some((o) => wallMin >= o.startMinute && wallMin < o.endMinute);
    const wd = isoWeekdayOfDate(date);
    return s.weekly.some((w) => w.weekday === wd && wallMin >= w.startMinute && wallMin < w.endMinute);
}

function oracleValid(c: ReturnType<typeof makeCase>, start: number): boolean {
    const { sched, durationMin, now } = c;
    const tz = sched.timezone;
    const end = start + durationMin * MIN;
    if (start < c.from || start >= c.to) return false;
    if (minuteOfDay(start, tz) % c.stepMin !== 0) return false;
    if (start < now + sched.minNoticeMin * MIN) return false;
    const date = localDateOf(start, tz);
    if (date > addDaysToDate(localDateOf(now, tz), sched.maxDaysAhead)) return false;
    // every 5th minute plus the last one: window edges, blocks and transitions all sit on 5 minute boundaries in the generator
    const samples: number[] = [];
    for (let m = start; m < end; m += 5 * MIN) samples.push(m);
    samples.push(end - MIN);
    for (const m of samples) {
        const p = localParts(m, tz);
        if (!wallOpen(sched, `${String(p.year).padStart(4, "0")}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`, p.hour * 60 + p.minute)) return false;
    }
    const gap = Math.max(sched.bufferBeforeMin, sched.bufferAfterMin) * MIN;
    for (const list of [c.busy, c.bookings, c.holds]) for (const b of list) if (start - gap < b.end && end + gap > b.start) return false;
    if (sched.maxPerDay !== null && c.bookings.filter((b) => localDateOf(b.start, tz) === date).length >= sched.maxPerDay) return false;
    return true;
}

const toInput = (c: ReturnType<typeof makeCase>): EngineInput => ({ now: c.now, from: c.from, to: c.to, schedule: c.sched, durationMin: c.durationMin, stepMin: c.stepMin, busy: c.busy, bookings: c.bookings, holds: c.holds });

describe("property: soundness (every slot the engine offers is valid)", () => {
    it("300 random schedules in 12 zones around DST transitions", () => {
        const rnd = mulberry32(20261031);
        let offered = 0;
        for (let i = 0; i < 300; i++) {
            const c = makeCase(rnd, 14);
            const slots = computeSlotsPure(toInput(c));
            offered += slots.length;
            let prev = -Infinity;
            for (const s of slots) {
                const ctx = `case ${i} zone ${c.sched.timezone} slot ${iso(s.start)}`;
                expect(s.start, `${ctx} sorted and unique`).toBeGreaterThan(prev);
                prev = s.start;
                expect(s.start % MIN, `${ctx} minute aligned`).toBe(0);
                expect(s.end - s.start, `${ctx} duration`).toBe(c.durationMin * MIN);
                expect(oracleValid(c, s.start), `${ctx} fails the oracle (windows, notice, horizon, buffers, busy, holds, bookings, day cap)`).toBe(true);
            }
        }
        expect(offered).toBeGreaterThan(2000); // the generator must actually exercise the engine
    }, 120_000);
});

describe("property: completeness (no valid aligned start is dropped)", () => {
    it("80 random cases over 3 days, every minute checked against the oracle", () => {
        const rnd = mulberry32(777);
        let checked = 0;
        for (let i = 0; i < 80; i++) {
            const c = makeCase(rnd, 3);
            const got = new Set(computeSlotsPure(toInput(c)).map((s) => s.start));
            const first = Math.ceil(c.from / MIN) * MIN;
            for (let t = first; t < c.to; t += MIN) {
                if (minuteOfDay(t, c.sched.timezone) % c.stepMin !== 0) continue;
                const valid = oracleValid(c, t);
                checked++;
                expect(got.has(t), `case ${i} zone ${c.sched.timezone} ${iso(t)} oracle says ${valid ? "valid" : "invalid"}`).toBe(valid);
            }
        }
        expect(checked).toBeGreaterThan(5000);
    }, 120_000);
});
