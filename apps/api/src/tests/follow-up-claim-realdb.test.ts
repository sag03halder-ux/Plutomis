/**
 * Regression, real MariaDB: the follow-up claim in sendFollowUpMessage failed every send with a syntax error near 'JSON))' because it used
 * CAST(? AS JSON), which only MySQL has. No follow-up could ever go out (production, 2026-11-08). The claim must run as real SQL and be exclusive.
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const mocks = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-claim", row: { id: "x" } }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: vi.fn() }));

describe.skipIf(!URL_)("follow-up claim on a real MariaDB", () => {
    let execute: any, query: any, queryOne: any, closePool: any, claim: any;
    const log = { info() {}, warn() {}, error() {}, debug() {} };
    const leadId = randomUUID(), WS = "claim-ws-" + randomUUID().slice(0, 8);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        claim = (await import("../services/send-follow-up-message.service.js")).sendFollowUpMessage;
        await execute("INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, created_at, updated_at) VALUES (?, ?, 'claim-sheet', ?, 'Claim Test', 'accepted', NOW(3), NOW(3))", [leadId, WS, "claim-profile"]);
    }, 90_000);
    afterAll(async () => { await execute("DELETE FROM leads WHERE id = ?", [leadId]); await closePool?.(); });

    // the exact statement the service runs, as written in the source
    const CLAIM_SQL = `UPDATE leads
         SET sent_follow_up_indexes = JSON_ARRAY_APPEND(COALESCE(NULLIF(sent_follow_up_indexes, ''), '[]'), '$', ?)
       WHERE id = ?
         AND NOT JSON_CONTAINS(COALESCE(NULLIF(sent_follow_up_indexes, ''), '[]'), ?)`;

    it("the source no longer contains CAST(... AS JSON) in SQL (MariaDB rejects it)", async () => {
        const fs = await import("node:fs");
        const src = fs.readFileSync(new URL("../services/send-follow-up-message.service.ts", import.meta.url), "utf8");
        const sqlLines = src.split("\n").filter((l) => /AS JSON\)/.test(l) && !l.trim().startsWith("//"));
        expect(sqlLines).toEqual([]);
        expect(src).toContain("JSON_CONTAINS(COALESCE(NULLIF(sent_follow_up_indexes, ''), '[]'), ?)");
    });

    it("the claim statement runs on MariaDB, takes an index once, and refuses it the second time", async () => {
        const first: any = await execute(CLAIM_SQL, [0, leadId, "0"]);
        expect(first.affectedRows).toBe(1);
        expect((await queryOne("SELECT sent_follow_up_indexes AS s FROM leads WHERE id = ?", [leadId])).s).toBe("[0]");
        const again: any = await execute(CLAIM_SQL, [0, leadId, "0"]);
        expect(again.affectedRows).toBe(0);
        const second: any = await execute(CLAIM_SQL, [1, leadId, "1"]);
        expect(second.affectedRows).toBe(1);
        expect(JSON.parse((await queryOne("SELECT sent_follow_up_indexes AS s FROM leads WHERE id = ?", [leadId])).s)).toEqual([0, 1]);
    });

    it("an index that is a prefix of another is not mistaken for it (1 vs 10)", async () => {
        const id2 = randomUUID();
        await execute("INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, sent_follow_up_indexes, created_at, updated_at) VALUES (?, ?, 'claim-sheet', 'p2', 'x', 'accepted', '[10]', NOW(3), NOW(3))", [id2, WS]);
        const r: any = await execute(CLAIM_SQL, [1, id2, "1"]);
        expect(r.affectedRows).toBe(1);
        await execute("DELETE FROM leads WHERE id = ?", [id2]);
    });
});
