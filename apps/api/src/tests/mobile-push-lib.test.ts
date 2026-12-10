import { describe, expect, it } from "vitest";
import {
    DEFAULT_PUSH_CATEGORIES, PUSH_CATEGORIES, buildExpoMessage, categoryForNotificationType, chunk, deepLinkFor, firstLine, groupKeyFor, isExpoPushToken, isMobilePushEnabled,
    isValidTimezone, isWithinQuietHours, localMinutes, normalizeCategories,
} from "../lib/mobile-push.js";

describe("categories and defaults (plan decision D5)", () => {
    it("replies, drafts waiting, bookings and meeting reminders are on; needs you and the daily briefing are off", () => {
        expect(DEFAULT_PUSH_CATEGORIES).toEqual({ reply_received: true, draft_waiting: true, meeting_booked: true, meeting_starting: true, needs_you: false, daily_briefing: false });
        expect([...PUSH_CATEGORIES].sort()).toEqual(Object.keys(DEFAULT_PUSH_CATEGORIES).sort());
    });

    it("stored categories are merged over the defaults; unknown keys and non booleans are dropped", () => {
        expect(normalizeCategories(null)).toEqual(DEFAULT_PUSH_CATEGORIES);
        expect(normalizeCategories("not json")).toEqual(DEFAULT_PUSH_CATEGORIES);
        expect(normalizeCategories('{"reply_received":false,"needs_you":true,"bogus":true,"draft_waiting":"yes"}')).toEqual({ ...DEFAULT_PUSH_CATEGORIES, reply_received: false, needs_you: true });
        expect(normalizeCategories(["x"])).toEqual(DEFAULT_PUSH_CATEGORIES);
    });

    it("MOBILE_PUSH_ENABLED is off unless it is exactly true", () => {
        expect(isMobilePushEnabled({} as any)).toBe(false);
        expect(isMobilePushEnabled({ MOBILE_PUSH_ENABLED: "false" } as any)).toBe(false);
        expect(isMobilePushEnabled({ MOBILE_PUSH_ENABLED: "1" } as any)).toBe(false);
        expect(isMobilePushEnabled({ MOBILE_PUSH_ENABLED: " TRUE " } as any)).toBe(true);
    });

    it("maps the notification types the app already creates to a category, and ignores the rest", () => {
        expect(categoryForNotificationType("lead_replied")).toBe("reply_received");
        expect(categoryForNotificationType("bot_draft_waiting")).toBe("draft_waiting");
        for (const t of ["meeting_booked", "meeting_rescheduled", "meeting_canceled"]) expect(categoryForNotificationType(t)).toBe("meeting_booked");
        for (const t of ["meeting_needs_attention", "calendar_needs_reauth", "copilot_alert", "bot_handoff", "email_send_failed"]) expect(categoryForNotificationType(t)).toBe("needs_you");
        expect(categoryForNotificationType("copilot_briefing")).toBe("daily_briefing");
        for (const t of ["mention", "task_assigned", "doc_comment", "", undefined, null]) expect(categoryForNotificationType(t as any)).toBeNull();
    });
});

describe("first line only", () => {
    it("takes the first non empty line", () => {
        expect(firstLine("Hi Sam,\n\nthanks for the call.\nTalk soon")).toBe("Hi Sam,");
        expect(firstLine("\n\r\n   \n  Second after blanks \nthird")).toBe("Second after blanks");
        expect(firstLine("one two")).toBe("one");
    });

    it("collapses whitespace and handles empty input", () => {
        expect(firstLine("  a   b\t c  ")).toBe("a b c");
        expect(firstLine("")).toBe("");
        expect(firstLine(null)).toBe("");
        expect(firstLine(undefined)).toBe("");
    });

    it("is at most 120 characters, ending with an ellipsis when it was cut", () => {
        const long = "x".repeat(500);
        const out = firstLine(long);
        expect(out.length).toBe(120);
        expect(out.endsWith("…")).toBe(true);
        expect(firstLine("y".repeat(120))).toBe("y".repeat(120));
        expect(firstLine("y".repeat(121)).length).toBe(120);
    });
});

