import { describe, expect, it } from "vitest";
import { AttentionCache } from "../services/dashboard/attention-cache.js";
import { campaignAccountIds, campaignSendProblems, hasNoActiveDay, rankAttention, type AttentionItem } from "../services/dashboard/attention-rules.js";

const item = (over: Partial<AttentionItem>): AttentionItem => ({
    id: "x", kind: "drafts_pending", severity: "warning", title: "t", detail: "", count: 1, at: null, action: { label: "Open", href: "/" }, ...over,
});

describe("rankAttention", () => {
    it("puts danger before warning before info, then the kind order", () => {
        const ranked = rankAttention([
            item({ id: "outcome", kind: "bookings_outcome", severity: "info" }),
            item({ id: "drafts", kind: "drafts_pending" }),
            item({ id: "replies", kind: "replies_waiting" }),
            item({ id: "conn", kind: "connection_problem", severity: "danger" }),
            item({ id: "handoff", kind: "handoffs_open" }),
        ]);
        expect(ranked.map((i) => i.id)).toEqual(["conn", "handoff", "replies", "drafts", "outcome"]);
    });
    it("within a kind the one waiting longest comes first, and the order is stable", () => {
        const a = item({ id: "a", kind: "campaign_stalled", severity: "info", at: "2026-10-30T00:00:00.000Z" });
        const b = item({ id: "b", kind: "campaign_stalled", severity: "info", at: "2026-10-25T00:00:00.000Z" });
        const c = item({ id: "c", kind: "campaign_stalled", severity: "info", at: null });
        expect(rankAttention([a, c, b]).map((i) => i.id)).toEqual(["b", "a", "c"]);
        expect(rankAttention([c, a, b]).map((i) => i.id)).toEqual(["b", "a", "c"]);
    });
    it("does not change its input", () => {
        const input = [item({ id: "z" }), item({ id: "a", severity: "danger" })];
        rankAttention(input);
        expect(input.map((i) => i.id)).toEqual(["z", "a"]);
    });
});

describe("hasNoActiveDay", () => {
    const day = (active: boolean) => ({ active, from: "09:00", to: "17:00" });
    it("is true only when a schedule exists and every day is off", () => {
        expect(hasNoActiveDay({ monday: day(false), tuesday: day(false) })).toBe(true);
        expect(hasNoActiveDay({ monday: day(false), tuesday: day(true) })).toBe(false);
    });
    it("treats no schedule or junk as always on, like the sender", () => {
        expect(hasNoActiveDay(null)).toBe(false);
        expect(hasNoActiveDay("")).toBe(false);
        expect(hasNoActiveDay({})).toBe(false);
        expect(hasNoActiveDay("not json")).toBe(false);
    });
    it("reads a double encoded string", () => {
        expect(hasNoActiveDay(JSON.stringify(JSON.stringify({ monday: day(false) })))).toBe(true);
    });
});

describe("campaignSendProblems", () => {
    const accounts = new Map([["a1", { id: "a1", status: "active" }], ["a2", { id: "a2", status: "disconnected" }]]);
    it("is empty for a healthy campaign", () => {
        expect(campaignSendProblems({ linkedin_account_ids: '["a1"]' }, accounts)).toEqual([]);
    });
    it("flags no account, using the legacy single column as a fallback", () => {
        expect(campaignSendProblems({ linkedin_account_ids: "[]" }, accounts).map((p) => p.code)).toEqual(["no_account"]);
        expect(campaignSendProblems({ linkedin_account_ids: "[]", linkedin_account_id: "a1" }, accounts)).toEqual([]);
    });
    it("flags accounts that are disconnected or deleted, but not when one still works", () => {
        expect(campaignSendProblems({ linkedin_account_ids: '["a2"]' }, accounts).map((p) => p.code)).toEqual(["account_not_active"]);
        expect(campaignSendProblems({ linkedin_account_ids: '["gone"]' }, accounts).map((p) => p.code)).toEqual(["account_not_active"]);
        expect(campaignSendProblems({ linkedin_account_ids: '["a1","a2"]' }, accounts)).toEqual([]);
    });
    it("flags an empty follow-up step and a schedule with every day off", () => {
        const flow = JSON.stringify([{ id: "follow_up", isActive: true }]);
        const codes = campaignSendProblems(
            { linkedin_account_ids: '["a1"]', flow_settings: flow, follow_up_messages: "[]", working_hours: { monday: { active: false } } },
            accounts,
        ).map((p) => p.code);
        expect(codes).toEqual(["follow_up_empty", "no_working_day"]);
    });
});

describe("campaignAccountIds", () => {
    it("ignores junk", () => {
        expect(campaignAccountIds({ linkedin_account_ids: "nope" })).toEqual([]);
        expect(campaignAccountIds({ linkedin_account_ids: [1, "a", ""] })).toEqual(["a"]);
    });
});

describe("AttentionCache", () => {
    it("serves within the ttl, expires after it, and keys by workspace, user and role", () => {
        const cache = new AttentionCache<string>(1000);
        const k = AttentionCache.key("w1", "u1", "admin");
        cache.set(k, "v", 0);
        expect(cache.get(k, 999)).toBe("v");
        expect(cache.get(k, 1000)).toBeUndefined();
        cache.set(k, "v", 0);
        expect(cache.get(AttentionCache.key("w1", "u1", "member"), 1)).toBeUndefined();
        expect(cache.get(AttentionCache.key("w2", "u1", "admin"), 1)).toBeUndefined();
    });
    it("cannot confuse ids that share a prefix", () => {
        const cache = new AttentionCache<string>(1000);
        cache.set(AttentionCache.key("w", "u1", "r"), "a", 0);
        expect(cache.get(AttentionCache.key("w", "u", "1r"), 1)).toBeUndefined();
    });
    it("forgets a workspace", () => {
        const cache = new AttentionCache<string>(1000);
        cache.set(AttentionCache.key("w1", "u", "r"), "a", 0);
        cache.set(AttentionCache.key("w2", "u", "r"), "b", 0);
        cache.clearWorkspace("w1");
        expect(cache.get(AttentionCache.key("w1", "u", "r"), 1)).toBeUndefined();
        expect(cache.get(AttentionCache.key("w2", "u", "r"), 1)).toBe("b");
    });
});
