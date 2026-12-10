import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { campaignAccountIds, campaignReasons } from "../lib/campaign-overview.js";

const NOW = new Date("2026-11-03T10:00:00Z");
const DAY = 86_400_000;
const allDays = (active: boolean) => JSON.stringify(Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { active, from: "00:00", to: "23:30" }])));
const acct = { id: "a1", status: "active", daily_metrics: null, weekly_connection_limit: 70 };
const camp = (over: any = {}) => ({ status: "active", linkedin_account_ids: ["a1"], working_hours: allDays(true), schedule_timezone: "UTC", flow_settings: null, follow_up_messages: null, start_date: new Date(NOW.getTime() - 30 * DAY), ...over });
const codes = (over: any, extra: any = {}) =>
    campaignReasons({ campaign: camp(over), accounts: [acct], leadTotal: 5, byStatus: { pending: 5 }, lastSendAt: new Date(NOW.getTime() - 3_600_000), now: NOW, ...extra }).map((r) => r.code);

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

describe("campaign reason chips", () => {
    it("has none for a healthy active campaign, and none for drafts and completed campaigns", () => {
        expect(codes({})).toEqual([]);
        expect(codes({ status: "draft", linkedin_account_ids: [] })).toEqual([]);
        expect(codes({ status: "completed", linkedin_account_ids: [] })).toEqual([]);
    });
    it("flags a missing sender and a disconnected one as danger", () => {
        const none = campaignReasons({ campaign: camp({ linkedin_account_ids: [] }), accounts: [acct], leadTotal: 5, byStatus: {}, lastSendAt: null, now: NOW });
        expect(none[0]).toMatchObject({ code: "no_sender", severity: "danger" });
        const off = campaignReasons({ campaign: camp(), accounts: [{ ...acct, status: "disconnected" }], leadTotal: 5, byStatus: {}, lastSendAt: null, now: NOW });
        expect(off[0]).toMatchObject({ code: "account_disconnected", severity: "danger" });
    });
    it("falls back to the single account column and tolerates a JSON string", () => {
        expect(campaignAccountIds({ linkedin_account_ids: '["x","x","y"]' })).toEqual(["x", "y"]);
        expect(campaignAccountIds({ linkedin_account_ids: "[]", linkedin_account_id: "z" })).toEqual(["z"]);
        expect(campaignAccountIds({})).toEqual([]);
    });
    it("flags the follow-up trap for active and paused campaigns", () => {
        const flow = JSON.stringify([{ id: "follow_up", isActive: true }]);
        expect(codes({ flow_settings: flow, follow_up_messages: "[]" })).toContain("no_follow_up");
        expect(codes({ status: "paused", flow_settings: flow, follow_up_messages: "[]" })).toEqual(["no_follow_up"]);
        expect(codes({ flow_settings: flow, follow_up_messages: JSON.stringify([{ message: "Hi" }]) })).toEqual([]);
    });
    it("explains waiting states as info: outside hours and the daily limit", () => {
        expect(codes({ working_hours: allDays(false) })).toEqual(["outside_hours"]);
        const day = JSON.stringify({ "2026-11-03": { invites_sent: 10 } });
        const r = campaignReasons({ campaign: camp(), accounts: [{ ...acct, daily_metrics: day }], leadTotal: 5, byStatus: { pending: 5 }, lastSendAt: new Date(NOW.getTime() - 60_000), now: NOW });
        expect(r.map((x) => [x.code, x.severity])).toEqual([["daily_limit", "info"]]);
    });
    it("flags an empty campaign and one that has been quiet for days while leads wait", () => {
        expect(codes({}, { leadTotal: 0, byStatus: {} })).toEqual(["no_leads"]);
        expect(codes({}, { lastSendAt: new Date(NOW.getTime() - 5 * DAY) })).toEqual(["stalled"]);
        expect(codes({}, { lastSendAt: null })).toEqual(["stalled"]);
        // started yesterday: not stalled yet
        expect(codes({ start_date: new Date(NOW.getTime() - DAY) }, { lastSendAt: null })).toEqual([]);
        // nothing waiting (everyone finished): not stalled
        expect(codes({}, { byStatus: { completed: 5 }, lastSendAt: new Date(NOW.getTime() - 9 * DAY) })).toEqual([]);
    });
});
