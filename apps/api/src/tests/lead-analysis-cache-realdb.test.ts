/**
 * Real-database check of the 24 hour cache of the lead profile analysis (analyzeLeadProfile): the first call writes the result,
 * the second call within 24 hours must read it back and NOT call the model again.
 *
 * Skipped unless LEAD_ANALYSIS_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 built from the repo's own schema and migrations
 * (00-plutomis-complete-schema.sql, migrate.mjs --baseline-up-to=28, migrate.mjs, 28-lead-ignore.sql by hand). It writes rows
 * for a workspace named la-ws-a: never point it at a real database. Run with TZ=UTC. No model is called: the chat call is faked.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.LEAD_ANALYSIS_TEST_DATABASE_URL;

const calls: any[] = [];
const ANALYSIS = {
    career_trajectory: { status: "growing", summary: "Moved up twice" },
    pain_points: ["manual reporting"],
    buying_signals: ["asked about pricing"],
    personalization_hooks: ["recent post on automation"],
    intent_level: "warm",
    optimal_message_angle: "Save reporting time",
    recommended_action_type: "message",
    recommended_timing: { when: "this week", timeline: "6+" },
};

vi.mock("../lib/profile-analysis-llm.js", async (orig) => {
    const real: any = await orig();
    return {
        ...real,
        runProfileAnalysisChat: async (p: any) => {
            calls.push(p);
            return { choices: [{ message: { content: JSON.stringify(ANALYSIS) } }] };
        },
    };
});

describe.skipIf(!URL_)("lead profile analysis cache on a real database", () => {
    let execute: any, queryOne: any, closePool: any, analyzeLeadProfile: any;
    const WS = "la-ws-a";
    const log = { info() {}, warn: (...a: any[]) => warns.push(a), error() {} };
    const warns: any[][] = [];
    const leadId = `la-${randomUUID().slice(0, 8)}`;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ analyzeLeadProfile } = await import("../services/analyze-lead-profile.service.js"));
        await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [WS, WS, "la-owner"]);
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, headline, current_company) VALUES (?, ?, 'sheet-1', ?, 'Ada Lovelace', 'CTO', 'Analytical Engines')`, [leadId, WS, `prof-${leadId}`]);
    }, 120_000);
    afterAll(async () => {
        await execute(`DELETE FROM lead_profile_analysis WHERE lead_id = ?`, [leadId]).catch(() => undefined);
        await execute(`DELETE FROM leads WHERE id = ?`, [leadId]).catch(() => undefined);
        await closePool?.();
    });

    it("the first call stores the analysis (no 'Failed to store analysis' warning)", async () => {
        calls.length = 0;
        warns.length = 0;
        const first = await analyzeLeadProfile(null, { lead_id: leadId, workspace_id: WS }, log);
        expect(first.success).toBe(true);
        expect(first.cached).toBeFalsy();
        expect(warns.filter((w) => /store analysis/i.test(String(w[1] ?? w[0])))).toEqual([]);
        const row: any = await queryOne(`SELECT id, workspace_id, lead_id, analysis_data FROM lead_profile_analysis WHERE lead_id = ?`, [leadId]);
        expect(row, "a row was stored").toBeTruthy();
        expect(row.id).toBeTruthy();
        expect(JSON.parse(row.analysis_data).intent_level).toBe("warm");
        expect(first.analysis_id).toBe(row.id);
    });

    it("the second call within 24 hours is served from the cache and does not call the model", async () => {
        calls.length = 0;
        const second = await analyzeLeadProfile(null, { lead_id: leadId, workspace_id: WS }, log);
        expect(second.success).toBe(true);
        expect(second.cached).toBe(true);
        expect(second.analysis.intent_level).toBe("warm");
        expect(calls.length).toBe(0);
    });

    it("a re-analysis (force_refresh) updates the same row, it does not add a second one", async () => {
        calls.length = 0;
        const forced = await analyzeLeadProfile(null, { lead_id: leadId, workspace_id: WS, force_refresh: true }, log);
        expect(forced.success).toBe(true);
        expect(calls.length).toBe(1);
        const n: any = await queryOne(`SELECT COUNT(*) AS n FROM lead_profile_analysis WHERE lead_id = ?`, [leadId]);
        expect(Number(n.n)).toBe(1);
    });

    it("an analysis older than 24 hours is not served from the cache", async () => {
        await execute(`UPDATE lead_profile_analysis SET analyzed_at = DATE_SUB(NOW(3), INTERVAL 25 HOUR) WHERE lead_id = ?`, [leadId]);
        calls.length = 0;
        const stale = await analyzeLeadProfile(null, { lead_id: leadId, workspace_id: WS }, log);
        expect(stale.cached).toBeFalsy();
        expect(calls.length).toBe(1);
    });
});
