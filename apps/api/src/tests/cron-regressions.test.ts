/**
 * Regression tests for the cron failures found in production on 2026-10-06:
 *
 *   1. cron:send-connections / view-profiles / handle-accepted threw
 *      `writeLog is not a function` because they passed a pino logger object
 *      to applyCronDelay, which calls its argument as a function.
 *   2. action:withdraw-connection threw `Unknown column 'linkedin_account_id'`
 *      because leads stores the owning account in `assigned_account_id`.
 *   3. cron:initialize-leads skipped every campaign because
 *      campaigns.linkedin_account_ids arrives as a JSON string, not an array.
 *   4. action:refresh-account (nightly cron:refresh-accounts) failed with
 *      `Unknown column 'name' in 'SET'`; the column is account_name.
 *
 * No live DB, Redis or Unipile: same vi.hoisted + vi.mock pattern as
 * connection-message-flow.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    queryOne: vi.fn(),
    query: vi.fn(),
    execute: vi.fn(),
    checkConnection: vi.fn(),
    incrementCampaignMetric: vi.fn(),
    unipileFetch: vi.fn(),
}));

vi.mock("@plutomis/db", () => ({
    queryOne: mocks.queryOne,
    query: mocks.query,
    execute: mocks.execute,
    getPool: vi.fn(() => ({})),
}));

vi.mock("../services/check-connection.service.js", () => ({
    checkConnection: mocks.checkConnection,
}));

vi.mock("../services/increment-campaign-metric.service.js", () => ({
    incrementCampaignMetric: mocks.incrementCampaignMetric,
}));

// personalize-message.ts imports the Groq service for {{AI:…}} tags; the
// templates here have none, so it must never be called.
vi.mock("../services/generate-groq-response.service.js", () => ({
    generateGroqResponse: vi.fn(() => {
        throw new Error("generateGroqResponse should not be called — no AI tags in these templates");
    }),
}));

vi.mock("../lib/unipile.js", () => ({
    getUnipileConfig: () => ({ apiKey: "test-key", apiUrl: "https://unipile.test" }),
    unipileFetch: mocks.unipileFetch,
}));

import { applyCronDelay, applyRandomDelay, toWriteLog } from "../lib/cron-delay.js";
import { runCronSendConnectionsJob } from "../queues/cron-send-connections.job.js";
import { runCronInitializeLeadsJob } from "../queues/cron-initialize-leads.job.js";
import { withdrawConnectionRequest } from "../services/withdraw-connection.service.js";
import { runRefreshAccountAction } from "../services/refresh-account.service.js";
import { endorseSkill } from "../services/endorse-skill.service.js";

/** Shaped like the Fastify/pino logger the cron worker passes in: an object, not a function. */
function makeLogger() {
    return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const ACCOUNT_ID = "6fbf2d19-0000-4000-8000-000000000001";
const CAMPAIGN_ID = "3bf48b00-0000-4000-8000-000000000002";
const LEAD_SHEET_ID = "11fb94d3-0000-4000-8000-000000000003";
const LEAD_ID = "66d3e71f-0000-4000-8000-000000000004";

beforeEach(() => {
    vi.clearAllMocks();
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("cron-delay log target", () => {
    it("accepts a logger object and writes through .info", async () => {
        const log = makeLogger();
        await applyRandomDelay(0, 0, log);
        expect(log.info).toHaveBeenCalledTimes(2);
        expect(log.info.mock.calls[0][0]).toContain("[DELAY]");
    });

    it("accepts a plain function", async () => {
        const write = vi.fn();
        await applyRandomDelay(0, 0, write);
        expect(write).toHaveBeenCalledTimes(2);
    });

    it("falls back to console.log when given nothing usable", () => {
        expect(toWriteLog(undefined)).toBe(console.log);
        expect(toWriteLog(null)).toBe(console.log);
    });

    it("applyCronDelay does not throw when handed a logger object", async () => {
        vi.useFakeTimers();
        const log = makeLogger();
        const pending = applyCronDelay(log);
        await vi.advanceTimersByTimeAsync(41_000);
        await expect(pending).resolves.toBeUndefined();
    });
});

describe("cron:send-connections", () => {
    it("runs past the startup delay with a logger object and enqueues the ready lead", async () => {
        vi.useFakeTimers();
        const log = makeLogger();
        const actionQueue = {
            name: "action-send-connection",
            getJobCounts: vi.fn().mockResolvedValue({ waiting: 0 }),
            add: vi.fn().mockResolvedValue({ id: "job-1" }),
        };
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM linkedin_accounts")) {
                return [{
                    id: ACCOUNT_ID,
                    account_id: "unipile-acc-1",
                    account_name: "Test Account",
                    status: "active",
                    weekly_connection_limit: 100,
                    daily_metrics: null,
                }];
            }
            if (sql.includes("FROM campaigns")) {
                return [{
                    id: CAMPAIGN_ID,
                    name: "Send Connection",
                    status: "active",
                    lead_sheet_id: LEAD_SHEET_ID,
                    linkedin_account_ids: JSON.stringify([ACCOUNT_ID]),
                    working_hours: null,
                    message_template: "Hi {{first_name}}",
                }];
            }
            if (sql.includes("FROM leads")) {
                return [{
                    id: LEAD_ID,
                    assigned_account_id: ACCOUNT_ID,
                    status: "profile_viewed",
                    process_step: "connection_request",
                    lead_sheet_id: LEAD_SHEET_ID,
                    profile_id: "ACoAATestProfile",
                    first_name: "Rong",
                    name: "Rong Chen",
                    current_company: "Acme",
                }];
            }
            if (sql.includes("FROM lead_sheets")) {
                return [{ type: "linkedin_search", source_type: "linkedin_search" }];
            }
            return [];
        });
        mocks.checkConnection.mockResolvedValue({ is_connected: false });

        const pending = runCronSendConnectionsJob({}, actionQueue, log);
        await vi.advanceTimersByTimeAsync(41_000);
        const result = await pending;

        expect(result.success).toBe(true);
        expect(result.total_sent).toBe(1);
        expect(actionQueue.add).toHaveBeenCalledTimes(1);
        const [, payload] = actionQueue.add.mock.calls[0];
        expect(payload).toMatchObject({
            lead_id: LEAD_ID,
            profile_id: "ACoAATestProfile",
            account_id: "unipile-acc-1",
            message: "Hi Rong",
        });
    });
});

