/**
 * sendInMail must send to a lead at most once, and must not take more than the daily cap.
 *
 * 2026-10-07: cron:send-inmails sent 15 InMails to the same lead in 22 minutes. The
 * send succeeded, then the bookkeeping write
 *   UPDATE leads SET inmail_sent_date = '2026-10-07T14:26:17.021Z'
 * was rejected by MariaDB ("Incorrect datetime value"), so the lead was never marked and
 * the dispatcher picked it again on every tick. The 15th send also went out against a cap
 * of 14, because the cap check could not fire at exactly the limit.
 *
 * `execute` below rejects ISO-8601 strings with a trailing Z the way MariaDB does, so these
 * tests fail on the old code for the same reason production did.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    execute: vi.fn(),
    getUnipileConfig: vi.fn(),
    incrementCampaignMetric: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: vi.fn(),
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

vi.mock("../lib/unipile.js", () => ({
    getUnipileConfig: mocks.getUnipileConfig,
}));

vi.mock("../services/increment-campaign-metric.service.js", () => ({
    incrementCampaignMetric: mocks.incrementCampaignMetric,
}));

// Personalization is exercised elsewhere; here it just returns the template.
vi.mock("../lib/personalize-message.js", () => ({
    personalizeMessage: vi.fn(async ({ template }: { template: string }) => template),
}));

import { sendInMail } from "../services/send-inmail.service.js";

const ACCOUNT_ID = "6fbf2d19-0000-4000-8000-000000000001";
const LEAD_ID = "6a798f59-0000-4000-8000-000000000004";
const CAMPAIGN_ID = "3bf48b00-0000-4000-8000-000000000002";

const INPUT = {
    profile_id: "ACoAATestProfile",
    account_id: ACCOUNT_ID,
    message: "Hi {{first_name}}",
    subject: "Quick note",
    lead_id: LEAD_ID,
    campaign_id: CAMPAIGN_ID,
};

const ISO_WITH_Z = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;

function makeLog() {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

type Call = [string, unknown[]];
function executeCalls(): Call[] {
    return mocks.execute.mock.calls.map(([sql, params]) => [String(sql), (params ?? []) as unknown[]]);
}
const claimCall = () => executeCalls().find(([sql]) => sql.includes("inmail_sent_date IS NULL"));
const releaseCalls = () => executeCalls().filter(([sql]) => sql.includes("SET inmail_sent_date = NULL"));
const noteCalls = () => executeCalls().filter(([sql]) => sql.startsWith("UPDATE leads SET error_message"));
// Account slot writes: the claim adds 1, the refund uses GREATEST(... - 1, 0).
const slotClaims = () => executeCalls().filter(([sql]) => sql.includes("UPDATE linkedin_accounts") && sql.includes(") + 1"));
const slotRefunds = () => executeCalls().filter(([sql]) => sql.includes("UPDATE linkedin_accounts") && sql.includes("GREATEST"));
const leadRecordCalls = () => executeCalls().filter(([sql]) => sql.includes("SET inbox_type"));

function mockFetch(response: { ok: boolean; status: number; body?: unknown; rawText?: string } | Error) {
    const fetchMock = vi.fn(async () => {
        if (response instanceof Error) throw response;
        return {
            ok: response.ok,
            status: response.status,
            text: async () => response.rawText ?? JSON.stringify(response.body ?? {}),
        };
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    mocks.getUnipileConfig.mockReturnValue({ apiKey: "test-key", apiUrl: "https://unipile.test" });
    mocks.incrementCampaignMetric.mockResolvedValue({ success: true });
    mocks.queryOne.mockImplementation(async (sql: string) => {
        if (sql.includes("SELECT daily_metrics FROM linkedin_accounts")) {
            return { daily_metrics: JSON.stringify({ [new Date().toISOString().split("T")[0]]: { inmails_sent: 1 } }) };
        }
        if (sql.includes("FROM linkedin_accounts")) {
            return {
                id: ACCOUNT_ID,
                account_id: "unipile-acc-1",
                account_name: "Test Account",
                linkedin_account_type: "sales_navigator",
                is_premium: 1,
                weekly_inmail_limit: 100,
            };
        }
        if (sql.includes("SELECT * FROM leads")) {
            return { id: LEAD_ID, first_name: "Rong", name: "Rong Chen", current_company: "Acme" };
        }
        if (sql.includes("SELECT id, status FROM leads")) {
            return { id: LEAD_ID, status: "pending" };
        }
        return null;
    });
    // Default: every UPDATE matches one row, with MariaDB-style strict datetime parsing.
    mocks.execute.mockImplementation(async (_sql: string, params: unknown[] = []) => {
        for (const p of params) {
            if (typeof p === "string" && ISO_WITH_Z.test(p)) {
                throw new Error(`Incorrect datetime value: '${p}' for column \`plutomis\`.\`leads\`.\`inmail_sent_date\` at row 1`);
            }
        }
        return { affectedRows: 1 };
    });
});

describe("mark before send", () => {
    it("claims the lead with a Date before the request, then records the message id", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201, body: { chat_id: "chat-1", message_id: "msg-1" } });
        const log = makeLog();

        const result = await sendInMail({}, INPUT, log);

        expect(result.success).toBe(true);
        const claim = claimCall();
        expect(claim).toBeDefined();
        expect(claim![1][0]).toBeInstanceOf(Date);
        expect(claim![1][1]).toBe(LEAD_ID);
        const claimOrder = mocks.execute.mock.invocationCallOrder[mocks.execute.mock.calls.findIndex(([sql]) => String(sql).includes("inmail_sent_date IS NULL"))];
        expect(claimOrder).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
        expect(mocks.execute).toHaveBeenCalledWith(
            "UPDATE leads SET inbox_type = ?, inmail_message_id = COALESCE(?, inmail_message_id) WHERE id = ?",
            ["inmail", "msg-1", LEAD_ID],
        );
        expect(releaseCalls()).toHaveLength(0);
        expect(slotRefunds()).toHaveLength(0);
        expect(log.error).not.toHaveBeenCalled();
    });

    it("never passes an ISO-8601 string to a datetime column", async () => {
        mockFetch({ ok: true, status: 201, body: { message_id: "msg-1" } });

        await sendInMail({}, INPUT, makeLog());

        for (const [, params] of executeCalls()) {
            for (const p of params) {
                expect(typeof p === "string" && ISO_WITH_Z.test(p)).toBe(false);
            }
        }
    });

    it("does not send, personalize or take a daily slot when the lead is already marked", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201 });
        mocks.execute.mockImplementation(async (sql: string) => ({ affectedRows: String(sql).includes("inmail_sent_date IS NULL") ? 0 : 1 }));

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ success: false, skipped: true, skip_reason: "already_sent" });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mocks.incrementCampaignMetric).not.toHaveBeenCalled();
        expect(slotClaims()).toHaveLength(0);
        expect(releaseCalls()).toHaveLength(0);
    });

    it("skips a lead that does not exist instead of sending to its profile", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201 });
        mocks.execute.mockImplementation(async () => ({ affectedRows: 0 }));
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("SELECT id, status FROM leads")) return null;
            if (sql.includes("FROM linkedin_accounts")) return { id: ACCOUNT_ID, account_id: "u", linkedin_account_type: "sales_navigator", is_premium: 1 };
            return null;
        });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ skipped: true, skip_reason: "lead_not_found" });
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("after the send", () => {
    it("still reports success, and keeps the claim, when recording the send on the lead fails", async () => {
        mockFetch({ ok: true, status: 201, body: { message_id: "msg-1" } });
        const log = makeLog();
        mocks.execute.mockImplementation(async (sql: string) => {
            if (String(sql).includes("SET inbox_type")) throw new Error("db unavailable");
            return { affectedRows: 1 };
        });

        const result = await sendInMail({}, INPUT, log);

        expect(result.success).toBe(true);
        expect(releaseCalls()).toHaveLength(0);
        expect(log.error).toHaveBeenCalledTimes(1);
    });

    it("still records the send on the lead when the campaign metric tick throws", async () => {
        mockFetch({ ok: true, status: 201, body: { message_id: "msg-1" } });
        mocks.incrementCampaignMetric.mockRejectedValue(new Error("metrics down"));

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result.success).toBe(true);
        expect(leadRecordCalls()).toHaveLength(1);
        expect(releaseCalls()).toHaveLength(0);
    });

    it("does not throw after a successful send when Unipile's body is JSON null", async () => {
        mockFetch({ ok: true, status: 201, rawText: "null" });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result.success).toBe(true);
        expect(leadRecordCalls()).toHaveLength(1);
        expect(leadRecordCalls()[0][1]).toEqual(["inmail", null, LEAD_ID]);
    });
});

describe("daily cap", () => {
    it("refuses to send at exactly the cap, which the old count > limit check let through", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201 });
        // The conditional UPDATE only matches while the count is below the limit. At the cap it matches nothing.
        mocks.execute.mockImplementation(async (sql: string) => ({
            affectedRows: String(sql).includes("UPDATE linkedin_accounts") && String(sql).includes(") + 1") ? 0 : 1,
        }));

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ skipped: true, skip_reason: "Daily InMail limit reached" });
        expect(fetchMock).not.toHaveBeenCalled();
        // The lead is freed for tomorrow, and no slot was taken so none is refunded.
        expect(releaseCalls()).toHaveLength(1);
        expect(slotRefunds()).toHaveLength(0);
    });
});

describe("claim and slot after a failed attempt", () => {
    it("retry later: a 429 frees the lead and refunds the slot", async () => {
        mockFetch({ ok: false, status: 429, body: { detail: "slow down" } });

        await expect(sendInMail({}, INPUT, makeLog())).rejects.toThrow("LinkedIn asked us to slow down (429). Try again in a few minutes.");

        expect(releaseCalls()).toHaveLength(1);
        expect(slotRefunds()).toHaveLength(1);
        expect(noteCalls()).toHaveLength(0);
    });

    it("retry later: exhausted credits free the lead and refund the slot", async () => {
        mockFetch({ ok: false, status: 422, body: { type: "errors/insufficient_credits", detail: "no credits" } });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ skipped: true, skip_reason: "insufficient_credits" });
        expect(releaseCalls()).toHaveLength(1);
        expect(slotRefunds()).toHaveLength(1);
    });

    it("retry later: a failure before the request frees the lead and refunds the slot", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201 });
        mocks.getUnipileConfig.mockImplementation(() => {
            throw new Error("UNIPILE_API_KEY and UNIPILE_API_URL are required");
        });

        await expect(sendInMail({}, INPUT, makeLog())).rejects.toThrow("UNIPILE_API_KEY");

        expect(fetchMock).not.toHaveBeenCalled();
        expect(releaseCalls()).toHaveLength(1);
        expect(slotRefunds()).toHaveLength(1);
    });

    it("retry later: a connection that never reached Unipile frees the lead and refunds the slot", async () => {
        const refused = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
        mockFetch(refused);

        await expect(sendInMail({}, INPUT, makeLog())).rejects.toThrow("fetch failed");

        expect(releaseCalls()).toHaveLength(1);
        expect(slotRefunds()).toHaveLength(1);
    });

    it("never: a recipient that cannot receive InMail keeps the lead marked, says why, and refunds the slot", async () => {
        mockFetch({ ok: false, status: 422, body: { type: "errors/not_allowed_inmail", detail: "not allowed for inmail" } });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ skipped: true, skip_reason: "inmail_not_allowed" });
        expect(releaseCalls()).toHaveLength(0);
        expect(slotRefunds()).toHaveLength(1);
        expect(noteCalls()).toHaveLength(1);
        expect(String(noteCalls()[0][1][0])).toContain("not allowed for this recipient");
    });

    it("never: a 403 keeps the lead marked so it is not retried on every tick", async () => {
        mockFetch({ ok: false, status: 403, body: { detail: "forbidden" } });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ skipped: true, skip_reason: "forbidden" });
        expect(releaseCalls()).toHaveLength(0);
        expect(slotRefunds()).toHaveLength(1);
    });

    it("unknown: a 5xx keeps the lead marked, keeps the slot, and records that delivery is unconfirmed", async () => {
        mockFetch({ ok: false, status: 502, body: { detail: "bad gateway" } });

        await expect(sendInMail({}, INPUT, makeLog())).rejects.toThrow("LinkedIn is not responding right now (502). Try again in a few minutes.");

        expect(releaseCalls()).toHaveLength(0);
        expect(slotRefunds()).toHaveLength(0);
        expect(noteCalls()).toHaveLength(1);
        expect(String(noteCalls()[0][1][0])).toContain("unconfirmed");
    });

    it("unknown: a timeout after the request was issued keeps the lead and the slot", async () => {
        mockFetch(Object.assign(new Error("This operation was aborted"), { name: "AbortError" }));
        const log = makeLog();

        await expect(sendInMail({}, INPUT, log)).rejects.toThrow("aborted");

        expect(releaseCalls()).toHaveLength(0);
        expect(slotRefunds()).toHaveLength(0);
        expect(noteCalls()).toHaveLength(1);
        expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it("only frees a claim that is still its own", async () => {
        mockFetch({ ok: false, status: 429, body: {} });

        await expect(sendInMail({}, INPUT, makeLog())).rejects.toThrow();

        const [releaseSql, releaseParams] = releaseCalls()[0];
        expect(releaseSql).toContain("AND inmail_sent_date = ?");
        expect(releaseParams[0]).toBe(LEAD_ID);
        // Same Date that the claim wrote, so a newer claim by another worker is left alone.
        expect(releaseParams[1]).toBe(claimCall()![1][0]);
    });
    it("never sends to a lead the user marked ignored, even when a job was queued just before", async () => {
        const fetchMock = mockFetch({ ok: true, status: 201 });
        // the claim refuses an ignored lead (affectedRows 0) and the lookup shows why
        mocks.execute.mockImplementation(async (sql: string) => ({ affectedRows: String(sql).includes("inmail_sent_date IS NULL") ? 0 : 1 }));
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("SELECT id, status FROM leads")) return { id: LEAD_ID, status: "ignored" };
            if (sql.includes("FROM linkedin_accounts")) return { id: ACCOUNT_ID, account_id: "u", linkedin_account_type: "sales_navigator", is_premium: 1 };
            return null;
        });

        const result = await sendInMail({}, INPUT, makeLog());

        expect(result).toMatchObject({ success: false, skipped: true, skip_reason: "lead_ignored" });
        expect(fetchMock).not.toHaveBeenCalled();
        const claim = (mocks.execute.mock.calls as any[]).find(([sql]) => String(sql).includes("inmail_sent_date IS NULL"));
        expect(claim?.[0]).toContain("status <> ?");
        expect(claim?.[1]).toContain("ignored");
    });
});