describe("deep links and grouping", () => {
    it("points at the conversation or the booking", () => {
        expect(deepLinkFor("reply_received", { type: "email_thread", id: "abc-123" })).toBe("/inbox/abc-123");
        expect(deepLinkFor("draft_waiting", { type: "lead", id: "11111111-2222-3333-4444-555555555555" })).toBe("/inbox/11111111-2222-3333-4444-555555555555");
        expect(deepLinkFor("meeting_booked", { type: "booking", id: "b1" })).toBe("/calendar/b1");
        expect(deepLinkFor("meeting_starting", { type: "booking", id: "b1" })).toBe("/calendar/b1");
    });

    it("falls back to a landing screen, and never builds a path out of an unsafe id", () => {
        expect(deepLinkFor("reply_received")).toBe("/inbox");
        expect(deepLinkFor("meeting_booked", { type: "booking", id: "../../etc" })).toBe("/calendar");
        expect(deepLinkFor("reply_received", { type: "email_thread", id: "a/b?x=1" })).toBe("/inbox");
        expect(deepLinkFor("daily_briefing")).toBe("/");
        expect(deepLinkFor("needs_you")).toBe("/");
    });

    it("one conversation is one group", () => {
        expect(groupKeyFor("reply_received", { type: "lead", id: "L1" })).toBe("conv:L1");
        expect(groupKeyFor("draft_waiting", { type: "lead", id: "L1" })).toBe("conv:L1");
        expect(groupKeyFor("meeting_starting", { type: "booking", id: "B1" })).toBe("meeting:B1");
        expect(groupKeyFor("needs_you")).toBe("cat:needs_you");
    });
});