describe("cron:send-connections with two campaigns on one account", () => {
    it("sends a lead with ITS OWN campaign's message, not the first campaign's", async () => {
        vi.useFakeTimers();
        const log = makeLogger();
        const actionQueue = {
            name: "action-send-connection",
            getJobCounts: vi.fn().mockResolvedValue({ waiting: 0 }),
            add: vi.fn().mockResolvedValue({ id: "job-1" }),
        };
        const SHEET_A = "aaaaaaaa-0000-4000-8000-00000000000a";
        const SHEET_B = "bbbbbbbb-0000-4000-8000-00000000000b";
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM linkedin_accounts")) {
                return [{ id: ACCOUNT_ID, account_id: "unipile-acc-1", account_name: "Test", status: "active", weekly_connection_limit: 100, daily_metrics: null }];
            }
            if (sql.includes("FROM campaigns")) {
                return [
                    { id: "camp-A", name: "A", status: "active", lead_sheet_id: SHEET_A, linkedin_account_ids: JSON.stringify([ACCOUNT_ID]), working_hours: null, message_template: "Hello from campaign A" },
                    { id: "camp-B", name: "B", status: "active", lead_sheet_id: SHEET_B, linkedin_account_ids: JSON.stringify([ACCOUNT_ID]), working_hours: null, message_template: "Hello from campaign B" },
                ];
            }
            if (sql.includes("FROM leads")) {
                // the only ready lead belongs to campaign B's sheet
                return [{ id: LEAD_ID, assigned_account_id: ACCOUNT_ID, status: "profile_viewed", process_step: "connection_request", lead_sheet_id: SHEET_B, campaign_id: null, profile_id: "ACoAATestProfile", first_name: "Rong", name: "Rong Chen", current_company: "Acme" }];
            }
            if (sql.includes("FROM lead_sheets")) return [{ type: "linkedin_search", source_type: "linkedin_search" }];
            return [];
        });
        mocks.checkConnection.mockResolvedValue({ is_connected: false });

        const pending = runCronSendConnectionsJob({}, actionQueue, log);
        await vi.advanceTimersByTimeAsync(41_000);
        const result = await pending;

        expect(result.total_sent).toBe(1);
        expect(actionQueue.add.mock.calls[0][1].message).toBe("Hello from campaign B");
    });
});

