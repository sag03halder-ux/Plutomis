/** The lead's own time zone (2026-11-20: "Greater Kolkata Area" fell back to the host's New York zone) and the exact-time booking match. */
import { describe, expect, it } from "vitest";
import { ZONE_CITY, zoneFromLocation } from "../lib/bot-dates.js";
import { freshSchedState, pickZone } from "../lib/bot-scheduling.js";
import { slotAtExactTime } from "../services/bot/scheduling/turn.js";

describe("the lead's zone from a LinkedIn location", () => {
    it.each([
        ["Greater Kolkata Area", "Asia/Kolkata"], ["Kolkata, West Bengal, India", "Asia/Kolkata"], ["Greater Chennai Area", "Asia/Kolkata"], ["Hyderabad", "Asia/Kolkata"],
        ["Pune/Pimpri-Chinchwad Area", "Asia/Kolkata"], ["Gurugram, Haryana", "Asia/Kolkata"], ["Bengaluru", "Asia/Kolkata"], ["Greater Dhaka Area", "Asia/Dhaka"],
        ["Riyadh, Saudi Arabia", "Asia/Riyadh"], ["Greater Jakarta", "Asia/Jakarta"], ["Greater Manchester, England", "Europe/London"], ["Dallas-Fort Worth Metroplex", "America/Chicago"],
        ["Porto Alegre, Brazil", "America/Sao_Paulo"],
    ])("%s -> %s", (loc, zone) => expect(zoneFromLocation(loc)).toBe(zone));

    it("every zone in the city list is a real IANA zone", () => {
        for (const zone of new Set(Object.values(ZONE_CITY))) expect(() => new Intl.DateTimeFormat("en", { timeZone: zone }), zone).not.toThrow();
    });
});

describe("which zone the bot reads the lead's words in", () => {
    const NOW = Date.parse("2026-11-20T12:00:00Z");
    it("a zone only assumed from the host gives way to the lead's own zone once known", () => {
        const s = { ...freshSchedState(), timezone: "America/New_York", timezone_source: "host" as const };
        expect(pickZone(s, "Yupp", { tz: "Asia/Kolkata", source: "profile" }, "America/New_York", NOW)).toEqual({ tz: "Asia/Kolkata", source: "profile" });
    });
    it("a zone the lead stated or that came from the profile is kept", () => {
        const s = { ...freshSchedState(), timezone: "Europe/Berlin", timezone_source: "stated" as const };
        expect(pickZone(s, "ok", { tz: "Asia/Kolkata", source: "profile" }, "America/New_York", NOW).tz).toBe("Europe/Berlin");
    });
});

describe("the slot at exactly the time the lead named", () => {
    const slot = (iso: string) => ({ starts_at: iso, ends_at: new Date(Date.parse(iso) + 30 * 60_000).toISOString(), slot_token: "t", label: iso });
    const c = { tz: "Asia/Kolkata", explicitZone: false, startDate: "2026-11-21", endDate: "2026-11-21", weekdays: null, timeFrom: 1320, timeTo: 1321, exact: true, language: "en" } as any;
    it("finds 10 PM India time on the named day", () => {
        expect(slotAtExactTime(c, [slot("2026-11-21T16:30:00.000Z")])?.starts_at).toBe("2026-11-21T16:30:00.000Z");
    });
    it("another time, another day, a range or several days do not count", () => {
        expect(slotAtExactTime(c, [slot("2026-11-21T17:00:00.000Z")])).toBeNull();
        expect(slotAtExactTime(c, [slot("2026-11-22T16:30:00.000Z")])).toBeNull();
        expect(slotAtExactTime({ ...c, exact: false, timeTo: 1440 }, [slot("2026-11-21T16:30:00.000Z")])).toBeNull();
        expect(slotAtExactTime({ ...c, endDate: "2026-11-22" }, [slot("2026-11-21T16:30:00.000Z")])).toBeNull();
        expect(slotAtExactTime({ ...c, startDate: null, endDate: null }, [slot("2026-11-21T16:30:00.000Z")])).toBeNull();
        expect(slotAtExactTime(null, [slot("2026-11-21T16:30:00.000Z")])).toBeNull();
    });
});
