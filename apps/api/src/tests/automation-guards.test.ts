/**
 * Guards on the automation that talks to prospects:
 *  - the chat daily limit really stops at the cap, and a failed send gives the slot back
 *  - a follow-up is claimed before it is sent (no duplicates), skipped for people who replied, and the claim is
 *    freed when the send did not happen
 *  - an {{AI:...}} tag that fails is dropped, never replaced with the author's prompt
 *  - working hours: the midnight hour is not blocked
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    sendMsg: vi.fn(),
    createChat: vi.fn(),
    groq: vi.fn(),
    increment: vi.fn(),
}));
vi.mock("@plutomis/db", () => ({ queryOne: mocks.queryOne, query: mocks.query, execute: mocks.execute, getPool: vi.fn(() => ({})) }));
vi.mock("../lib/unipile.js", () => ({
    sendLinkedInChatMessage: mocks.sendMsg,
    createLinkedInChat: mocks.createChat,
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile" }),
}));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({
    resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-1", row: { id: "acc-1", weekly_message_limit: null } }),
}));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: mocks.groq }));

import { sendChatMessage } from "../services/send-chat-message.service.js";
import { sendFollowUpMessage } from "../services/send-follow-up-message.service.js";
import { personalizeMessage } from "../lib/personalize-message.js";
import { isWithinWorkingHours } from "../lib/working-hours.js";

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const sqlOf = (call: unknown[]) => String(call[0]);

beforeEach(() => {
    Object.values(mocks).forEach((m) => m.mockReset());
    mocks.execute.mockResolvedValue({ affectedRows: 1 });
    mocks.increment.mockResolvedValue({ success: true });
    mocks.query.mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});
afterEach(() => vi.unstubAllGlobals());

describe("chat daily limit", () => {
    beforeEach(() => {
        mocks.queryOne.mockImplementation(async (sql: string) =>
            sql.includes("FROM leads WHERE id") ? { id: "lead-1", profile_id: "p1", chat_id: "chat-1", campaign_id: "c1", lead_sheet_id: null } : null,
        );
    });

    it("does not send when the account is already at its daily cap", async () => {
        // the conditional UPDATE matches no row once the count reached the limit
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        const res: any = await sendChatMessage({}, { account_id: "acc-1", text: "hi", lead_id: "lead-1", chat_id: "chat-1" }, log);
        expect(res).toMatchObject({ success: false, skipped: true });
        expect(mocks.sendMsg).not.toHaveBeenCalled();
    });

    it("gives the slot back when the send fails", async () => {
        mocks.sendMsg.mockResolvedValue({ ok: false, status: 500 });
        mocks.createChat.mockResolvedValue({ ok: false, status: 500 });
        const res: any = await sendChatMessage({}, { account_id: "acc-1", text: "hi", lead_id: "lead-1", chat_id: "chat-1" }, log);
        expect(res.success).toBe(false);
        const releases = mocks.execute.mock.calls.filter((c) => sqlOf(c).includes("GREATEST"));
        expect(releases).toHaveLength(1);
    });

    it("keeps the slot when the message went out", async () => {
        mocks.sendMsg.mockResolvedValue({ ok: true, data: { id: "m1" } });
        const res: any = await sendChatMessage({}, { account_id: "acc-1", text: "hi", lead_id: "lead-1", chat_id: "chat-1" }, log);
        expect(res.success).toBe(true);
        expect(mocks.execute.mock.calls.filter((c) => sqlOf(c).includes("GREATEST"))).toHaveLength(0);
    });
});

describe("follow-up message idempotency", () => {
    let lead: any;
    beforeEach(() => {
        lead = { id: "lead-1", profile_id: "p1", chat_id: "chat-1", status: "accepted", sent_follow_up_indexes: "[]", assigned_account_id: "acc-1", campaign_id: "c1", first_name: "Ann", name: "Ann Lee" };
        mocks.queryOne.mockImplementation(async (sql: string) => (sql.includes("FROM leads WHERE id") ? lead : sql.includes("linkedin_accounts") ? { name: "Me" } : null));
        mocks.query.mockResolvedValue([{ id: "c1", workspace_id: "ws" }]);
        // the Unipile send goes through fetch
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ id: "msg", chat_id: "chat-1" }), { status: 200, headers: { "content-type": "application/json" } })));
    });
    const send = () => sendFollowUpMessage({}, { lead_id: "lead-1", account_id: "acc-1", message: "Hello", message_index: 0, campaign_id: "c1" }, log);

    it("claims the index with one conditional UPDATE before sending", async () => {
        const res: any = await send();
        expect(res.success).toBe(true);
        const claim = mocks.execute.mock.calls.find((c) => sqlOf(c).includes("JSON_ARRAY_APPEND"));
        expect(claim).toBeTruthy();
        expect(sqlOf(claim!)).toContain("NOT JSON_CONTAINS");
        const claimOrder = mocks.execute.mock.invocationCallOrder[mocks.execute.mock.calls.indexOf(claim!)];
        const fetchOrder = (globalThis.fetch as any).mock.invocationCallOrder[0];
        expect(claimOrder).toBeLessThan(fetchOrder);
    });

    it("skips when another job already claimed it (a duplicate tick or retry)", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        const res: any = await send();
        expect(res).toMatchObject({ success: false, skipped: true });
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("skips an index that is already recorded as sent", async () => {
        lead.sent_follow_up_indexes = "[0]";
        const res: any = await send();
        expect(res).toMatchObject({ success: false, skipped: true });
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("does not message someone who already replied", async () => {
        lead.status = "replied";
        const res: any = await send();
        expect(res).toMatchObject({ success: false, skipped: true });
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("frees the claim when Unipile did not send, so a retry can", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
        mocks.createChat.mockResolvedValue({ ok: false, status: 500 });
        const res: any = await send();
        expect(res.success).toBe(false);
        const release = mocks.execute.mock.calls.find((c) => sqlOf(c).includes("SET sent_follow_up_indexes = ? WHERE id = ?"));
        expect(release).toBeTruthy();
        expect(release![1][0]).toBe("[]");
    });
});

describe("personalizeMessage {{AI:...}} tags", () => {
    const lead = { firstName: "Ann", fullName: "Ann Lee", currentCompany: "Acme" };

    it("drops the tag when the AI call fails (it used to paste the author's prompt into the message)", async () => {
        mocks.groq.mockRejectedValue(new Error("groq down"));
        const out = await personalizeMessage({ template: "Hi {{first_name}}. {{AI:opener:Write one friendly sentence about their company}} Cheers", lead, account: { name: "Me" }, log } as any);
        expect(out).not.toContain("Write one friendly sentence");
        expect(out).not.toContain("{{AI");
        expect(out).toContain("Hi Ann.");
    });

    it("drops the tag when the AI returns nothing", async () => {
        mocks.groq.mockResolvedValue({ generatedText: "  " });
        const out = await personalizeMessage({ template: "Hello {{AI:x:Say something}}!", lead, account: { name: "Me" }, log } as any);
        expect(out).not.toContain("Say something");
    });

    it("uses the AI text when it works", async () => {
        mocks.groq.mockResolvedValue({ generatedText: "Loved your launch." });
        const out = await personalizeMessage({ template: "{{AI:x:Say something}} Bye", lead, account: { name: "Me" }, log } as any);
        expect(out).toContain("Loved your launch.");
    });
});

describe("working hours at midnight", () => {
    afterEach(() => vi.useRealTimers());
    const allDay = Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => [d, { active: true, from: "00:00", to: "23:59" }]));

    it("is inside a 00:00-23:59 schedule during the 00:xx hour", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-10-28T00:20:00Z")); // Wednesday 00:20 UTC
        expect(isWithinWorkingHours({ working_hours: JSON.stringify(allDay), schedule_timezone: "UTC+00:00" })).toBe(true);
    });

    it("still blocks an inactive day and times outside the window", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-10-28T20:00:00Z"));
        const nineToFive = Object.fromEntries(Object.keys(allDay).map((d) => [d, { active: d === "monday", from: "09:00", to: "17:00" }]));
        expect(isWithinWorkingHours({ working_hours: JSON.stringify(nineToFive), schedule_timezone: "UTC+00:00" })).toBe(false); // Wednesday
    });
});