describe("action:withdraw-connection", () => {
    it("reads the owning account from leads.assigned_account_id and ticks the campaign metric", async () => {
        const log = makeLogger();
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM leads")) {
                return { id: LEAD_ID, assigned_account_id: ACCOUNT_ID, campaign_id: CAMPAIGN_ID };
            }
            if (sql.includes("FROM linkedin_accounts WHERE id = ? LIMIT 1")) {
                return { id: ACCOUNT_ID, account_id: "unipile-acc-1", status: "active" };
            }
            if (sql.includes("FROM linkedin_accounts")) {
                return { id: ACCOUNT_ID, account_id: "unipile-acc-1", daily_metrics: null };
            }
            return null;
        });
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ object: "InvitationCancelled" }) });
        vi.stubGlobal("fetch", fetchMock);

        const result = await withdrawConnectionRequest({}, {
            lead_id: LEAD_ID,
            invitation_id: "7466291351014236161",
            account_id: ACCOUNT_ID,
        }, log);

        expect(result.success).toBe(true);
        const leadSql = mocks.queryOne.mock.calls.map(([sql]) => sql).find((sql) => sql.includes("FROM leads"));
        expect(leadSql).toContain("assigned_account_id");
        expect(leadSql).not.toContain("linkedin_account_id");
        expect(fetchMock.mock.calls[0][0]).toContain("/api/v1/users/invite/sent/7466291351014236161?account_id=unipile-acc-1");
        expect(mocks.execute).toHaveBeenCalledWith("UPDATE leads SET status = ? WHERE id = ?", ["withdrawn", LEAD_ID]);
        expect(mocks.incrementCampaignMetric).toHaveBeenCalledWith(
            {},
            { campaign_id: CAMPAIGN_ID, metric_name: "connections_withdrawn", account_id: ACCOUNT_ID },
            log,
        );
        expect(log.warn).not.toHaveBeenCalled();
    });
});

describe("action:withdraw-connection campaign attribution", () => {
    it("ticks the lead's own campaign when the enqueued campaign_id belongs to another campaign", async () => {
        const log = makeLogger();
        const otherCampaignId = "3bf48b00-0000-4000-8000-0000000000ff";
        mocks.queryOne.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM leads")) {
                return { id: LEAD_ID, assigned_account_id: ACCOUNT_ID, campaign_id: CAMPAIGN_ID };
            }
            if (sql.includes("FROM linkedin_accounts")) {
                return { id: ACCOUNT_ID, account_id: "unipile-acc-1", daily_metrics: null };
            }
            return null;
        });
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));

        await withdrawConnectionRequest({}, {
            lead_id: LEAD_ID,
            invitation_id: "7466291351014236161",
            account_id: ACCOUNT_ID,
            campaign_id: otherCampaignId,
        }, log);

        expect(mocks.incrementCampaignMetric).toHaveBeenCalledWith(
            {},
            { campaign_id: CAMPAIGN_ID, metric_name: "connections_withdrawn", account_id: ACCOUNT_ID },
            log,
        );
    });
});

