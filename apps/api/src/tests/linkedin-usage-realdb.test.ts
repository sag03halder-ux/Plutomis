/**
 * Removing and re-adding a LinkedIn account cannot reset any limit, against a REAL MariaDB.
 *
 * Skipped unless USAGE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and all migrations applied (CLAUDE.md
 * "Dev stack and testing"). Never a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ unipileFetch: vi.fn() }));
vi.mock("../lib/unipile.js", async (orig) => ({ ...(await orig<any>()), unipileFetch: mocks.unipileFetch }));

const URL_ = process.env.USAGE_TEST_DATABASE_URL;
const WS1 = "ws-usage-1", WS2 = "ws-usage-2";

describe.skipIf(!URL_)("LinkedIn usage keyed by the internal id, on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let usage: typeof import("../lib/linkedin-usage.js");
    let life: typeof import("../lib/linkedin-account-lifecycle.js");
    const day = () => new Date().toISOString().slice(0, 10);
    const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

    async function account(ws: string, provider: string, unipile: string, id = randomUUID()) {
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'u-usage', 'Acct', 'active', NOW(3), NOW(3))`,
            [id, ws, unipile, provider],
        );
        return id;
    }
    async function clean() {
        await execute(`DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-us-%' OR account_id LIKE 'rc:uni-us-%' OR account_id IN (SELECT id FROM linkedin_accounts WHERE workspace_id IN (?, ?))`, [WS1, WS2]).catch(() => undefined);
        const ids: any[] = await query(`SELECT id FROM linkedin_accounts WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
        for (const r of ids) await execute(`DELETE FROM linkedin_api_usage WHERE account_id IN (?, ?, ?)`, [r.id, `rc:${r.id}`, `fx:${r.id}`]);
        await execute(`DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-us-%' OR account_id LIKE 'rc:uni-us-%'`);
        for (const t of ["pending_ai_replies", "linkedin_account_aliases", "linkedin_accounts"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        usage = await import("../lib/linkedin-usage.js");
        life = await import("../lib/linkedin-account-lifecycle.js");
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS1, WS2]);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'U1', 'u-usage'), (?, 'U2', 'u-usage')`, [WS1, WS2]);
    }, 120_000);
    afterAll(async () => {
        await clean();
        await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS1, WS2]);
        await closePool?.();
    });
    beforeEach(async () => {
        await clean();
        usage.clearUsageKeyCache();
    });

    it("a call is written under the internal id, and today's calls under the old Unipile key still count (the switch-over day)", async () => {
        const id = await account(WS1, "prov-us-1", "uni-us-1");
        await execute(`INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES ('uni-us-1', ?, 7), ('rc:uni-us-1', ?, 3)`, [day(), day()]);
        expect(await usage.usedToday("uni-us-1")).toBe(7);
        expect(await usage.spendToday("uni-us-1")).toBe(8);
        expect((await queryOne(`SELECT calls FROM linkedin_api_usage WHERE account_id = ? AND usage_date = ?`, [id, day()])).calls).toBe(1);
        // the same budget whichever id the caller holds
        expect(await usage.usedToday(id)).toBe(8);
        expect(await usage.usedToday("uni-us-1", "rc")).toBe(3);
        expect(await usage.spendToday(id, "rc")).toBe(4);
    });

    it("remove, then connect the same person again (new Unipile id): today's budget carries over, nothing restarts at zero", async () => {
        const { handleUnipileWebhook } = await import("../services/unipile-webhook.service.js");
        const id = await account(WS1, "prov-us-2", "uni-us-2a");
        for (let i = 0; i < 5; i++) await usage.spendToday("uni-us-2a");
        await execute(`UPDATE linkedin_accounts SET daily_metrics = ? WHERE id = ?`, [JSON.stringify({ [day()]: { connections_sent: 6, messages_sent: 2 } }), id]);
        await life.retireLinkedInAccounts({ id }, "user_remove");
        // the hosted connect of the same person, with a NEW Unipile account: the same row comes back
        mocks.unipileFetch.mockImplementation(async (url: string) => (url.startsWith("/api/v1/accounts/")
            ? { name: "Pat", connection_params: { im: { id: "prov-us-2", username: "pat" } } }
            : { first_name: "Pat", work_experience: [] }));
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, 'u-usage', 'owner', 'api')`, [WS1]).catch(() => undefined);
        await handleUnipileWebhook(null, { action: "create_from_callback", account_id: "uni-us-2b", user_id: "u-usage", workspace_id: WS1 }, quiet);
        expect((await queryOne(`SELECT id, removed_at FROM linkedin_accounts WHERE account_id = 'uni-us-2b'`))).toMatchObject({ id, removed_at: null });
        usage.clearUsageKeyCache();
        expect(await usage.usedToday("uni-us-2b")).toBe(5);
        expect(await usage.spendToday("uni-us-2b")).toBe(6);
        // the row's counters are the row's: still there
        const metrics = JSON.parse((await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE id = ?`, [id])).daily_metrics);
        expect(metrics[day()]).toMatchObject({ connections_sent: 6, messages_sent: 2 });
    });

    it("the same person removed today in one workspace and connected in another: today's calls and counters carry over", async () => {
        const a = await account(WS1, "prov-us-3", "uni-us-3a");
        for (let i = 0; i < 4; i++) await usage.spendToday("uni-us-3a");
        await execute(`UPDATE linkedin_accounts SET daily_metrics = ? WHERE id = ?`, [JSON.stringify({ [day()]: { connections_sent: 9 } }), a]);
        await life.retireLinkedInAccounts({ id: a }, "user_remove");
        const b = await account(WS2, "prov-us-3", "uni-us-3b");
        await life.carryTodayCounters(b, "prov-us-3", quiet);
        usage.clearUsageKeyCache();
        expect(await usage.usedToday("uni-us-3b")).toBe(4);
        const metrics = JSON.parse((await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE id = ?`, [b])).daily_metrics);
        expect(metrics[day()].connections_sent).toBe(9);
        // a different person is not touched
        const c = await account(WS2, "prov-us-other", "uni-us-other");
        await life.carryTodayCounters(c, "prov-us-other", quiet);
        expect((await queryOne(`SELECT daily_metrics FROM linkedin_accounts WHERE id = ?`, [c])).daily_metrics).toBeNull();
        expect(await usage.usedToday("uni-us-other")).toBe(0);
    });

    it("the caps themselves do not change: the daily leads budget refuses at the same count as before", async () => {
        const { spendCall, accountCallCap } = await import("../services/daily-leads/daily-leads.service.js");
        await account(WS1, "prov-us-4", "uni-us-4");
        await execute(`INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES ('uni-us-4', ?, ?)`, [day(), accountCallCap() - 1]);
        await spendCall("uni-us-4"); // reaches the cap exactly: allowed, as before
        await expect(spendCall("uni-us-4")).rejects.toThrow();
    });

    it("queued AI replies: new rows hold the internal id; the conversion script turns old Unipile ids into internal ids (dry run first)", async () => {
        const id = await account(WS1, "prov-us-5", "uni-us-5");
        const old = randomUUID();
        await execute(
            `INSERT INTO pending_ai_replies (id, workspace_id, lead_id, campaign_id, chat_id, account_id, message, message_id, status, created_at, created_at_datetime) VALUES (?, ?, 'l1', 'c1', 'ch1', 'uni-us-5', 'hi', ?, 'pending', NOW(3), NOW(3))`,
            [old, WS1, `m-${old}`],
        );
        const { resolveWorkspaceAccount } = await import("../services/bot/bot-gate.service.js");
        expect((await resolveWorkspaceAccount(WS1, "uni-us-5")).id).toBe(id);
        const { execFileSync } = await import("node:child_process");
        const run = (...a: string[]) => execFileSync(process.execPath, ["scripts/convert-account-refs-to-internal-id.mjs", ...a], { env: { ...process.env, DATABASE_URL: URL_! }, encoding: "utf8" });
        expect(run()).toContain('"mode":"dry-run"');
        expect((await queryOne(`SELECT account_id FROM pending_ai_replies WHERE id = ?`, [old])).account_id).toBe("uni-us-5");
        run("--apply");
        expect((await queryOne(`SELECT account_id FROM pending_ai_replies WHERE id = ?`, [old])).account_id).toBe(id);
        expect(run("--apply")).toContain('"convertible":0');
    }, 120_000);
});
