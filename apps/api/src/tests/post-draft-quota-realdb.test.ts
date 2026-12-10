/**
 * AI post drafts have their own daily counter (migration 197), on a real database: the lead analysis tracker no longer blocks them, the
 * ML_DAILY_QUOTA limit (default 200) holds when many requests arrive at once, and a draft that does not come out gives its slot back.
 *
 * The writing model is faked. Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB with the schema and migrations applied.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;
const model = vi.hoisted(() => ({ ok: true, calls: 0 }));
vi.mock("../services/ai/post-draft.js", () => ({
    draftPost: async () => {
        model.calls++;
        return model.ok
            ? { ok: true, content: "A post.", formula: { code: "F1", name: "x" }, needs_input: [], unverified_numbers: [], short_on_material: false, model: "fake", system: "s", prompt: "p" }
            : { ok: false, reason: "model_failed" };
    },
}));

describe.skipIf(!URL_)("post drafts: own daily counter, real database", () => {
    let execute: any, queryOne: any, closePool: any;
    let checkDraftQuota: any, generatePostFromTrend: any, upsertMlTrackerProcessed: any, postDraftDayKey: any;
    const WS = `pdq-${Date.now()}`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const used = async () => Number((await queryOne(`SELECT drafts FROM post_draft_daily_usage WHERE workspace_id = ? AND usage_date = ?`, [WS, postDraftDayKey()]))?.drafts ?? 0);
    const setUsed = (n: number) => execute(`INSERT INTO post_draft_daily_usage (workspace_id, usage_date, drafts) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE drafts = VALUES(drafts)`, [WS, postDraftDayKey(), n]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        delete process.env.ML_DAILY_QUOTA; // production does not set it: the default 200 applies
        ({ execute, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ checkDraftQuota, generatePostFromTrend } = await import("../services/trends/generate-post.service.js"));
        ({ upsertMlTrackerProcessed } = await import("../lib/ml-processing-tracker.js"));
        ({ postDraftDayKey } = await import("../lib/post-draft-usage.js"));
    });
    afterAll(async () => {
        await execute?.(`DELETE FROM post_draft_daily_usage WHERE workspace_id = ?`, [WS]).catch(() => undefined);
        await execute?.(`DELETE FROM ml_processing_tracker WHERE workspace_id = ?`, [WS]).catch(() => undefined);
        await execute?.(`DELETE FROM post_generation_history WHERE workspace_id = ?`, [WS]).catch(() => undefined);
        await execute?.(`DELETE FROM generated_posts WHERE workspace_id = ?`, [WS]).catch(() => undefined);
        await closePool?.();
    });

    it("lead analysis at 17 of its 14 does not block a draft, and the draft leaves the lead tracker alone", async () => {
        // what process-ml-queue.job writes after 17 leads in a workspace whose accounts allow 14 connections a day (the 2026-11-20 case)
        await upsertMlTrackerProcessed(null, WS, postDraftDayKey(), 17, 14, null);
        const q = await checkDraftQuota(null, WS, log);
        expect(q.ok).toBe(true);
        expect(q.quota).toBe(200);
        await q.spend();
        await q.release();
        expect(await used()).toBe(1);
        const tracker = await queryOne(`SELECT leads_processed, daily_quota FROM ml_processing_tracker WHERE workspace_id = ?`, [WS]);
        expect(Number(tracker.leads_processed)).toBe(17);
        expect(Number(tracker.daily_quota)).toBe(14);
    });

    it("holds the 200 limit when 20 requests arrive at once with 5 slots left", async () => {
        await setUsed(195);
        const results = await Promise.all(Array.from({ length: 20 }, () => checkDraftQuota(null, WS, log)));
        expect(results.filter((r: any) => r.ok)).toHaveLength(5);
        await Promise.all(results.filter((r: any) => r.ok).map((r: any) => r.spend()));
        expect(await used()).toBe(200);
        const refused: any = results.find((r: any) => !r.ok);
        expect(refused.message).toBe("This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC.");
        const next = await checkDraftQuota(null, WS, log);
        expect(next).toMatchObject({ ok: false, used: 200, quota: 200 });
        expect(await used()).toBe(200);
    });

    it("a draft that fails gives its slot back; one that is saved keeps it", async () => {
        await setUsed(10);
        model.ok = false;
        const failed = await generatePostFromTrend(null, log, { topic: "We cut hiring time in half", workspace_id: WS, user_id: "u1" });
        expect(failed.ok).toBe(false);
        expect(await used()).toBe(10);
        model.ok = true;
        const saved = await generatePostFromTrend(null, log, { topic: "We cut hiring time in half", workspace_id: WS, user_id: "u1" });
        expect(saved.ok).toBe(true);
        expect(await used()).toBe(11);
        const row = await queryOne(`SELECT status FROM generated_posts WHERE id = ?`, [saved.generated_post_id]);
        expect(row.status).toBe("review");
    });

    it("refuses a trend draft at the limit without calling the model", async () => {
        await setUsed(200);
        model.calls = 0;
        const out = await generatePostFromTrend(null, log, { topic: "Anything", workspace_id: WS, user_id: "u1" });
        expect(out).toMatchObject({ ok: false, reason: "quota_exceeded", error: "This workspace has used its 200 AI post drafts for today. The limit resets at midnight UTC." });
        expect(model.calls).toBe(0);
        expect(await used()).toBe(200);
    });
});