describe("action:endorse-skill account resolution", () => {
    it("uses the lead's assigned account, not the first account on the campaign, when the sheet has none", async () => {
        const assignedId = ACCOUNT_ID;
        const firstOnCampaignId = "bbbbbbbb-0000-4000-8000-0000000000aa";
        mocks.queryOne.mockImplementation(async (sql: string, params: unknown[]) => {
            if (sql.includes("FROM leads")) {
                return {
                    id: LEAD_ID,
                    profile_id: "ACoAATestProfile",
                    lead_sheet_id: LEAD_SHEET_ID,
                    campaign_id: CAMPAIGN_ID,
                    assigned_account_id: assignedId,
                    skills: JSON.stringify([{ name: "Sales", endorsement_id: "123" }]),
                };
            }
            if (sql.includes("FROM lead_sheets")) {
                return { id: LEAD_SHEET_ID, linkedin_account_id: null };
            }
            if (sql.includes("FROM campaigns")) {
                // linkedin_account_ids arrives as a JSON string; the first entry is a different account.
                return { id: CAMPAIGN_ID, linkedin_account_id: null, linkedin_account_ids: JSON.stringify([firstOnCampaignId, assignedId]) };
            }
            if (sql.includes("FROM linkedin_accounts")) {
                return { id: params[0], account_id: params[0] === assignedId ? "unipile-assigned" : "unipile-first" };
            }
            return null;
        });
        const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
        vi.stubGlobal("fetch", fetchMock);

        const result = await endorseSkill({}, { lead_id: LEAD_ID }, makeLogger());

        expect(result.success).toBe(true);
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).account_id).toBe("unipile-assigned");
    });

    it("falls back to the first campaign account, and does not throw on a malformed column", async () => {
        mocks.queryOne.mockImplementation(async (sql: string, params: unknown[]) => {
            if (sql.includes("FROM leads")) {
                return { id: LEAD_ID, profile_id: "ACoAATestProfile", lead_sheet_id: LEAD_SHEET_ID, campaign_id: CAMPAIGN_ID, assigned_account_id: null, skills: "[]" };
            }
            if (sql.includes("FROM lead_sheets")) return { id: LEAD_SHEET_ID, linkedin_account_id: null };
            if (sql.includes("FROM campaigns")) return { id: CAMPAIGN_ID, linkedin_account_id: null, linkedin_account_ids: "not json" };
            return null;
        });

        const result = await endorseSkill({}, { lead_id: LEAD_ID }, makeLogger());

        expect(result).toEqual({ success: false, error: "No account assigned" });
    });
});

