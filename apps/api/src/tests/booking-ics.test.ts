/** ICS golden files (RFC 5545 / 5546): stable UID, SEQUENCE, UTC times, METHOD, escaping, folding, CRLF. Set UPDATE_GOLDEN=1 to rewrite. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { buildIcs, foldLine, icsEscape, icsUtc, type IcsInput } from "../services/booking/ics.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "golden");
const golden = (name: string, actual: string) => {
    const file = join(dir, name);
    if (process.env.UPDATE_GOLDEN === "1" || !existsSync(file)) writeFileSync(file, actual);
    expect(actual).toBe(readFileSync(file, "utf8"));
};

const base: IcsInput = {
    uid: "6f1c2a4e-8b7d-4f3a-9c21-0d5e7a9b1c3f@bookings.plutomis",
    sequence: 0,
    method: "PUBLISH",
    status: "CONFIRMED",
    startsAtMs: Date.UTC(2026, 10, 3, 14, 0),
    endsAtMs: Date.UTC(2026, 10, 3, 14, 30),
    stampMs: Date.UTC(2026, 9, 31, 9, 15, 30),
    summary: "Discovery call with Jane Doe",
    description: "Join: https://meet.google.com/abc-defg-hij",
    location: "https://meet.google.com/abc-defg-hij",
    url: "https://meet.google.com/abc-defg-hij",
    attendeeEmail: "jane@example.com",
    attendeeName: "Jane Doe",
};

describe("ICS golden files", () => {
    it("a confirmed meeting with an attendee", () => golden("booking-confirmed.ics", buildIcs(base)));
    it("a reschedule keeps the UID and bumps SEQUENCE", () =>
        golden("booking-rescheduled.ics", buildIcs({ ...base, sequence: 1, startsAtMs: Date.UTC(2026, 10, 4, 15, 0), endsAtMs: Date.UTC(2026, 10, 4, 15, 30), stampMs: Date.UTC(2026, 10, 1, 8, 0) })));
    it("a cancel is METHOD:CANCEL, STATUS:CANCELLED with a higher SEQUENCE and the same UID", () =>
        golden("booking-cancelled.ics", buildIcs({ ...base, sequence: 2, method: "CANCEL", status: "CANCELLED", stampMs: Date.UTC(2026, 10, 2, 8, 0) })));
    it("no attendee address: no ATTENDEE and no ORGANIZER lines", () => {
        const text = buildIcs({ ...base, attendeeEmail: null, attendeeName: null });
        expect(text).not.toContain("ATTENDEE");
        expect(text).not.toContain("ORGANIZER");
        golden("booking-no-attendee.ics", text);
    });
    it("text with commas, semicolons, backslashes, line breaks, quotes and non-ASCII is escaped and folded", () =>
        golden("booking-escaped.ics", buildIcs({
            ...base,
            summary: "Intro, \"Q4\" plan; budget \\ scope",
            description: "Line one\nLine two\r\nLine three, with a comma; and a semicolon. " + "Ünïcödé café 日本語のテキスト ".repeat(6),
            location: "Berlin, Alexanderplatz 1; 3rd floor",
            attendeeName: "Zoë \"Z\" O'Neil; Jr.",
            url: null,
        })));
});

describe("ICS details", () => {
    it("every line ends with CRLF and no line exceeds 75 octets", () => {
        const text = buildIcs({ ...base, description: "x".repeat(400) + " 日本語".repeat(40) });
        expect(text.endsWith("\r\n")).toBe(true);
        expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
        for (const line of text.split("\r\n").filter(Boolean)) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    });
    it("unfolding gives back the original text, and folding never splits a multi-byte character", () => {
        const original = "SUMMARY:" + "日本語".repeat(60);
        const folded = foldLine(original);
        expect(folded.split("\r\n").length).toBeGreaterThan(1);
        expect(folded.replace(/\r\n /g, "")).toBe(original);
        expect(folded).not.toContain("�");
    });
    it("times are UTC with a Z suffix", () => {
        expect(icsUtc(Date.UTC(2026, 2, 8, 7, 0, 0))).toBe("20260308T070000Z");
        const text = buildIcs(base);
        expect(text).toContain("DTSTART:20261103T140000Z");
        expect(text).toContain("DTEND:20261103T143000Z");
        expect(text).not.toMatch(/DTSTART;TZID/);
    });
    it("escapes per RFC 5545 and removes control characters", () => {
        expect(icsEscape("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
        expect(icsEscape("a\u0000b\u0007c")).toBe("abc");
    });
    it("rejects an end before the start", () => {
        expect(() => buildIcs({ ...base, endsAtMs: base.startsAtMs })).toThrow();
    });
    it("an injected line break in a name cannot add a property", () => {
        const text = buildIcs({ ...base, summary: "Hi\r\nATTENDEE:mailto:evil@example.com", attendeeName: 'x"\r\nORGANIZER:mailto:evil@example.com' });
        const lines = text.replace(/\r\n /g, "").split("\r\n");
        expect(lines.filter((l) => l.startsWith("ORGANIZER"))).toHaveLength(0);
        expect(lines.filter((l) => l.startsWith("ATTENDEE"))).toHaveLength(1);
        expect(lines.filter((l) => l.startsWith("ATTENDEE")).every((l) => l.endsWith("mailto:jane@example.com"))).toBe(true);
    });
});
