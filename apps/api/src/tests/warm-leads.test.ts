import { describe, expect, it } from "vitest";
import { countWarmLeads, lastPositiveSign, WARM_WINDOW_DAYS, warmLeadsSql } from "../lib/warm-leads.js";

const NOW = new Date("2026-10-30T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

describe("warm window", () => {
    it("is 3 days", () => {
        expect(WARM_WINDOW_DAYS).toBe(3);
    });
});

describe("countWarmLeads", () => {
    it("an accepted lead is warm for 3 days, then it cools", () => {
        const r = countWarmLeads(
            [
                { status: "accepted", accepted_date: daysAgo(1) },
                { status: "accepted", accepted_date: daysAgo(2.9) },
                { status: "accepted", accepted_date: daysAgo(3.1) },
                { status: "messaged", accepted_date: daysAgo(10) },
            ],
            NOW,
        );
        expect(r).toEqual({ warm: 2, cooled: 2, windowDays: 3 });
    });

    it("a reply makes a cooled lead warm again for 3 more days", () => {
        const accepted10DaysAgo = { status: "messaged", accepted_date: daysAgo(10), response_date: null };
        expect(countWarmLeads([accepted10DaysAgo], NOW)).toMatchObject({ warm: 0, cooled: 1 });
        // it replies yesterday: warm again
        expect(countWarmLeads([{ ...accepted10DaysAgo, status: "replied", response_date: daysAgo(1) }], NOW)).toMatchObject({ warm: 1, cooled: 0 });
        // and cools again once that reply is more than 3 days old
        expect(countWarmLeads([{ ...accepted10DaysAgo, status: "replied", response_date: daysAgo(4) }], NOW)).toMatchObject({ warm: 0, cooled: 1 });
    });

    it("an email reply counts too, but a stale last_email_at without a reply does not", () => {
        const r = countWarmLeads(
            [
                { status: "replied", accepted_date: daysAgo(20), last_email_at: daysAgo(1), email_reply_count: 1 },
                { status: "accepted", accepted_date: daysAgo(20), last_email_at: daysAgo(1), email_reply_count: 0 },
            ],
            NOW,
        );
        expect(r).toMatchObject({ warm: 1, cooled: 1 });
    });

    it("only connected leads count; a lead that was never accepted is neither warm nor cooled", () => {
        const r = countWarmLeads(
            [
                { status: "connection_sent", accepted_date: daysAgo(1) },
                { status: "pending" },
                { status: "declined", accepted_date: daysAgo(1) },
                { status: "ignored", accepted_date: daysAgo(1) },
            ],
            NOW,
        );
        expect(r).toMatchObject({ warm: 0, cooled: 0 });
    });

    it("completed leads that replied recently are warm; unknown dates are not", () => {
        const r = countWarmLeads(
            [
                { status: "completed", response_date: daysAgo(2) },
                { status: "accepted", accepted_date: null, response_date: null },
                { status: "accepted", accepted_date: "not a date" },
            ],
            NOW,
        );
        expect(r).toMatchObject({ warm: 1, cooled: 2 });
    });
});

describe("lastPositiveSign", () => {
    it("is the latest of accepted, replied and (replied by email)", () => {
        expect(lastPositiveSign({ accepted_date: daysAgo(9), response_date: daysAgo(2), last_email_at: daysAgo(5), email_reply_count: 2 })).toEqual(daysAgo(2));
        expect(lastPositiveSign({})).toBeNull();
    });
});

describe("warmLeadsSql", () => {
    it("has one value per placeholder and falls back to the epoch for missing dates", () => {
        const { sql, buildParams } = warmLeadsSql(" AND campaign_id = ?");
        const params = buildParams("ws", ["camp"], NOW);
        expect(sql.split("?").length - 1).toBe(params.length);
        expect(sql).toContain("GREATEST(COALESCE(accepted_date, '1970-01-01')");
        expect(params[1]).toBe("ws");
        expect(params[2]).toBe("camp");
    });
});
