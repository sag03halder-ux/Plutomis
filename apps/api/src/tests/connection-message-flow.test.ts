/**
 * Integration test: AI message variables + send connection request.
 *
 * Covers the half of the cron-send-connections pipeline that matters most:
 *   1. personalizeMessage substitutes {{first_name}}, {{Lead Company Name}}, etc.
 *   2. personalizeMessage resolves {{AI:label:prompt}} via Groq (mocked).
 *   3. sendConnectionRequest passes the rendered message to Unipile and
 *      updates the lead + campaign metrics.
 *   4. sendConnectionRequest handles Unipile 422 already_connected correctly.
 *
 * Pure unit/integration: no live DB, no real Unipile, no real Groq.
 * Uses vi.hoisted + vi.mock — same pattern as billing-eligibility.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    // unipile.sendLinkedInInvite → { ok: true, data: { invitation_id } } or { ok: false, status, body }
    sendLinkedInInvite: vi.fn(),
    // groq response shape: { generatedText: string, warning?: string }
    generateGroqResponse: vi.fn(),
    incrementCampaignMetric: vi.fn(),
}));

// --- Mocks ---------------------------------------------------------------
vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

// lib/unipile.js — only sendLinkedInInvite is exercised here.
// We intentionally leave getUnipileConfig as a real export that throws
// (the test never calls it directly because sendLinkedInInvite is mocked).
vi.mock("../lib/unipile.js", () => ({
    sendLinkedInInvite: mocks.sendLinkedInInvite,
    getUnipileConfig: () => {
        throw new Error("getUnipileConfig should not be called — sendLinkedInInvite is mocked");
    },
}));

// generate-groq-response.service.js delegates to groq.ts. Mock at the service
// boundary — that's what personalize-message.ts actually imports.
vi.mock("../services/generate-groq-response.service.js", () => ({
    generateGroqResponse: mocks.generateGroqResponse,
}));

vi.mock("../services/increment-campaign-metric.service.js", () => ({
    incrementCampaignMetric: mocks.incrementCampaignMetric,
}));

// shared-constants resolves at runtime — let the real module load.
// (LEAD_STATUS.CONNECTION_SENT === "connection_sent", WAIT_ACCEPTANCE === "wait_acceptance", etc.)

// --- Imports under test --------------------------------------------------
import { personalizeMessage } from "../lib/personalize-message.js";
import { sendConnectionRequest } from "../services/send-connection-request.service.js";

// --- Fixtures ------------------------------------------------------------
const LEAD_ID = "11111111-1111-1111-1111-111111111111";
const CAMPAIGN_ID = "22222222-2222-2222-2222-222222222222";
const ACCOUNT_DB_ID = "33333333-3333-3333-3333-333333333333";
const UNIPILE_ACCOUNT_ID = "ACCT-on-LinkedIn-123";
const PROFILE_ID = "ACwAAAK12345";

const baseLeadRow = {
    id: LEAD_ID,
    campaign_id: CAMPAIGN_ID,
    profile_id: PROFILE_ID,
    first_name: "Sarah",
    last_name: "Connor",
    name: "Sarah Connor",
    current_company: "Acme Corp",
    headline: "VP of Growth",
    assigned_account_id: ACCOUNT_DB_ID,
    status: "profile_viewed",
    process_step: "connection_request",
};

const baseCampaignRow = {
    id: CAMPAIGN_ID,
    name: "Q4 SaaS Outreach",
    workspace_id: "workspace-1",
};

const baseAccountRow = {
    id: ACCOUNT_DB_ID,
    account_id: UNIPILE_ACCOUNT_ID,
    status: "active",
    daily_metrics: JSON.stringify({ [new Date().toISOString().split("T")[0]]: { connections_sent: 0 } }),
    daily_limit: 50,
};

const silentLog = { info() {}, warn() {}, error() {}, debug() {} };

beforeEach(() => {
    mocks.queryOne.mockReset();
    mocks.query.mockReset();
    mocks.execute.mockReset();
    mocks.sendLinkedInInvite.mockReset();
    mocks.generateGroqResponse.mockReset();
    mocks.incrementCampaignMetric.mockReset();

    // Default: sendConnectionRequest's first queryOne → lead row
    mocks.queryOne
        .mockResolvedValueOnce(baseLeadRow) // SELECT lead
        .mockResolvedValueOnce(baseCampaignRow) // SELECT campaign
        .mockResolvedValueOnce(baseAccountRow); // resolveUnipileAccountId → by DB id

    // Default: incrementCampaignMetric just succeeds
    mocks.incrementCampaignMetric.mockResolvedValue({ success: true });
});

// --- Test 1 --------------------------------------------------------------
describe("personalizeMessage — static variable substitution", () => {
    it("substitutes double-brace {{var}} and {{Lead X}} patterns", async () => {
        const template = "Hi {{first_name}}, saw {{Lead Company Name}} is hiring — {{first_name}}";
        const lead = {
            firstName: "Sarah",
            lastName: "Connor",
            fullName: "Sarah Connor",
            currentCompany: "Acme",
            occupation: "VP Growth",
            location: "NYC",
            headline: "VP of Growth",
        };
        const result = await personalizeMessage({ template, lead, log: silentLog, skipAi: true });
        expect(result).toBe("Hi Sarah, saw Acme is hiring — Sarah");
        expect(result).not.toMatch(/\{\{/);
        expect(result).not.toMatch(/\{\w+\}/);
    });

    it("falls back to name.firstName when firstName is missing", async () => {
        const template = "Hey {{first_name}}";
        const lead = { name: "Jane Doe" };
        const result = await personalizeMessage({ template, lead, log: silentLog, skipAi: true });
        expect(result).toBe("Hey Jane");
    });

    it("returns empty string for empty template", async () => {
        expect(await personalizeMessage({ template: "", lead: {}, log: silentLog, skipAi: true })).toBe("");
    });
});

// --- Test 2 --------------------------------------------------------------
describe("personalizeMessage — AI tag resolution", () => {
    it("resolves {{AI:label:prompt}} via generateGroqResponse", async () => {
        mocks.generateGroqResponse.mockResolvedValueOnce({ generatedText: "great to connect" });
        const template = "Hi {{first_name}}, {{AI:greeting:say hello warmly}}";
        const lead = { firstName: "Sarah" };
        const result = await personalizeMessage({ template, lead, log: silentLog });
        expect(result).toBe("Hi Sarah, great to connect");
        expect(mocks.generateGroqResponse).toHaveBeenCalledTimes(1);
        expect(mocks.generateGroqResponse).toHaveBeenCalledWith(
            expect.objectContaining({ prompt: "say hello warmly" }),
            expect.anything(),
        );
    });

    it("resolves {{AI:prompt}} (no label) when generateGroqResponse returns text", async () => {
        mocks.generateGroqResponse.mockResolvedValueOnce({ generatedText: "let's chat" });
        const template = "{{AI:open with a friendly greeting}}";
        const result = await personalizeMessage({ template, lead: {}, log: silentLog });
        expect(result).toBe("let's chat");
    });

    // These two used to expect the AI *prompt* to be pasted into the message ("Hi warm opener"): the prospect
    // received the author's instruction. A failed AI tag is dropped instead.
    it("drops the tag (not the prompt) when Groq returns empty generatedText", async () => {
        mocks.generateGroqResponse.mockResolvedValueOnce({ generatedText: "" });
        const template = "Hi {{AI:warm opener}}";
        const result = await personalizeMessage({ template, lead: {}, log: silentLog });
        expect(result.trim()).toBe("Hi");
        expect(result).not.toContain("warm opener");
    });

    it("drops the tag (not the prompt) when Groq throws", async () => {
        mocks.generateGroqResponse.mockRejectedValueOnce(new Error("rate limited"));
        const template = "Hi {{AI:warm opener}}";
        const result = await personalizeMessage({ template, lead: {}, log: silentLog });
        expect(result.trim()).toBe("Hi");
        expect(result).not.toContain("warm opener");
    });
});

// --- Test 3 --------------------------------------------------------------
describe("sendConnectionRequest — happy path", () => {
    it("passes rendered message to Unipile, updates lead, increments campaign metric", async () => {
        // Step A: render the template
        const template = "Hi {{first_name}}, saw {{Lead Company Name}} is hiring";
        const rendered = await personalizeMessage({
            template,
            lead: { firstName: "Sarah", currentCompany: "Acme" },
            log: silentLog,
            skipAi: true,
        });
        expect(rendered).toBe("Hi Sarah, saw Acme is hiring");

        // Step B: Unipile returns a happy 2xx with invitation_id
        mocks.sendLinkedInInvite.mockResolvedValueOnce({
            ok: true,
            data: { invitation_id: "inv-abc-123" },
        });

        // Step C: call the service with the rendered message
        const result = await sendConnectionRequest(
            null,
            {
                lead_id: LEAD_ID,
                profile_id: PROFILE_ID,
                account_id: UNIPILE_ACCOUNT_ID,
                message: rendered,
            },
            silentLog,
        );

        // Result shape
        expect(result.success).toBe(true);
        expect(result.lead_id).toBe(LEAD_ID);

        // Unipile was called with the rendered message (not the raw template)
        expect(mocks.sendLinkedInInvite).toHaveBeenCalledTimes(1);
        const unipileArgs = mocks.sendLinkedInInvite.mock.calls[0][0];
        expect(unipileArgs.message).toBe("Hi Sarah, saw Acme is hiring");
        expect(unipileArgs.profile_id).toBe(PROFILE_ID);
        expect(unipileArgs.account_id).toBe(UNIPILE_ACCOUNT_ID);
        expect(unipileArgs.message).not.toMatch(/\{\{/);

        // Lead row was updated to connection_sent + invitation_id stored
        const updateCalls = mocks.execute.mock.calls.map((c) => c[0]);
        const leadUpdate = updateCalls.find(
            (sql) => typeof sql === "string" && sql.includes("UPDATE leads"),
        );
        expect(leadUpdate).toBeTruthy();
        expect(leadUpdate).toMatch(/status\s*=\s*\?/);
        expect(leadUpdate).toMatch(/process_step\s*=\s*\?/);
        expect(leadUpdate).toMatch(/invitation_id\s*=\s*\?/);

        // Verify the values passed for status, process_step, invitation_id
        const leadUpdateArgs = mocks.execute.mock.calls.find(
            (c) => typeof c[0] === "string" && c[0].includes("UPDATE leads"),
        )[1];
        expect(leadUpdateArgs).toContain("connection_sent");
        expect(leadUpdateArgs).toContain("wait_acceptance");
        expect(leadUpdateArgs).toContain("inv-abc-123");

        // Campaign metric incremented
        expect(mocks.incrementCampaignMetric).toHaveBeenCalledTimes(1);
        expect(mocks.incrementCampaignMetric).toHaveBeenCalledWith(
            null,
            expect.objectContaining({ campaign_id: CAMPAIGN_ID, metric_name: "invites_sent" }),
            expect.anything(),
        );
    });

    it("records WHEN the request was sent (sent_date was never written, so no analytics fallback could see sends)", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({ ok: true, data: { invitation_id: "inv-xyz" } });
        const before = Date.now();
        await sendConnectionRequest(null, { lead_id: LEAD_ID, profile_id: PROFILE_ID, account_id: UNIPILE_ACCOUNT_ID, message: "hi" }, silentLog);
        const [sql, args] = mocks.execute.mock.calls.find((c) => typeof c[0] === "string" && c[0].includes("UPDATE leads"));
        expect(sql).toMatch(/sent_date\s*=\s*\?/);
        const sentDate = args.filter((a) => a instanceof Date).map((d) => d.getTime());
        expect(sentDate.length).toBeGreaterThanOrEqual(2); // updated_at and sent_date
        expect(sentDate.every((t) => t >= before - 1000)).toBe(true);
        // the placeholder count still matches the values (a mismatch would make MySQL reject the update)
        expect((sql.match(/\?/g) ?? []).length).toBe(args.length);
    });
});

// --- Test 4 --------------------------------------------------------------
describe("sendConnectionRequest — Unipile error paths", () => {
    it("marks lead accepted when Unipile returns 422 already_connected", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({
            ok: false,
            status: 422,
            body: { type: "errors/already_connected" },
        });

        const result = await sendConnectionRequest(
            null,
            {
                lead_id: LEAD_ID,
                profile_id: PROFILE_ID,
                account_id: UNIPILE_ACCOUNT_ID,
                message: "Hi",
            },
            silentLog,
        );

        expect(result.success).toBe(false);
        expect(result.skipped).toBe(true);
        expect(result.skip_reason).toBe("already_connected");

        const leadUpdateArgs = mocks.execute.mock.calls.find(
            (c) => typeof c[0] === "string" && c[0].includes("UPDATE leads"),
        )?.[1];
        expect(leadUpdateArgs).toContain("accepted");
    });

    it("marks lead bounced when Unipile returns 400 missing_parameters (email required)", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({
            ok: false,
            status: 400,
            body: { type: "errors/missing_parameters" },
        });

        const result = await sendConnectionRequest(
            null,
            {
                lead_id: LEAD_ID,
                profile_id: PROFILE_ID,
                account_id: UNIPILE_ACCOUNT_ID,
                message: "Hi",
            },
            silentLog,
        );

        expect(result.success).toBe(false);
        expect(result.skipped).toBe(true);
        expect(result.skip_reason).toBe("email_required");

        const leadUpdateArgs = mocks.execute.mock.calls.find(
            (c) => typeof c[0] === "string" && c[0].includes("UPDATE leads"),
        )?.[1];
        expect(leadUpdateArgs).toContain("bounced");
    });

    it("throws a plain error on a generic provider error (no special-case mapping), with the detail kept off the message", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({
            ok: false,
            status: 500,
            body: { type: "errors/internal" },
        });

        await expect(
            sendConnectionRequest(
                null,
                {
                    lead_id: LEAD_ID,
                    profile_id: PROFILE_ID,
                    account_id: UNIPILE_ACCOUNT_ID,
                    message: "Hi",
                },
                silentLog,
            ),
        ).rejects.toMatchObject({ status: 500, message: expect.stringMatching(/^LinkedIn is not responding right now \(500\)\./) });
    });
});

describe("sendConnectionRequest — permanent vs temporary failures", () => {
    const input = { lead_id: LEAD_ID, profile_id: PROFILE_ID, account_id: UNIPILE_ACCOUNT_ID, message: "Hi" };

    it("marks the lead failed (with the reason) when the invite can never succeed, instead of retrying it forever", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({ ok: false, status: 422, body: { type: "errors/cannot_resend_yet", detail: "Recently withdrawn" } });
        const result: any = await sendConnectionRequest(null, input, silentLog);
        expect(result).toMatchObject({ success: false, skipped: true, skip_reason: "invite_not_possible" });
        const update = mocks.execute.mock.calls.find((c) => typeof c[0] === "string" && c[0].includes("error_message"));
        expect(update?.[1]).toContain("failed");
        expect(update?.[1]).toContain("Recently withdrawn");
    });

    it("treats a 404 (person not found) as permanent too", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({ ok: false, status: 404, body: { title: "Not found" } });
        const result: any = await sendConnectionRequest(null, input, silentLog);
        expect(result.skip_reason).toBe("invite_not_possible");
    });

    it("moves a lead with a temporary error to the back of the queue before the job retries", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({ ok: false, status: 429, body: { type: "errors/too_many_requests" } });
        await expect(sendConnectionRequest(null, input, silentLog)).rejects.toMatchObject({ status: 429, message: "LinkedIn asked us to slow down (429). Try again in a few minutes." });
        const touch = mocks.execute.mock.calls.find((c) => typeof c[0] === "string" && c[0] === "UPDATE leads SET updated_at = ? WHERE id = ?");
        expect(touch).toBeTruthy();
    });

    it("stamps accepted_date when the person turns out to be connected already", async () => {
        mocks.sendLinkedInInvite.mockResolvedValueOnce({ ok: false, status: 422, body: { type: "errors/already_connected" } });
        await sendConnectionRequest(null, input, silentLog);
        const update = mocks.execute.mock.calls.find((c) => typeof c[0] === "string" && c[0].includes("accepted_date"));
        expect(update).toBeTruthy();
        expect(update?.[1]).toContain("connected");
    });
});
