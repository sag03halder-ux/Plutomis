/**
 * Counting a sent message against the lead's campaign. sendChatMessage loaded the lead as
 * "SELECT id, profile_id, chat_id", so `lead.campaign_id` was always undefined and NO message was ever
 * counted on a campaign (Ayush's campaign showed 0 messages). Leads imported through a lead sheet also
 * have campaign_id NULL, so the sheet's campaign must be found too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    execute: vi.fn(),
    increment: vi.fn(),
    sendMsg: vi.fn(),
    createChat: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, execute: mocks.execute, query: vi.fn() }));
vi.mock("../lib/unipile.js", () => ({
    sendLinkedInChatMessage: mocks.sendMsg,
    createLinkedInChat: mocks.createChat,
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile" }),
}));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1", weekly_message_limit: null } }),
}));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));

import { resolveCampaignIdForLead } from "../lib/lead-campaign.js";
import { sendChatMessage } from "../services/send-chat-message.service.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
let leadRow;
let campaignBySheet;

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    Object.values(log).forEach((f) => f.mockReset());
    leadRow = { id: "lead-1", profile_id: "p1", chat_id: "chat-1", campaign_id: null, lead_sheet_id: "sheet-1" };
    campaignBySheet = { id: "camp-from-sheet" };
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.sendMsg.mockResolvedValue({ ok: true, data: { id: "msg-1" } });
    mocks.increment.mockResolvedValue({ success: true });
    mocks.createChat.mockResolvedValue({ ok: false, status: 500 });
    // the retry path asks Unipile for the chat list: never touch the network in a test
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    mocks.queryOne.mockImplementation(async (sql) => {
        if (sql.includes("FROM leads WHERE id")) {
            // like a real database: return only the columns the query asked for
            const cols = sql.match(/SELECT\s+(.+?)\s+FROM/s)[1].split(",").map((c) => c.trim());
            return cols[0] === "*" ? leadRow : Object.fromEntries(cols.map((c) => [c, leadRow[c]]));
        }
        if (sql.includes("daily_metrics FROM linkedin_accounts")) return { daily_metrics: JSON.stringify({ [new Date().toISOString().slice(0, 10)]: { messages_sent: 1 } }) };
        if (sql.includes("FROM campaigns WHERE lead_sheet_id")) return campaignBySheet;
        return null;
    });
});

afterEach(() => vi.unstubAllGlobals());

describe("resolveCampaignIdForLead", () => {
    it("uses the lead's own campaign when it has one (no query)", async () => {
        expect(await resolveCampaignIdForLead({ campaign_id: "c1", lead_sheet_id: "s1" })).toBe("c1");
        expect(mocks.queryOne).not.toHaveBeenCalled();
    });
    it("falls back to the campaign bound to the lead's sheet (active first, then most recent paused)", async () => {
        expect(await resolveCampaignIdForLead({ campaign_id: null, lead_sheet_id: "s1" })).toBe("camp-from-sheet");
        const [sql, params] = mocks.queryOne.mock.calls[0];
        expect(sql).toContain("status IN ('active', 'paused')");
        expect(sql).toContain("ORDER BY (status = 'active') DESC");
        expect(params).toEqual(["s1"]);
    });
    it("undefined when there is nothing to attach to", async () => {
        expect(await resolveCampaignIdForLead(null)).toBeUndefined();
        expect(await resolveCampaignIdForLead({ campaign_id: null, lead_sheet_id: null })).toBeUndefined();
        campaignBySheet = null;
        expect(await resolveCampaignIdForLead({ campaign_id: null, lead_sheet_id: "s1" })).toBeUndefined();
    });
});

describe("sendChatMessage counts the message on the campaign", () => {
    const send = () => sendChatMessage(null, { chat_id: "chat-1", account_id: "acc-1", text: "hi", lead_id: "lead-1" }, log);

    it("loads the campaign columns of the lead (they were missing, so nothing could be counted)", async () => {
        await send();
        const leadQuery = mocks.queryOne.mock.calls.find(([sql]) => sql.includes("FROM leads WHERE id"))[0];
        expect(leadQuery).toContain("campaign_id");
        expect(leadQuery).toContain("lead_sheet_id");
    });

    it("a lead with its own campaign_id", async () => {
        leadRow.campaign_id = "camp-direct";
        expect((await send()).success).toBe(true);
        expect(mocks.increment).toHaveBeenCalledTimes(1);
        expect(mocks.increment.mock.calls[0][1]).toMatchObject({ campaign_id: "camp-direct", metric_name: "messages_sent" });
    });

    it("a lead imported through a lead sheet (campaign_id NULL) is counted on the sheet's campaign", async () => {
        expect((await send()).success).toBe(true);
        expect(mocks.increment.mock.calls[0][1]).toMatchObject({ campaign_id: "camp-from-sheet", metric_name: "messages_sent" });
    });

    it("the per-account counter is not touched twice (claimChatSlot already did it)", async () => {
        await send();
        expect(mocks.increment.mock.calls[0][1].account_id).toBeUndefined();
    });

    it("a message with no campaign is sent and nothing is counted", async () => {
        campaignBySheet = null;
        expect((await send()).success).toBe(true);
        expect(mocks.increment).not.toHaveBeenCalled();
    });

    it("a metrics failure never fails (or re-queues) a message that was already sent", async () => {
        mocks.increment.mockRejectedValue(new Error("db down"));
        const r = await send();
        expect(r.success).toBe(true);
        expect(mocks.sendMsg).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalled();
    });

    it("a failed send counts nothing", async () => {
        mocks.sendMsg.mockResolvedValue({ ok: false, status: 500 });
        const r = await send();
        expect(r.success).toBe(false);
        expect(mocks.increment).not.toHaveBeenCalled();
    });
});
