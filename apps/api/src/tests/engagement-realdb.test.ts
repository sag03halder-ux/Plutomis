/**
 * Real-database checks for the Engagement activity log (migration 57) and the Campaigns list read models (R4): rows written by the
 * feed automation hook, folding of repeated skips, last outcome on the settings row, tenancy (a foreign workspace sees nothing and
 * a foreign settings or campaign id answers like a missing one), filters, cursor pagination, the status strip, the campaign
 * overview (counts, today's sends, reason chips) and stuck leads.
 *
 * Skipped unless ENGAGEMENT_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations applied through 57. It writes rows
 * into workspaces named eg-ws-a and eg-ws-b: never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.ENGAGEMENT_TEST_DATABASE_URL;
const DAY = 86_400_000;

describe.skipIf(!URL_)("Engagement and campaign overview on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, A: any;
    let app: any;
    const WS = "eg-ws-a";
    const WS2 = "eg-ws-b";
    const call = (url: string, ws = WS, user = "eg-admin") =>
        app.inject({ method: "GET", url, headers: { "x-test-user": user, "x-workspace-id": ws } });
    const json = (r: any) => JSON.parse(r.body);

    async function account(ws: string, over: any = {}) {
        const id = randomUUID();
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, daily_metrics, weekly_connection_limit, weekly_message_limit)
             VALUES (?, ?, ?, ?, 'eg-admin', ?, ?, ?, ?, ?)`,
            [id, ws, `u-${id}`, `p-${id}`, over.name ?? "Sender", over.status ?? "active", over.daily_metrics ?? null, over.weekly ?? 70, over.weeklyMsg ?? 70],
        );
        return id;
    }
    async function settings(ws: string, accountId: string, over: any = {}) {
        const id = randomUUID();
        await execute(
            `INSERT INTO feed_automation_settings (id, workspace_id, is_active, linkedin_account_id, daily_interaction_limit, interactions_today, last_run_date, schedule_timezone, working_hours, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'UTC', ?, NOW(), NOW())`,
            [id, ws, over.active ?? 1, accountId, over.limit ?? 10, over.today ?? 0, over.lastRun ?? null, over.hours ?? null],
        );
        return id;
    }

    // the test owns the workspaces eg-ws-a and eg-ws-b: start from nothing so a second run on the same database gives the same result
    async function cleanup() {
        for (const ws of [WS, WS2])
            for (const t of ["feed_activity", "campaign_metrics", "leads", "campaigns", "feed_automation_settings", "linkedin_accounts"]) await execute(`DELETE FROM ${t} WHERE workspace_id = ?`, [ws]);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        A = await import("../services/feed-activity.service.js");
        await cleanup();
        for (const [id, owner] of [[WS, "eg-admin"], [WS2, "eg-admin2"]]) await execute(`INSERT IGNORE INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, owner]);
        for (const [ws, u] of [[WS, "eg-admin"], [WS2, "eg-admin2"]]) await execute(`INSERT IGNORE INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api')`, [ws, u]);
        const Fastify = (await import("fastify")).default;
        const feed = (await import("../routes/feed-automation-settings/index.js")).default;
        const campaigns = (await import("../routes/campaigns/index.js")).default;
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ success: false, error: { code: "unauthorized", message: "no" } });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", {});
        await app.register(feed);
        await app.register(campaigns);
        await app.ready();
    }, 60_000);
    afterAll(async () => {
        await cleanup?.().catch(() => {});
        await app?.close();
        await closePool?.();
    });

    describe("feed activity writes", () => {
        it("writes posted and failed rows, stamps the last outcome on the settings row, and folds repeated skips into one row", async () => {
            const acc = await account(WS);
            const sid = await settings(WS, acc);
            const t = { id: sid, workspace_id: WS, linkedin_account_id: acc };
            const t0 = new Date(Date.now() - 60 * 60_000);
            await A.recordFeedActivity(t, { outcome: "skipped", reason_code: "outside_working_hours" }, undefined, t0);
            await A.recordFeedActivity(t, { outcome: "skipped", reason_code: "outside_working_hours" }, undefined, new Date(t0.getTime() + 15 * 60_000));
            await A.recordFeedActivity(t, { outcome: "skipped", reason_code: "outside_working_hours" }, undefined, new Date(t0.getTime() + 30 * 60_000));
            let rows = await query(`SELECT * FROM feed_activity WHERE settings_id = ?`, [sid]);
            expect(rows).toHaveLength(1);
            expect(rows[0].repeat_count).toBe(3);
            await A.recordFeedActivity(t, { outcome: "posted", reason_code: null, post_author: "Priya N.", comment_text: "Good point", liked: true, post_url: "https://www.linkedin.com/feed/update/urn:li:activity:1/" }, undefined, new Date(t0.getTime() + 40 * 60_000));
            await A.recordFeedActivity(t, { outcome: "skipped", reason_code: "outside_working_hours" }, undefined, new Date(t0.getTime() + 50 * 60_000));
            await A.recordFeedActivity(t, { outcome: "failed", reason_code: "comment_failed", error: "Comment API error: 429" }, undefined, new Date(t0.getTime() + 55 * 60_000));
            rows = await query(`SELECT outcome, repeat_count FROM feed_activity WHERE settings_id = ? ORDER BY occurred_at`, [sid]);
            expect(rows.map((r: any) => [r.outcome, r.repeat_count])).toEqual([["skipped", 3], ["posted", 1], ["skipped", 1], ["failed", 1]]);
            const s = await queryOne(`SELECT last_outcome, last_reason, last_checked_at FROM feed_automation_settings WHERE id = ?`, [sid]);
            expect(s.last_outcome).toBe("failed");
            expect(s.last_reason).toBe("comment_failed");
            expect(s.last_checked_at).not.toBeNull();
        });

        it("never throws and never writes without a workspace", async () => {
            await expect(A.recordFeedActivity({ id: "x", workspace_id: null }, { outcome: "skipped", reason_code: "x" })).resolves.toBeUndefined();
            const warn: any[] = [];
            await expect(A.recordFeedActivity({ id: "x", workspace_id: WS, linkedin_account_id: "a" }, { outcome: "posted", reason_code: null, comment_text: "x", post_author: "y".repeat(400) }, { warn: (...a: any[]) => warn.push(a) })).resolves.toBeUndefined();
        });
    });

    describe("activity endpoint", () => {
        let sid: string, sidB: string;
        beforeAll(async () => {
            const acc = await account(WS);
            sid = await settings(WS, acc);
            const accB = await account(WS2);
            sidB = await settings(WS2, accB);
            const base = Date.now() - 2 * DAY;
            for (let i = 0; i < 7; i++) {
                await A.recordFeedActivity({ id: sid, workspace_id: WS, linkedin_account_id: acc }, { outcome: "posted", reason_code: null, post_author: `Author ${i}`, comment_text: `Comment number ${i} about hiring` }, undefined, new Date(base + i * 60_000));
            }
            await A.recordFeedActivity({ id: sid, workspace_id: WS, linkedin_account_id: acc }, { outcome: "failed", reason_code: "feed_fetch_failed", error: "Feed API error: 500" }, undefined, new Date(base + 10 * 60_000));
            await A.recordFeedActivity({ id: sidB, workspace_id: WS2, linkedin_account_id: accB }, { outcome: "posted", reason_code: null, post_author: "Foreign", comment_text: "secret foreign comment" }, undefined, new Date(base));
        });

        it("pages newest first with a cursor and a total, without gaps or repeats", async () => {
            const p1 = json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&limit=3`)).data;
            expect(p1.total).toBe(8);
            expect(p1.items).toHaveLength(3);
            expect(p1.items[0].outcome).toBe("failed");
            const p2 = json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&limit=3&cursor=${p1.next_cursor}`)).data;
            const p3 = json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&limit=3&cursor=${p2.next_cursor}`)).data;
            expect(p3.items).toHaveLength(2);
            expect(p3.next_cursor).toBeNull();
            const ids = [...p1.items, ...p2.items, ...p3.items].map((i: any) => i.id);
            expect(new Set(ids).size).toBe(8);
            const times = [...p1.items, ...p2.items, ...p3.items].map((i: any) => i.occurred_at);
            expect([...times].sort().reverse()).toEqual(times);
        });

        it("filters by outcome, search and period, and rejects bad parameters with 400", async () => {
            expect(json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&outcome=failed`)).data.total).toBe(1);
            expect(json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&q=number 3`)).data.total).toBe(1);
            expect(json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&q=%25`)).data.total).toBe(0);
            expect(json(await call(`/api/v1/feed-automation-activity?settings_id=${sid}&days=1`)).data.total).toBe(0);
            for (const bad of ["outcome=approved", "days=0", "limit=0", "limit=101", "days=abc"])
                expect((await call(`/api/v1/feed-automation-activity?${bad}`)).statusCode).toBe(400);
        });

        it("is tenant scoped: another workspace sees none of these rows, and a foreign settings id is a 404 like a missing one", async () => {
            const own = json(await call(`/api/v1/feed-automation-activity`)).data;
            expect(own.items.every((i: any) => i.post_author !== "Foreign")).toBe(true);
            const foreign = await call(`/api/v1/feed-automation-activity?settings_id=${sidB}`);
            const missing = await call(`/api/v1/feed-automation-activity?settings_id=${randomUUID()}`);
            expect(foreign.statusCode).toBe(404);
            expect(missing.statusCode).toBe(404);
            expect(foreign.body).toBe(missing.body);
            const other = json(await call(`/api/v1/feed-automation-activity`, WS2, "eg-admin2")).data;
            expect(other.items.map((i: any) => i.comment_text)).toEqual(["secret foreign comment"]);
            // a user of workspace B cannot use workspace A in the header
            expect((await call(`/api/v1/feed-automation-activity`, WS, "eg-admin2")).statusCode).toBeGreaterThanOrEqual(403);
        });
    });

    describe("status strip", () => {
        it("derives paused, needs attention, daily limit, account limit and running from the rows", async () => {
            const today = new Date();
            const metrics = (n: number) => JSON.stringify({ [today.toISOString().slice(0, 10)]: { feed_comments: n } });
            const paused = await settings(WS, await account(WS), { active: 0 });
            const broken = await settings(WS, await account(WS, { status: "disconnected" }));
            const full = await settings(WS, await account(WS), { limit: 3, today: 3, lastRun: today });
            const capped = await settings(WS, await account(WS, { daily_metrics: metrics(14) }));
            const fine = await settings(WS, await account(WS));
            const rows = json(await call(`/api/v1/feed-automation-status`)).data;
            const st = (id: string) => rows.find((r: any) => r.settings_id === id);
            expect(st(paused).state).toBe("paused");
            expect(st(broken).state).toBe("needs_attention");
            expect(st(full).state).toBe("daily_limit");
            expect(st(full).comments_today).toBe(3);
            expect(st(capped).state).toBe("account_limit");
            expect(st(capped).budget_remaining).toBe(0);
            expect(st(fine).state).toBe("running");
            expect(st(fine).budget_remaining).toBe(14);
            expect(rows.every((r: any) => ["eg-ws-b"].indexOf(r.workspace_id) === -1)).toBe(true);
        });

        it("yesterday's counter is not today's", async () => {
            const y = new Date(Date.now() - DAY);
            const sid = await settings(WS, await account(WS), { limit: 3, today: 3, lastRun: y });
            const rows = json(await call(`/api/v1/feed-automation-status`)).data;
            const r = rows.find((x: any) => x.settings_id === sid);
            expect(r.comments_today).toBe(0);
            expect(r.state).toBe("running");
        });
    });

    describe("campaign overview and stuck leads", () => {
        async function campaign(ws: string, over: any = {}) {
            const id = randomUUID();
            await execute(
                `INSERT INTO campaigns (id, workspace_id, name, status, lead_sheet_id, linkedin_account_ids, linkedin_account_id, working_hours, schedule_timezone, flow_settings, follow_up_messages, start_date, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UTC', ?, ?, ?, NOW(), NOW())`,
                [id, ws, over.name ?? "C", over.status ?? "active", over.sheet ?? null, JSON.stringify(over.accounts ?? []), (over.accounts ?? [])[0] ?? null, over.hours ?? null, over.flow ?? null, over.followUps ?? null, over.start ?? new Date(Date.now() - 30 * DAY)],
            );
            return id;
        }
        async function lead(ws: string, over: any) {
            await execute(
                `INSERT INTO leads (id, workspace_id, campaign_id, lead_sheet_id, profile_id, name, status, sent_date, accepted_date, updated_at, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
                [randomUUID(), ws, over.campaign ?? null, over.sheet ?? "sheet-x", randomUUID(), over.name ?? "Lead", over.status ?? "pending", over.sent ?? null, over.accepted ?? null, over.updated ?? new Date()],
            );
        }

        it("counts leads by status per campaign, adds today's sends and reason chips, and stays inside the workspace", async () => {
            const acc = await account(WS);
            const gone = await account(WS, { status: "disconnected" });
            const c1 = await campaign(WS, { name: "Healthy", accounts: [acc], flow: JSON.stringify([{ id: "follow_up", isActive: false }]) });
            const c2 = await campaign(WS, { name: "No sender", accounts: [] });
            const c3 = await campaign(WS, { name: "Dead account", accounts: [gone] });
            const c4 = await campaign(WS, { name: "Draft", status: "draft" });
            const c5 = await campaign(WS, { name: "No follow up", accounts: [acc], flow: JSON.stringify([{ id: "follow_up", isActive: true }]), followUps: "[]" });
            const other = await campaign(WS2, { name: "Foreign", accounts: [] });
            for (let i = 0; i < 3; i++) await lead(WS, { campaign: c1, status: "connection_sent", sent: new Date(Date.now() - 20 * DAY), sheet: `none-${c1}` });
            await lead(WS, { campaign: c1, status: "replied", sheet: `none-${c1}` });
            await lead(WS2, { campaign: other, status: "pending" });
            await execute(`INSERT INTO campaign_metrics (id, campaign_id, workspace_id, daily_metrics) VALUES (?, ?, ?, ?)`, [randomUUID(), c1, WS, JSON.stringify([{ date: new Date().toISOString().slice(0, 10), invites_sent: 9, messages_sent: 2 }])]);
            const rows = json(await call(`/api/v1/campaigns/overview`)).data;
            const by = (id: string) => rows.find((r: any) => r.id === id);
            expect(rows.find((r: any) => r.id === other)).toBeUndefined();
            expect(by(c1).lead_counts).toEqual({ total: 4, by_status: { connection_sent: 3, replied: 1 } });
            expect(by(c1).sent_today).toEqual({ invites: 9, messages: 2, inmails: 0 });
            expect(by(c1).invite_capacity_today).toBe(10);
            expect(by(c1).last_send_at).not.toBeNull();
            expect(by(c2).reasons.map((r: any) => r.code)).toContain("no_sender");
            expect(by(c3).reasons.map((r: any) => r.code)).toContain("account_disconnected");
            expect(by(c4).reasons).toEqual([]);
            expect(by(c5).reasons.map((r: any) => r.code)).toContain("no_follow_up");
            expect(by(c1).senders[0].name).toBe("Sender");
        });

        it("lists stuck leads by rule, and answers 404 for a missing or foreign campaign", async () => {
            const acc = await account(WS);
            const c = await campaign(WS, { accounts: [acc] });
            const cB = await campaign(WS2);
            await lead(WS, { campaign: c, status: "connection_sent", sent: new Date(Date.now() - 20 * DAY), sheet: `s1-${c}`, name: "Old invite" });
            await lead(WS, { campaign: c, status: "connection_sent", sent: new Date(Date.now() - 2 * DAY), sheet: `s1-${c}`, name: "Fresh invite" });
            await lead(WS, { campaign: c, status: "failed", sheet: `s1-${c}`, name: "Broken" });
            await lead(WS, { campaign: c, status: "accepted", accepted: new Date(Date.now() - 5 * DAY), sheet: `s1-${c}`, name: "Silent" });
            const data = json(await call(`/api/v1/campaigns/${c}/stuck`)).data;
            expect(Object.fromEntries(data.groups.map((g: any) => [g.code, g.count]))).toEqual({ invite_waiting: 1, accepted_no_message: 1, failed: 1 });
            expect(data.total).toBe(3);
            expect(data.groups.find((g: any) => g.code === "invite_waiting").samples[0].name).toBe("Old invite");
            const foreign = await call(`/api/v1/campaigns/${cB}/stuck`);
            const missing = await call(`/api/v1/campaigns/${randomUUID()}/stuck`);
            expect(foreign.statusCode).toBe(404);
            expect(foreign.body).toBe(missing.body);
        });
    });
});