describe("quiet hours", () => {
    const at = (iso: string) => new Date(iso);

    it("a window that crosses midnight (22:00 to 07:00)", () => {
        const q = { start: "22:00", end: "07:00", timezone: "UTC" };
        expect(isWithinQuietHours(at("2026-11-02T21:59:00Z"), q)).toBe(false);
        expect(isWithinQuietHours(at("2026-11-02T22:00:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-02T23:30:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-03T00:00:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-03T06:59:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-03T07:00:00Z"), q)).toBe(false);
        expect(isWithinQuietHours(at("2026-11-03T12:00:00Z"), q)).toBe(false);
    });

    it("a window inside one day (13:00 to 14:00)", () => {
        const q = { start: "13:00", end: "14:00", timezone: "UTC" };
        expect(isWithinQuietHours(at("2026-11-02T12:59:00Z"), q)).toBe(false);
        expect(isWithinQuietHours(at("2026-11-02T13:00:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-02T13:59:00Z"), q)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-02T14:00:00Z"), q)).toBe(false);
    });

    it("is evaluated in the person's time zone, not the server's", () => {
        // 22:00 to 07:00 in Kolkata (UTC+5:30): 16:30 UTC to 01:30 UTC
        const kolkata = { start: "22:00", end: "07:00", timezone: "Asia/Kolkata" };
        expect(isWithinQuietHours(at("2026-11-02T16:29:00Z"), kolkata)).toBe(false);
        expect(isWithinQuietHours(at("2026-11-02T16:30:00Z"), kolkata)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-03T01:29:00Z"), kolkata)).toBe(true);
        expect(isWithinQuietHours(at("2026-11-03T01:30:00Z"), kolkata)).toBe(false);
        // 16:30 UTC is daytime in New York (UTC-5 in November)
        const ny = { start: "22:00", end: "07:00", timezone: "America/New_York" };
        expect(isWithinQuietHours(at("2026-11-02T16:30:00Z"), ny)).toBe(false);
        expect(isWithinQuietHours(at("2026-11-03T03:30:00Z"), ny)).toBe(true); // 22:30 in New York
    });

    it("follows daylight saving time", () => {
        const ny = { start: "22:00", end: "07:00", timezone: "America/New_York" };
        // 2026-07-01 03:00 UTC is 23:00 on June 30 in New York (UTC-4)
        expect(localMinutes(at("2026-07-01T03:00:00Z"), "America/New_York")).toBe(23 * 60);
        expect(isWithinQuietHours(at("2026-07-01T03:00:00Z"), ny)).toBe(true);
        expect(localMinutes(at("2026-12-01T03:00:00Z"), "America/New_York")).toBe(22 * 60);
    });

    it("no quiet hours when a side is missing, unreadable or both sides are equal", () => {
        const now = at("2026-11-02T23:00:00Z");
        expect(isWithinQuietHours(now, { start: null, end: null, timezone: "UTC" })).toBe(false);
        expect(isWithinQuietHours(now, { start: "22:00", end: null, timezone: "UTC" })).toBe(false);
        expect(isWithinQuietHours(now, { start: "25:00", end: "07:00", timezone: "UTC" })).toBe(false);
        expect(isWithinQuietHours(now, { start: "22:00", end: "22:00", timezone: "UTC" })).toBe(false);
    });

    it("an unknown time zone counts as UTC instead of throwing", () => {
        expect(isValidTimezone("Mars/Olympus")).toBe(false);
        expect(isValidTimezone("Asia/Kolkata")).toBe(true);
        expect(localMinutes(at("2026-11-02T23:15:00Z"), "Mars/Olympus")).toBe(23 * 60 + 15);
        expect(isWithinQuietHours(at("2026-11-02T23:15:00Z"), { start: "22:00", end: "07:00", timezone: "Mars/Olympus" })).toBe(true);
    });
});

describe("the message sent to a device", () => {
    const ev = { userId: "u1", workspaceId: "ws1", category: "reply_received" as const, title: "Priya replied", body: "Sounds good, Tuesday works.\nHere is the long rest of my private message that must never leave the server.", path: "/inbox/L1", groupKey: "conv:L1" };

    it("contains the title, the first line and the deep link, and nothing of the rest of the message", () => {
        const m = buildExpoMessage("ExponentPushToken[abcdef]", ev);
        expect(m).toMatchObject({ to: "ExponentPushToken[abcdef]", title: "Priya replied", body: "Sounds good, Tuesday works.", data: { path: "/inbox/L1", category: "reply_received", groupKey: "conv:L1", workspaceId: "ws1" } });
        expect(JSON.stringify(m)).not.toContain("private message");
        expect(JSON.stringify(m)).not.toContain("long rest");
    });

    it("cuts a very long first line to 120 characters", () => {
        const m = buildExpoMessage("ExponentPushToken[abcdef]", { ...ev, body: "z".repeat(1000) });
        expect(m.body.length).toBe(120);
        expect(JSON.stringify(m).length).toBeLessThan(900);
    });

    it("a meeting reminder expires fast, a reply lasts a day", () => {
        expect(buildExpoMessage("ExponentPushToken[abcdef]", { ...ev, category: "meeting_starting" }).ttl).toBe(900);
        expect(buildExpoMessage("ExponentPushToken[abcdef]", ev).ttl).toBe(86400);
    });

    it("only Expo tokens are accepted for sending", () => {
        expect(isExpoPushToken("ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]")).toBe(true);
        expect(isExpoPushToken("ExpoPushToken[xxxxxxxxxxxxxxxxxxxxxx]")).toBe(true);
        expect(isExpoPushToken("fcm:APA91b...")).toBe(false);
        expect(isExpoPushToken("ExponentPushToken[]")).toBe(false);
        expect(isExpoPushToken(42)).toBe(false);
    });

    it("chunks in batches of 100", () => {
        expect(chunk(Array.from({ length: 250 }, (_, i) => i)).map((c) => c.length)).toEqual([100, 100, 50]);
        expect(chunk([])).toEqual([]);
    });
});
