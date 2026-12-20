import { describe, it, expect, vi } from "vitest";
import { commentsToday, deriveFeedStatus, entryFromActionResult, failureReasonFor, linkedinPostUrl } from "../lib/feed-activity.js";

const NOW = new Date("2026-11-03T10:00:00Z"); // a Tuesday
const hours = (active: boolean) => JSON.stringify(Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { active, from: "00:00", to: "23:30" }])));
const account = { id: "a", status: "active", daily_metrics: null, weekly_message_limit: 70 };

describe("feed activity entries from job results", () => {
    it("maps a posted comment with the post and the like", () => {
        const e = entryFromActionResult({ success: true, comment_posted: true, reaction_posted: true, post_id: "activity:1", post_author: "Priya N.", post_excerpt: "  Hiring   is\nbroken ", post_url: "https://www.linkedin.com/feed/update/urn:li:activity:1/", comment_text: "Good point" });
        expect(e).toMatchObject({ outcome: "posted", reason_code: null, post_author: "Priya N.", post_excerpt: "Hiring is broken", comment_text: "Good point", liked: true });
    });
    it("maps skips by their reason and ignores inactive settings", () => {
        expect(entryFromActionResult({ success: true, skipped: true, reason: "no_matching_posts" })).toEqual({ outcome: "skipped", reason_code: "no_matching_posts" });
        expect(entryFromActionResult({ success: false, reason: "settings_inactive" })).toBeNull();
        expect(entryFromActionResult(null)).toBeNull();
    });
    it("maps failures to a plain reason and keeps the error short", () => {
        expect(entryFromActionResult({ success: false, error: "Feed API error: 429" })).toMatchObject({ outcome: "failed", reason_code: "feed_fetch_failed" });
        expect(entryFromActionResult({ success: false, error: "Comment API error: 500", comment_posted: false, post_author: "X" })).toMatchObject({ reason_code: "comment_failed", post_author: "X" });
        expect(entryFromActionResult({ success: false, error: "x".repeat(900) })!.error!.length).toBeLessThanOrEqual(500);
        expect(failureReasonFor("Failed to generate AI comment")).toBe("comment_generation_failed");
        expect(failureReasonFor("LinkedIn account not found (deleted?). Settings deactivated.")).toBe("settings_deactivated");
        expect(failureReasonFor("boom")).toBe("unexpected_error");
    });
    it("builds a LinkedIn link only from a typed urn", () => {
        expect(linkedinPostUrl(null, "urn:li:fsd_socialDetail:(urn:li:ugcPost:77,urn:li:ugcPost:77)")).toBe("https://www.linkedin.com/feed/update/urn:li:ugcPost:77/");
        expect(linkedinPostUrl("12345", undefined)).toBeNull();
    });
});

describe("status strip", () => {
    const base = { is_active: true, daily_interaction_limit: 10, interactions_today: 0, last_run_date: null, working_hours: hours(true), schedule_timezone: "UTC" };
    it("counts today only when the counter belongs to today (UTC)", () => {
        expect(commentsToday({ interactions_today: 4, last_run_date: "2026-11-03T01:00:00Z" }, NOW)).toBe(4);
        expect(commentsToday({ interactions_today: 4, last_run_date: "2026-11-02T23:59:00Z" }, NOW)).toBe(0);
        expect(commentsToday({ interactions_today: 4, last_run_date: null }, NOW)).toBe(0);
    });
    it("is paused whatever else is true, and never reports running for a paused row", () => {
        expect(deriveFeedStatus({ ...base, is_active: false }, account, NOW).state).toBe("paused");
        expect(deriveFeedStatus({ ...base, is_active: false }, null, NOW).state).toBe("paused");
    });
    it("needs attention before limits or hours when the account is missing or not active", () => {
        expect(deriveFeedStatus(base, null, NOW).state).toBe("needs_attention");
        expect(deriveFeedStatus(base, { ...account, status: "disconnected" }, NOW).state).toBe("needs_attention");
    });
    it("reports the daily limit, the shared account comment cap (14 a day, messages do not count), hours and an empty feed", () => {
        expect(deriveFeedStatus({ ...base, interactions_today: 10, last_run_date: NOW.toISOString() }, account, NOW)).toMatchObject({ state: "daily_limit", comments_today: 10, daily_limit: 10 });
        const metrics = JSON.stringify({ "2026-11-03": { messages_sent: 7, feed_comments: 14 } });
        vi.useFakeTimers(); vi.setSystemTime(NOW);
        expect(deriveFeedStatus(base, { ...account, daily_metrics: metrics }, NOW)).toMatchObject({ state: "account_limit", budget_remaining: 0 });
        expect(deriveFeedStatus({ ...base, working_hours: hours(false) }, account, NOW).state).toBe("outside_hours");
        expect(deriveFeedStatus({ ...base, last_outcome: "skipped", last_reason: "no_matching_posts" }, account, NOW).state).toBe("nothing_to_engage");
        expect(deriveFeedStatus({ ...base, last_outcome: "failed", last_reason: "comment_failed" }, account, NOW).state).toBe("running");
        expect(deriveFeedStatus(base, account, NOW)).toMatchObject({ state: "running", budget_remaining: 14 });
        vi.useRealTimers();
    });
});