describe("action:refresh-account (cron:refresh-accounts)", () => {
    const job = { account_id: ACCOUNT_ID, unipile_account_id: "unipile-acc-1" };

    function mockUnipile(accountDetails: unknown) {
        mocks.unipileFetch.mockImplementation(async (path: string) => {
            if (path.startsWith("/api/v1/users/me")) {
                return { name: "Test Account", first_name: "Test", last_name: "Account", connections_count: 500 };
            }
            if (accountDetails instanceof Error) throw accountDetails;
            return accountDetails;
        });
    }

    it("writes account_name (not the non-existent name column) and upgrades a Sales Navigator seat", async () => {
        const log = makeLogger();
        mockUnipile({ connection_params: { im: { premiumId: "ACwAATestPremium", premiumFeatures: ["sales_navigator"] } } });

        const result = await runRefreshAccountAction({}, job, log);

        expect(result).toEqual({ success: true, account_id: ACCOUNT_ID });
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("account_name = COALESCE(?, account_name)");
        expect(sql).not.toMatch(/\bname = COALESCE\(\?, name\)/);
        expect(sql).toContain("linkedin_account_type = COALESCE(?, linkedin_account_type)");
        expect(params[0]).toBe("Test Account");
        expect(params.slice(7, 9)).toEqual(["sales_navigator", 1]);
        expect(params[params.length - 1]).toBe(ACCOUNT_ID);
    });

    it("downgrades a lapsed seat: a successful lookup with no seat is authoritative", async () => {
        const log = makeLogger();
        mockUnipile({ connection_params: { im: { premiumId: null, premiumFeatures: [] } } });

        await runRefreshAccountAction({}, job, log);

        expect(mocks.execute.mock.calls[0][1].slice(7, 9)).toEqual(["classic", 0]);
    });

    it("leaves the stored type alone when the account lookup fails", async () => {
        const log = makeLogger();
        mockUnipile(new Error("Unipile 503"));

        const result = await runRefreshAccountAction({}, job, log);

        expect(result.success).toBe(true);
        expect(mocks.execute.mock.calls[0][1].slice(7, 9)).toEqual([null, null]);
        expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it("url-encodes the Unipile account id on both calls", async () => {
        mockUnipile({ connection_params: { im: {} } });

        await runRefreshAccountAction({}, { account_id: ACCOUNT_ID, unipile_account_id: "id/with space" }, makeLogger());

        const paths = mocks.unipileFetch.mock.calls.map(([path]) => path);
        expect(paths).toContain("/api/v1/users/me?account_id=id%2Fwith%20space");
        expect(paths).toContain("/api/v1/accounts/id%2Fwith%20space");
    });
});

describe("cron:initialize-leads", () => {
    it("parses linkedin_account_ids stored as a JSON string instead of skipping the campaign", async () => {
        const log = makeLogger();
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM campaigns")) {
                return [{
                    id: CAMPAIGN_ID,
                    status: "active",
                    lead_sheet_id: LEAD_SHEET_ID,
                    linkedin_account_ids: JSON.stringify([ACCOUNT_ID]),
                    linkedin_account_id: null,
                    working_hours: null,
                }];
            }
            // No lead sheet row: the job stops here, after the account-id check under test.
            return [];
        });

        const result = await runCronInitializeLeadsJob({}, null, log);

        expect(result.success).toBe(true);
        const infoMessages = log.info.mock.calls.map((call) => call[call.length - 1]);
        expect(infoMessages).not.toContain("[CRON_INIT] Campaign has no linkedin_account_ids, skipping");
        expect(log.warn).toHaveBeenCalledWith({ lead_sheet_id: LEAD_SHEET_ID }, "[CRON_INIT] Lead sheet not found");
    });

    it("only starts a lead that is still pending when it is written, and does not count one that was ignored meanwhile", async () => {
        const log = makeLogger();
        mocks.query.mockImplementation(async (sql: string) => {
            if (sql.includes("FROM campaigns")) return [{ id: CAMPAIGN_ID, status: "active", lead_sheet_id: LEAD_SHEET_ID, linkedin_account_ids: JSON.stringify([ACCOUNT_ID]), linkedin_account_id: null, working_hours: null }];
            if (sql.includes("FROM lead_sheets")) return [{ type: "linkedin_search", source_type: "linkedin_search" }];
            if (sql.includes("FROM linkedin_accounts")) return [{ id: ACCOUNT_ID, account_name: "Test", status: "active", weekly_connection_limit: 100, daily_metrics: null }];
            if (sql.includes("FROM leads")) return [{ id: "lead-ignored-meanwhile", status: "pending" }, { id: "lead-still-pending", status: "pending" }];
            return [];
        });
        // the first lead was ignored between the SELECT and the UPDATE: the guarded UPDATE changes no row
        mocks.execute.mockImplementation(async (sql: string, params: any[]) =>
            /^UPDATE leads SET assigned_account_id/.test(sql) && params.includes("lead-ignored-meanwhile") ? { affectedRows: 0 } : { affectedRows: 1 });

        const result: any = await runCronInitializeLeadsJob({}, null, log);

        const updates = mocks.execute.mock.calls.filter((c: any[]) => /^UPDATE leads SET assigned_account_id/.test(c[0]));
        expect(updates).toHaveLength(2);
        for (const [sql, params] of updates) {
            expect(sql).toMatch(/WHERE id = \? AND status = \?$/);
            expect(params[params.length - 1]).toBe("pending");
        }
        expect(result.total_initialized).toBe(1);
        mocks.execute.mockReset();
    });
});
