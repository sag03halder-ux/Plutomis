/**
 * Real-database check that the comment monitor (cron:monitor-post-comments -> runMonitorCommentsAccountAction) never reads,
 * re-points or modifies a lead that belongs to ANOTHER workspace. Two workspaces hold a lead with the same LinkedIn profile_id;
 * a comment arrives on workspace A's campaign. Workspace B's lead row must stay byte-for-byte the same.
 *
 * Run with TZ=UTC. Skipped unless MONITOR_COMMENTS_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and
 * migrations applied (baseline 27, file 28 by hand, then 29 and up). It writes rows with the workspace ids ds-ws-a / ds-ws-b
 * and removes them again: never point it at a real database. Unipile and the model are faked (no network).
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, vi } from "vitest";
import { it } from "vitest";

const URL_ = process.env.MONITOR_COMMENTS_TEST_DATABASE_URL;

describe.skipIf(!URL_)("comment monitor tenancy on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, run: any;
    const RUN = randomUUID().slice(0, 8);
    const WS_A = `ds-ws-a-${RUN}`;
    const WS_B = `ds-ws-b-${RUN}`;
    const PROFILE = `ACoAAA-shared-${RUN}`;
    const log = { info() {}, warn() {}, error() {} };
    let posts: { text: string; comment_id: string }[] = [];
    let commentItems: any[] = [];

    const data = (over: any = {}) => ({
        account_id: "acc-a",
        campaign_id: `camp-a-${RUN}`,
        lead_sheet_id: `sheet-a-${RUN}`,
        unipile_post_id: "post-1",
        unipile_account_id: "uni-acc-a",
        post_text: "My post about onboarding",
        workspace_id: WS_A,
        enable_ai_comment_reply: false,
        auto_reply_text: "Thanks for commenting!",
        ...over,
    });
    const comment = (id: string, authorId = PROFILE) => ({ id, text: "Great post", author: { id: authorId, name: "Dana Shared", is_me: false } });
    const insertLead = (id: string, ws: string, sheet: string, camp: string | null, extra: Record<string, any> = {}) =>
        execute(
            `INSERT INTO leads (id, workspace_id, campaign_id, lead_sheet_id, profile_id, name, status, process_step, comment_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, ws, camp, sheet, extra.profile_id ?? PROFILE, "Dana Shared", extra.status ?? "connected", extra.process_step ?? "message", extra.comment_id ?? null],
        );
    const row = (id: string) => queryOne(`SELECT * FROM leads WHERE id = ?`, [id]);

    async function wipe() {
        await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?, '') AND profile_id = ?`, [WS_A, WS_B, PROFILE]);
        await execute(`DELETE FROM campaigns WHERE workspace_id IN (?, ?)`, [WS_A, WS_B]);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.UNIPILE_API_KEY = "test-key";
        process.env.UNIPILE_API_URL = "https://unipile.invalid";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ runMonitorCommentsAccountAction: run } = (await import("../services/monitor-comments-account.service.js")) as any);
    }, 60_000);
    beforeEach(async () => {
        posts = [];
        commentItems = [];
        await wipe();
        vi.stubGlobal(
            "fetch",
            vi.fn(async (url: string, init: any) => {
                if (init?.method === "POST") {
                    posts.push({ text: String(init.body.get("text")), comment_id: String(init.body.get("comment_id")) });
                    return { ok: true, json: async () => ({}) };
                }
                return { ok: true, json: async () => ({ items: commentItems }) };
            }),
        );
    });
    afterEach(() => vi.unstubAllGlobals());
    afterAll(async () => {
        await wipe();
        await closePool?.();
    });

    it("does not touch another workspace's lead that has the same profile_id; it creates a new lead in the campaign's own workspace", async () => {
        const leadB = `lead-b-${RUN}`;
        await insertLead(leadB, WS_B, `sheet-b-${RUN}`, `camp-b-${RUN}`, { status: "connected", process_step: "message", comment_id: "old-b-comment" });
        const before = await row(leadB);
        commentItems = [comment("c-1")];

        const result = await run(null, data(), log);

        assert.deepEqual(await row(leadB), before, "workspace B's lead must be unchanged");
        assert.equal(result.new_comments, 1);
        const mine = await query(`SELECT * FROM leads WHERE workspace_id = ? AND profile_id = ?`, [WS_A, PROFILE]);
        assert.equal(mine.length, 1, "a new lead is created in workspace A");
        assert.equal(mine[0].campaign_id, `camp-a-${RUN}`);
        assert.equal(mine[0].lead_sheet_id, `sheet-a-${RUN}`);
        assert.equal(mine[0].comment_id, "c-1");
        assert.equal(posts.length, 1, "the auto reply is still posted once");
        assert.equal(posts[0].text, "Thanks for commenting!");
    });

    it("updates only the comment id of the campaign's own lead, never the other workspace's", async () => {
        const leadA = `lead-a-${RUN}`;
        const leadB = `lead-b-${RUN}`;
        await insertLead(leadA, WS_A, `sheet-a-${RUN}`, `camp-a-${RUN}`, { status: "pending", process_step: "profile_view" });
        await insertLead(leadB, WS_B, `sheet-b-${RUN}`, `camp-b-${RUN}`);
        const beforeB = await row(leadB);
        commentItems = [comment("c-2")];

        const result = await run(null, data(), log);

        assert.equal(result.new_comments, 0, "an existing lead of this sheet is not a new comment");
        assert.equal((await row(leadA)).comment_id, "c-2");
        assert.deepEqual(await row(leadB), beforeB);
        assert.equal((await query(`SELECT id FROM leads WHERE workspace_id = ? AND profile_id = ?`, [WS_A, PROFILE])).length, 1);
    });

    it("still re-points a lead of the SAME workspace that sits in another campaign (existing behaviour, unchanged)", async () => {
        const leadA2 = `lead-a2-${RUN}`;
        await insertLead(leadA2, WS_A, `sheet-a2-${RUN}`, `camp-a2-${RUN}`, { status: "connected", process_step: "message" });
        commentItems = [comment("c-3")];

        const result = await run(null, data(), log);

        assert.equal(result.new_comments, 1);
        const moved = await row(leadA2);
        assert.equal(moved.campaign_id, `camp-a-${RUN}`);
        assert.equal(moved.lead_sheet_id, `sheet-a-${RUN}`);
        assert.equal(moved.status, "commented");
        assert.equal(moved.comment_id, "c-3");
        assert.equal((await query(`SELECT id FROM leads WHERE workspace_id = ? AND profile_id = ?`, [WS_A, PROFILE])).length, 1);
    });

    it("never touches a foreign lead when the job carries no workspace id: it resolves the workspace from the campaign", async () => {
        const leadB = `lead-b-${RUN}`;
        await insertLead(leadB, WS_B, `sheet-b-${RUN}`, `camp-b-${RUN}`);
        const beforeB = await row(leadB);
        await execute(`INSERT INTO campaigns (id, workspace_id, name) VALUES (?, ?, ?)`, [`camp-a-${RUN}`, WS_A, "ds test campaign"]);
        commentItems = [comment("c-4")];

        const result = await run(null, data({ workspace_id: undefined }), log);

        assert.equal(result.new_comments, 1);
        assert.deepEqual(await row(leadB), beforeB);
        const mine = await query(`SELECT * FROM leads WHERE campaign_id = ?`, [`camp-a-${RUN}`]);
        assert.equal(mine.length, 1);
        assert.equal(mine[0].workspace_id, WS_A, "the new lead gets the campaign's real workspace, not an empty string");
    });

    it("does nothing at all when the workspace cannot be determined (no scope, no writes, no public reply)", async () => {
        const leadB = `lead-b-${RUN}`;
        await insertLead(leadB, WS_B, `sheet-b-${RUN}`, `camp-b-${RUN}`);
        const beforeB = await row(leadB);
        commentItems = [comment("c-5")];

        const result = await run(null, data({ workspace_id: undefined, campaign_id: `no-such-campaign-${RUN}` }), log);

        assert.deepEqual(result, { new_comments: 0, second_replies: 0 });
        assert.deepEqual(await row(leadB), beforeB);
        assert.equal(posts.length, 0);
        assert.equal((await query(`SELECT id FROM leads WHERE campaign_id = ?`, [`no-such-campaign-${RUN}`])).length, 0);
    });
});
