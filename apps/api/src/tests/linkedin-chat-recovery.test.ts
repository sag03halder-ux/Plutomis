/**
 * lib/linkedin-chat-recovery.ts: finding a lead's chat in the account's chat list, telling a lead's own final failure from a provider or account problem,
 * and the error note on a lead.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn(async (..._a: any[]) => ({ affectedRows: 1 })) }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute, query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));

import { CHAT_ERROR_PREFIX, clearLeadChatError, findChatIdForProfile, isChatGone, isLeadSpecificSendFailure, markLeadChatError, unipileAccountHealthy } from "../lib/linkedin-chat-recovery.js";

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn() };
const realFetch = globalThis.fetch;
const respond = (status: number, body: any) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

beforeAll(() => {
    process.env.UNIPILE_API_KEY = "k";
    process.env.UNIPILE_API_URL = "http://unipile.test";
});
beforeEach(() => {
    mocks.execute.mockClear();
    log.warn.mockClear();
});
afterEach(() => {
    globalThis.fetch = realFetch;
});

describe("isChatGone", () => {
    it("is true for a 404 or 410 answer and nothing else", () => {
        expect(isChatGone({ ok: false, status: 404 })).toBe(true);
        expect(isChatGone({ ok: false, status: 410 })).toBe(true);
        for (const status of [400, 401, 403, 422, 429, 500, 503]) expect(isChatGone({ ok: false, status })).toBe(false);
        expect(isChatGone({ ok: true, data: {} })).toBe(false);
        expect(isChatGone(null)).toBe(false);
    });
});

describe("isLeadSpecificSendFailure", () => {
    it("is true when the recipient is refused or the conversation cannot be found or started", () => {
        expect(isLeadSpecificSendFailure({ ok: false, skipped: true, error: "invalid_recipient" })).toBe(true);
        for (const status of [400, 404, 410, 422]) expect(isLeadSpecificSendFailure({ ok: false, status })).toBe(true);
    });
    it("is false for a rate limit, an outage, an auth problem or a success (those would hit every lead or are not failures)", () => {
        for (const status of [401, 403, 408, 429, 500, 502, 503, 504]) expect(isLeadSpecificSendFailure({ ok: false, status })).toBe(false);
        expect(isLeadSpecificSendFailure({ ok: true, data: {} })).toBe(false);
        expect(isLeadSpecificSendFailure(undefined)).toBe(false);
    });
});

describe("findChatIdForProfile", () => {
    const list = (pages: any[][]) => {
        const seen: string[] = [];
        globalThis.fetch = vi.fn(async (url: any) => {
            seen.push(String(url));
            const cursor = new URL(String(url)).searchParams.get("cursor");
            const i = cursor ? Number(cursor) : 0;
            return respond(200, { items: pages[i] ?? [], cursor: i + 1 < pages.length ? String(i + 1) : null });
        }) as any;
        return seen;
    };

    it("reads /api/v1/chats (not /users/chats) and matches on attendee_provider_id", async () => {
        const seen = list([[{ id: "c1", attendee_provider_id: "other" }, { id: "c2", attendee_provider_id: "ACoWanted" }]]);
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBe("c2");
        expect(seen).toHaveLength(1);
        expect(seen[0]).toContain("/api/v1/chats?");
        expect(seen[0]).not.toContain("/users/chats");
        expect(seen[0]).toContain("account_id=uni-1");
    });

    it("follows the cursor to later pages and stops at the page that has the chat", async () => {
        const seen = list([[{ id: "a", attendee_provider_id: "x" }], [{ id: "b", attendee_provider_id: "y" }], [{ id: "c", attendee_provider_id: "ACoWanted" }], [{ id: "d", attendee_provider_id: "z" }]]);
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBe("c");
        expect(seen).toHaveLength(3);
    });

    it("gives up after 8 pages and when the list ends without the person", async () => {
        const many = Array.from({ length: 20 }, (_, i) => [{ id: `p${i}`, attendee_provider_id: `n${i}` }]);
        const seen = list(many);
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBeNull();
        expect(seen).toHaveLength(8);
        list([[{ id: "a", attendee_provider_id: "x" }]]);
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBeNull();
    });

    it("is null, never a throw, when the list cannot be read or inputs are missing", async () => {
        globalThis.fetch = vi.fn(async () => respond(503, {})) as any;
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBeNull();
        globalThis.fetch = vi.fn(async () => { throw new Error("network down"); }) as any;
        expect(await findChatIdForProfile("uni-1", "ACoWanted", log)).toBeNull();
        expect(await findChatIdForProfile("", "ACoWanted", log)).toBeNull();
        expect(await findChatIdForProfile("uni-1", "", log)).toBeNull();
    });
});

describe("unipileAccountHealthy", () => {
    it("is true only when every source of the account is OK", async () => {
        globalThis.fetch = vi.fn(async () => respond(200, { sources: [{ status: "OK" }] })) as any;
        expect(await unipileAccountHealthy("uni-1", log)).toBe(true);
        globalThis.fetch = vi.fn(async () => respond(200, { sources: [{ status: "OK" }, { status: "CREDENTIALS" }] })) as any;
        expect(await unipileAccountHealthy("uni-1", log)).toBe(false);
        globalThis.fetch = vi.fn(async () => respond(200, { sources: [] })) as any;
        expect(await unipileAccountHealthy("uni-1", log)).toBe(false);
    });
    it("is false when Unipile cannot say", async () => {
        globalThis.fetch = vi.fn(async () => respond(404, {})) as any;
        expect(await unipileAccountHealthy("uni-1", log)).toBe(false);
        globalThis.fetch = vi.fn(async () => { throw new Error("timeout"); }) as any;
        expect(await unipileAccountHealthy("uni-1", log)).toBe(false);
    });
});

describe("markLeadChatError / clearLeadChatError", () => {
    it("writes the note on the lead, then stops it only while it is still in the follow-up sequence", async () => {
        await markLeadChatError("lead-1", "the conversation could not be found", log);
        expect(mocks.execute).toHaveBeenCalledTimes(2);
        const [note, stop] = mocks.execute.mock.calls;
        expect(String(note[0])).toMatch(/SET error_message = \?/);
        expect(note[1][0]).toBe(`${CHAT_ERROR_PREFIX}: the conversation could not be found`);
        expect(note[1][2]).toBe("lead-1");
        expect(String(stop[0])).toMatch(/status = 'failed', process_step = 'failed'/);
        expect(String(stop[0])).toMatch(/status IN \('accepted', 'messaged'\) AND process_step = 'follow_up_message'/);
    });
    it("caps a long reason and never throws when the write fails", async () => {
        await markLeadChatError("lead-1", "x".repeat(2000), log);
        expect(String(mocks.execute.mock.calls[0][1][0]).length).toBeLessThanOrEqual(500);
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        await expect(markLeadChatError("lead-1", "reason", log)).resolves.toBeUndefined();
        await expect(markLeadChatError("", "reason", log)).resolves.toBeUndefined();
    });
    it("clears only this module's note, and never on a stopped lead", async () => {
        await clearLeadChatError("lead-1");
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(String(sql)).toMatch(/status <> 'failed' AND error_message LIKE \?/);
        expect(params).toEqual(["lead-1", `${CHAT_ERROR_PREFIX}%`]);
        mocks.execute.mockRejectedValueOnce(new Error("db down"));
        await expect(clearLeadChatError("lead-1")).resolves.toBeUndefined();
    });
});

describe("cron:repair-chat-ids is registered", () => {
    it("has a definition (hourly) and a worker entry", async () => {
        const { readFileSync } = await import("node:fs");
        const { join, dirname } = await import("node:path");
        const { fileURLToPath } = await import("node:url");
        const read = (...p: string[]) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", ...p), "utf8");
        expect(read("queues", "cron-definitions.ts")).toMatch(/jobName: "cron:repair-chat-ids"[^}]*pattern: "50 \* \* \* \*"/);
        expect(read("queues", "workers.ts")).toContain("[CRON_REPAIR_CHAT_IDS_JOB]");
    });
});
