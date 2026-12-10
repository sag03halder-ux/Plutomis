import { describe, expect, it } from "vitest";
import { buyingSignals, parsePostedAt, type SignalInput } from "../lib/buying-signals.js";

const NOW = new Date("2026-11-01T12:00:00Z");
const base: SignalInput = { jobTitle: "Account Executive", description: null, openRoles: 1, growth12m: null, postedAt: null, now: NOW };
const keys = (over: Partial<SignalInput>) => buyingSignals({ ...base, ...over }).signals.map((s) => s.key);

describe("buyingSignals", () => {
    it("has no signals and a low level when there is nothing to go on", () => {
        expect(buyingSignals(base)).toEqual({ signals: [], level: "low" });
    });
    it("flags a leader hire from the job title", () => {
        for (const t of ["Head of Sales", "VP Sales", "Vice President of Marketing", "Chief Revenue Officer", "Sales Director", "General Manager"]) expect(keys({ jobTitle: t }), t).toEqual(["leader_hire"]);
        for (const t of ["Account Executive", "Directory Assistant", "Sales Rep", null]) expect(keys({ jobTitle: t as string | null }), String(t)).toEqual([]);
    });
    it("flags several open roles from three, and fast growth from 20 percent", () => {
        expect(keys({ openRoles: 2 })).toEqual([]);
        expect(keys({ openRoles: 3 })).toEqual(["many_open_roles"]);
        expect(keys({ growth12m: 19 })).toEqual([]);
        expect(keys({ growth12m: 20 })).toEqual(["fast_growing"]);
        expect(keys({ growth12m: -14 })).toEqual([]);
    });
    it("flags a fresh posting within a week, never a future or old one", () => {
        expect(buyingSignals({ ...base, postedAt: new Date("2026-11-01T01:00:00Z") }).signals[0].label).toBe("Posted today");
        expect(buyingSignals({ ...base, postedAt: new Date("2026-10-31T12:00:00Z") }).signals[0].label).toBe("Posted 1 day ago");
        expect(buyingSignals({ ...base, postedAt: new Date("2026-10-25T12:00:00Z") }).signals[0].label).toBe("Posted 7 days ago");
        expect(keys({ postedAt: new Date("2026-10-24T12:00:00Z") })).toEqual([]);
        expect(keys({ postedAt: new Date("2026-11-05T12:00:00Z") })).toEqual([]);
    });
    it("reads the job post for building something new, and for funding", () => {
        expect(keys({ description: "You will build out the sales team from scratch." })).toEqual(["building_language"]);
        expect(keys({ description: "This is our first dedicated hire in the function." })).toEqual(["building_language"]);
        expect(keys({ description: "We recently raised a Series B and are growing fast." })).toEqual(["funding_mention"]);
        expect(keys({ description: "We are a team that likes to build things." })).toEqual([]);
        expect(keys({ description: "Backed up our data" })).toEqual([]);
    });
    it("uses funding found by search in place of the job post's mention, never both", () => {
        const r = buyingSignals({ ...base, description: "We raised Series A.", fundingEvidence: "raised $5M (TechCrunch)" });
        expect(r.signals.map((s) => s.key)).toEqual(["funding_found"]);
        expect(r.signals[0].label).toBe("Funding found: raised $5M (TechCrunch)");
    });
    it("rates the level from the weights: high at 5, medium at 3", () => {
        expect(buyingSignals({ ...base, jobTitle: "Head of Sales", openRoles: 3, growth12m: 25 }).level).toBe("high");           // 2+2+2
        expect(buyingSignals({ ...base, jobTitle: "Head of Sales", postedAt: new Date("2026-10-30T12:00:00Z") }).level).toBe("medium"); // 2+1
        expect(buyingSignals({ ...base, jobTitle: "Head of Sales" }).level).toBe("low");                                              // 2
        expect(buyingSignals({ ...base, openRoles: 3, growth12m: 30 }).level).toBe("medium");                                         // 2+2 = 4
        expect(buyingSignals({ ...base, openRoles: 3, growth12m: 30, description: "build the team from scratch" }).level).toBe("high"); // 6
    });
    it("writes labels without long dashes", () => {
        const r = buyingSignals({ ...base, jobTitle: "VP Sales", openRoles: 4, growth12m: 40, postedAt: NOW, description: "greenfield, Series A" });
        for (const s of r.signals) expect(s.label).not.toMatch(/[–—]/);
    });
});

describe("parsePostedAt", () => {
    it("reads ISO text, epoch milliseconds and epoch seconds", () => {
        expect(parsePostedAt("2026-10-30T00:00:00Z")!.toISOString()).toBe("2026-10-30T00:00:00.000Z");
        expect(parsePostedAt(1793387125000)!.getUTCFullYear()).toBe(2026);
        expect(parsePostedAt(1793387125)!.getUTCFullYear()).toBe(2026);
    });
    it("gives null for anything else", () => {
        for (const v of [null, undefined, "", "soon", 0, -1, NaN, {}]) expect(parsePostedAt(v)).toBeNull();
    });
});
