/**
 * Edit and cancel an approved AI post before it goes out, on a real database, through the real routes (approve, reschedule, unschedule) and the
 * real publisher job. Unipile and the cron delay are mocked; the database is real.
 *
 * Run with TZ=UTC. Skipped unless SCHEDULED_AI_POST_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied
 * (baseline 28, then migrate.mjs, then 28-lead-ignore.sql by hand). It creates workspaces with random ids: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const URL_ = process.env.SCHEDULED_AI_POST_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("../lib/unipile.js", async (importOriginal) => ({ ...(await importOriginal<any>()), createLinkedInPost: mocks.post }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => {} }));
vi.mock("../services/ai-credits/meter.js", () => ({
    reserveCredits: async () => ({ blocked: false, refund: async () => {} }),
    surfaceExhaustedOnce: async () => {},
    withUsageScope: async (_c: any, _s: any, fn: any) => fn(),
}));

describe.skipIf(!URL_)("Scheduled AI posts can be edited and cancelled (real database)", () => {
    let execute: any, queryOne: any, query: any, closePool: any, app: any, publish: any;
    const wsIds: string[] = [];
    const USER = "sap-admin";
    const OTHER = "sap-other";
    const json = (r: any) => JSON.parse(r.body);
    const call = (ws: string, url: string, body: any, user = USER) =>
        app.inject({ method: "POST", url, headers: { "x-test-user": user, "x-workspace-id": ws }, payload: { workspace_id: ws, ...body } });
    const inMinutes = (m: number) => new Date(Date.now() + m * 60_000);

    async function workspace(owner = USER): Promise<string> {
        const id = randomUUID();
        wsIds.push(id);
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, "sap-" + id.slice(0, 6), owner]);
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api')`, [id, owner]);
        return id;
    }
    async function account(ws: string, status = "active", owner = USER) {
        const id = randomUUID();
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, weekly_connection_limit, weekly_message_limit) VALUES (?, ?, ?, ?, ?, 'Dana', ?, 70, 70)`,
            [id, ws, `u-${id}`, `p-${id}`, owner, status],
        );
        return id;
    }
    async function draft(ws: string, status = "review") {
        const id = randomUUID();
        await execute(`INSERT INTO generated_posts (id, workspace_id, user_id, status, content, post_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'F10', NOW(3), NOW(3))`, [
            id, ws, USER, status, "First version of the post.",
        ]);
        return id;
    }
    /** A draft approved through the real route, so the scheduled copy is exactly what production makes. */
    async function approved(ws: string, acc: string, minutes = 120) {
        const id = await draft(ws);
        const r = await call(ws, `/api/v1/trends/generated/${id}/approve`, { linkedin_account_id: acc, scheduled_for: inMinutes(minutes).toISOString(), timezone: "Europe/Berlin" });
        expect(r.statusCode, r.body).toBe(200);
        const gen = await queryOne(`SELECT * FROM generated_posts WHERE id = ?`, [id]);
        return { id, copy: gen.scheduled_post_id as string };
    }
    const row = (id: string) => queryOne(`SELECT * FROM scheduled_posts WHERE id = ?`, [id]);
    const gen = (id: string) => queryOne(`SELECT * FROM generated_posts WHERE id = ?`, [id]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ runCronPublishPostsJob: publish } = await import("../queues/cron-publish-posts.job.js"));
        const Fastify = (await import("fastify")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", {});
        app.decorate("queues", { actionTrendMonitor: { add: async () => {} } });
        await app.register((await import("../routes/trends/index.js")).default);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        for (const ws of wsIds)
            for (const t of ["post_generation_history", "scheduled_posts", "generated_posts", "linkedin_accounts", "workspace_members", "workspaces"])
                await execute(`DELETE FROM ${t} WHERE ${t === "workspaces" ? "id" : "workspace_id"} = ?`, [ws]).catch(() => {});
        await app?.close();
        await closePool?.();
    });

    it("an edit changes the copy the publisher sends, and the publisher sends the edited text", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const acc2 = await account(ws);
        const { id, copy } = await approved(ws, acc);
        const when = inMinutes(300);
        const r = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, {
            content: "<p>Edited first line.</p><p>Second paragraph.</p>",
            scheduled_for: when.toISOString(),
            timezone: "America/New_York",
            linkedin_account_id: acc2,
            external_link: "https://example.com/a",
        });
        expect(r.statusCode, r.body).toBe(200);
        const sp = await row(copy);
        expect(sp.text).toBe("Edited first line.\n\nSecond paragraph.");
        expect(new Date(sp.scheduled_time).getTime()).toBe(when.getTime());
        expect(sp.timezone).toBe("America/New_York");
        expect(sp.linkedin_account_id).toBe(acc2);
        expect(sp.external_link).toBe("https://example.com/a");
        expect(sp.status).toBe("scheduled");
        const g = await gen(id);
        expect(g.status).toBe("scheduled");
        expect(g.content).toBe("Edited first line.\n\nSecond paragraph.");
        expect(new Date(g.scheduled_for).getTime()).toBe(when.getTime());
        expect(g.linkedin_account_id).toBe(acc2);
        const h = await query(`SELECT action, previous_status, new_status FROM post_generation_history WHERE generated_post_id = ? ORDER BY created_at`, [id]);
        expect(h.map((x: any) => x.action)).toEqual(["approved", "edited"]);

        // a link can be removed again
        const r2 = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { external_link: null });
        expect(r2.statusCode, r2.body).toBe(200);
        expect((await row(copy)).external_link).toBeNull();

        // the publisher reads the row at send time: make it due and run the real job
        await execute(`UPDATE scheduled_posts SET scheduled_time = ? WHERE id = ?`, [new Date(Date.now() - 1000), copy]);
        mocks.post.mockReset();
        mocks.post.mockResolvedValue({ ok: true, social_id: "urn:li:activity:1", id: "x" });
        await publish({}, null, { info() {}, warn() {}, error() {}, debug() {} }, {}, {});
        const sent = mocks.post.mock.calls.find((c: any[]) => c[0].account_id === `u-${acc2}`);
        expect(sent?.[0].text).toBe("Edited first line.\n\nSecond paragraph.");
        expect((await row(copy)).status).toBe("published");
    });

    it("cancel sends the AI post back to the drafts, removes the copy, and it can be approved again", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const { id, copy } = await approved(ws, acc);
        const r = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {});
        expect(r.statusCode, r.body).toBe(200);
        expect(json(r).status).toBe("draft");
        expect(await row(copy)).toBeFalsy();
        const g = await gen(id);
        expect(g.status).toBe("draft");
        expect(g.scheduled_post_id).toBeNull();
        expect(g.scheduled_for).toBeNull();
        const h = await queryOne(`SELECT previous_status, new_status, metadata FROM post_generation_history WHERE generated_post_id = ? AND action = 'unscheduled'`, [id]);
        expect(h.previous_status).toBe("scheduled");
        expect(h.new_status).toBe("draft");
        expect(JSON.parse(h.metadata).scheduled_post_id).toBe(copy);
        // approve again
        const again = await call(ws, `/api/v1/trends/generated/${id}/approve`, { linkedin_account_id: acc, scheduled_for: inMinutes(60).toISOString() });
        expect(again.statusCode, again.body).toBe(200);
        expect((await gen(id)).status).toBe("scheduled");
        // cancelling twice: the second time it is no longer scheduled... after the re-approval it is, so cancel, then cancel again
        expect((await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {})).statusCode).toBe(200);
        const twice = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {});
        expect(twice.statusCode).toBe(409);
        expect(json(twice).reason).toBe("not_scheduled");
    });

    it("once the publisher has claimed the post, neither edit nor cancel touches it", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        for (const status of ["publishing", "published", "failed"]) {
            const { id, copy } = await approved(ws, acc);
            await execute(`UPDATE scheduled_posts SET status = ? WHERE id = ?`, [status, copy]);
            const e = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { content: "Too late" });
            expect(e.statusCode, status).toBe(409);
            expect(json(e).reason).toBe("too_late");
            const c = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {});
            expect(c.statusCode, status).toBe(409);
            expect(json(c).reason).toBe("too_late");
            const sp = await row(copy);
            expect(sp.status).toBe(status);
            expect(sp.text).toBe("First version of the post.");
            expect((await gen(id)).status).toBe("scheduled");
        }
    });

    it("a post due within a minute can no longer be edited, but can still be cancelled; a new time must be in the future", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const { id, copy } = await approved(ws, acc);
        const past = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { scheduled_for: new Date(Date.now() - 60_000).toISOString() });
        expect(past.statusCode).toBe(400);
        expect(json(past).reason).toBe("time_in_past");
        await execute(`UPDATE scheduled_posts SET scheduled_time = ? WHERE id = ?`, [inMinutes(0.5), copy]);
        const due = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { content: "Late edit" });
        expect(due.statusCode).toBe(409);
        expect(json(due).reason).toBe("too_late");
        expect((await row(copy)).text).toBe("First version of the post.");
        const c = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {});
        expect(c.statusCode).toBe(200);
        expect(await row(copy)).toBeFalsy();
    });

    it("a draft that was never approved is not scheduled, and an empty text is refused", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const d = await draft(ws);
        const e = await call(ws, `/api/v1/trends/generated/${d}/reschedule`, { content: "x" });
        expect(e.statusCode).toBe(409);
        expect(json(e).reason).toBe("not_scheduled");
        const c = await call(ws, `/api/v1/trends/generated/${d}/unschedule`, {});
        expect(c.statusCode).toBe(409);
        const { id } = await approved(ws, acc);
        const empty = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { content: "<p></p>" });
        expect(empty.statusCode).toBe(400);
        expect(json(empty).reason).toBe("empty_content");
    });

    it("an inactive account is refused and nothing changes", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const paused = await account(ws, "paused");
        const { id, copy } = await approved(ws, acc);
        const r = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { linkedin_account_id: paused, content: "New" });
        expect(r.statusCode).toBe(400);
        expect(json(r).reason).toBe("linkedin_account_not_active");
        const sp = await row(copy);
        expect(sp.linkedin_account_id).toBe(acc);
        expect(sp.text).toBe("First version of the post.");
    });

    it("another workspace can neither edit nor cancel the post", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const { id, copy } = await approved(ws, acc);
        const theirs = await workspace(OTHER);
        // their own workspace in header and body: the post is not found there
        const e = await call(theirs, `/api/v1/trends/generated/${id}/reschedule`, { content: "Hijack" }, OTHER);
        expect(e.statusCode).toBe(404);
        const c = await call(theirs, `/api/v1/trends/generated/${id}/unschedule`, {}, OTHER);
        expect(c.statusCode).toBe(404);
        // naming our workspace: they are not a member
        const e2 = await call(ws, `/api/v1/trends/generated/${id}/reschedule`, { content: "Hijack" }, OTHER);
        expect(e2.statusCode).toBe(403);
        const c2 = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {}, OTHER);
        expect(c2.statusCode).toBe(403);
        // their header with our workspace in the body is a mismatch
        const mixed = await app.inject({ method: "POST", url: `/api/v1/trends/generated/${id}/unschedule`, headers: { "x-test-user": OTHER, "x-workspace-id": theirs }, payload: { workspace_id: ws } });
        expect(mixed.statusCode).toBe(403);
        expect((await row(copy)).text).toBe("First version of the post.");
        expect((await gen(id)).status).toBe("scheduled");
    });

    it("a cancel that stopped half way (copy gone, AI post still scheduled) is finished on the next try", async () => {
        const ws = await workspace();
        const acc = await account(ws);
        const { id, copy } = await approved(ws, acc);
        await execute(`DELETE FROM scheduled_posts WHERE id = ?`, [copy]);
        const c = await call(ws, `/api/v1/trends/generated/${id}/unschedule`, {});
        expect(c.statusCode, c.body).toBe(200);
        expect((await gen(id)).status).toBe("draft");
    });
});
