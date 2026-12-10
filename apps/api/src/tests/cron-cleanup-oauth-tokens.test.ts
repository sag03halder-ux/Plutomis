import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@plutomis/db", () => ({ execute: mocks.execute }));

import { CRON_CLEANUP_OAUTH_TOKENS_JOB, abandonedClientDays, runCronCleanupOAuthTokensJob } from "../queues/cron-cleanup-oauth-tokens.job.js";
import { CRON_JOB_DEFINITIONS } from "../queues/cron-definitions.js";

const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
beforeEach(() => { mocks.execute.mockReset(); Object.values(log).forEach((f) => f.mockReset()); });

describe("cron:cleanup-oauth-tokens", () => {
    it("is scheduled daily", () => {
        const def = CRON_JOB_DEFINITIONS.find((d) => d.jobName === CRON_CLEANUP_OAUTH_TOKENS_JOB);
        expect(def?.pattern).toBe("25 4 * * *");
    });
    it("deletes rows whose access AND refresh token expired, then rows of users that no longer exist", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 7 }).mockResolvedValueOnce({ affectedRows: 2 }).mockResolvedValueOnce({ affectedRows: 1 }).mockResolvedValueOnce({ affectedRows: 4 });
        const result = await runCronCleanupOAuthTokensJob(log);
        expect(result).toEqual({ success: true, expiredTokens: 7, orphanTokens: 2, orphanConsents: 1, abandonedClients: 4 });
        const [sql, params] = mocks.execute.mock.calls[0];
        expect(sql).toContain("accessTokenExpiresAt < ? AND refreshTokenExpiresAt < ?");
        expect(sql).toContain("LIMIT 1000");
        expect(params).toHaveLength(2);
        expect(mocks.execute.mock.calls[1][0]).toContain("NOT EXISTS (SELECT 1 FROM user");
    });
    it("deletes anonymously registered clients that never got a token or a consent, older than the cutoff", async () => {
        mocks.execute.mockResolvedValue({ affectedRows: 0 });
        const before = Date.now();
        await runCronCleanupOAuthTokensJob(log);
        const call = mocks.execute.mock.calls.find(([sql]) => String(sql).includes("DELETE FROM oauthApplication"));
        expect(call).toBeDefined();
        const [sql, params] = call!;
        expect(sql).toContain("userId IS NULL");
        expect(sql).toContain("FROM oauthAccessToken t WHERE t.clientId = oauthApplication.clientId");
        expect(sql).toContain("FROM oauthConsent c WHERE c.clientId = oauthApplication.clientId");
        expect(sql).toContain("LIMIT 1000");
        const cutoff = (params[0] as Date).getTime();
        expect(before - cutoff).toBeGreaterThanOrEqual(7 * 24 * 3600 * 1000 - 5);
        expect(before - cutoff).toBeLessThan(7 * 24 * 3600 * 1000 + 60_000);
    });
    it("reads the cutoff from MCP_ABANDONED_CLIENT_DAYS, falling back to 7 for anything that is not a positive whole number", () => {
        expect(abandonedClientDays({ MCP_ABANDONED_CLIENT_DAYS: "30" } as any)).toBe(30);
        for (const bad of [undefined, "", "0", "-3", "abc", "1.5"]) expect(abandonedClientDays({ MCP_ABANDONED_CLIENT_DAYS: bad } as any)).toBe(7);
    });
    it("keeps deleting while a batch is full", async () => {
        mocks.execute.mockResolvedValueOnce({ affectedRows: 1000 }).mockResolvedValueOnce({ affectedRows: 5 }).mockResolvedValue({ affectedRows: 0 });
        const result = await runCronCleanupOAuthTokensJob(log);
        expect(result.expiredTokens).toBe(1005);
    });
    it("does nothing, without failing, when the OAuth tables do not exist yet", async () => {
        mocks.execute.mockRejectedValue(Object.assign(new Error("no table"), { errno: 1146, code: "ER_NO_SUCH_TABLE" }));
        const result = await runCronCleanupOAuthTokensJob(log);
        expect(result).toMatchObject({ success: true, skipped: true });
    });
    it("reports a real failure as unsuccessful instead of throwing", async () => {
        mocks.execute.mockRejectedValue(new Error("deadlock"));
        expect(await runCronCleanupOAuthTokensJob(log)).toMatchObject({ success: false });
        expect(log.error).toHaveBeenCalled();
    });
});
