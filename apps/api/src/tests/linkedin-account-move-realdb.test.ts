/**
 * Moving a LinkedIn account to another workspace, against a REAL MariaDB.
 *
 * Skipped unless MOVE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and all migrations applied (see CLAUDE.md
 * "Dev stack and testing"). Real route, real library, real SQL; only Unipile is mocked (it is never called by a move). No real names or emails.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";

const URL_ = process.env.MOVE_TEST_DATABASE_URL;
const TAG = randomUUID().slice(0, 8);
const WA = randomUUID(), WB = randomUUID(), WC = randomUUID();
const U = `mv-u-${TAG}`, V = `mv-v-${TAG}`;
const PROV_A = `ACoAAmove-a-${TAG}`, PROV_B = `ACoAAmove-b-${TAG}`;

vi.mock("../lib/unipile.js", async (orig) => ({
    ...(await orig<any>()),
    unipileFetch: vi.fn(),
    getUnipileConfig: () => ({ apiKey: "k", apiUrl: "https://unipile.test" }),
    applyUnipileAuthDomain: (u: string) => u,
}));

describe.skipIf(!URL_)("moving a LinkedIn account to another workspace (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let app: any;
    let mv: typeof import("../lib/linkedin-account-move.js");
    const uid = () => randomUUID();
    const WS = [WA, WB, WC];

    type Seed = Awaited<ReturnType<typeof seed>>;
    let s: Seed;

    async function wipe() {
        const tables = new Set<string>([...mv.CARRIED_TABLES.map((t) => t.table), ...mv.BLOCKING_TABLES.map((t) => t.table), ...mv.STAYS_BEHIND.map((t) => t.table), "leads", "campaigns", "lead_sheets", "linkedin_accounts", "contact_suppressions", "bot_configs"]);
        for (const t of tables) await execute(`DELETE FROM \`${t}\` WHERE workspace_id IN (?, ?, ?)`, WS).catch(() => undefined);
        await execute("DELETE FROM linkedin_account_aliases WHERE account_row_id IN (SELECT id FROM linkedin_accounts WHERE workspace_id IN (?, ?, ?))", WS).catch(() => undefined);
        await execute("DELETE FROM workspaces WHERE id IN (?, ?, ?)", WS);
        await execute("DELETE FROM linkedin_identity_claims WHERE provider_id IN (?, ?)", [PROV_A, PROV_B]).catch(() => undefined);
    }

    async function account(ws: string, user: string, provider: string, name: string, removedAt: string | null = null) {
        const id = uid();
        await execute(
            `INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, removed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`,
            [id, ws, removedAt ? "" : `uni-${id.slice(0, 8)}`, provider, user, name, removedAt ? "removed" : "active", removedAt],
        );
        return id;
    }
    const campaign = async (ws: string, name: string, single: string | null, list: string[] | null, over: Record<string, any> = {}) => {
        const id = uid();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, linkedin_account_id, linkedin_account_ids, lead_sheet_id, email_account_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'active')`, [id, ws, name, single, JSON.stringify(list ?? []), over.sheet ?? null, over.email ?? null]);
        return id;
    };
    const sheet = async (ws: string, name: string, single: string | null, list: string[] | null) => {
        const id = uid();
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, linkedin_account_id, linkedin_account_ids) VALUES (?, ?, ?, ?, ?)`, [id, ws, name, single, JSON.stringify(list ?? [])]);
        return id;
    };
    const lead = async (ws: string, sheetId: string, o: { campaign?: string | null; assigned?: string | null; person?: string | null } = {}) => {
        const id = uid();
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, campaign_id, profile_id, name, status, assigned_account_id, person_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Pat Lead', 'new', ?, ?, NOW(3), NOW(3))`, [id, ws, sheetId, o.campaign ?? null, `prof-${id.slice(0, 10)}`, o.assigned ?? null, o.person ?? null]);
        return id;
    };

    /** Account A of user U in WA, with everything that can belong to it; and a second account B that must stay untouched. */
    async function seed() {
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'Move A', ?), (?, 'Move B', ?), (?, 'Move C', ?)`, [WA, U, WB, U, WC, V]);
        const A = await account(WA, U, PROV_A, "Account A");
        const B = await account(WA, U, PROV_B, "Account B");
        const C1 = await campaign(WA, "single column", A, null);
        const C2 = await campaign(WA, "json list only", null, [A]);
        const C3 = await campaign(WA, "other account", B, [B]);
        const S1 = await sheet(WA, "list one", A, null);
        const S2 = await sheet(WA, "list json", null, [A]);
        const S3 = await sheet(WA, "other list", B, [B]);
        const lc1 = await lead(WA, S1, { campaign: C1, assigned: A, person: "person-1" });
        const lc2 = await lead(WA, S1, { campaign: C1, assigned: A });
        const lc3 = await lead(WA, S2, { campaign: C2, assigned: A });
        const lAssigned = await lead(WA, `no-such-list-${TAG}`, { assigned: A });
        const lSheet1 = await lead(WA, S2);
        const lSheet2 = await lead(WA, S2);
        const lOther = await lead(WA, S3, { campaign: C3, assigned: B });
        // settings, posts, activity
        const FSA = uid(), FSB = uid();
        await execute(`INSERT INTO feed_automation_settings (id, workspace_id, linkedin_account_id) VALUES (?, ?, ?), (?, ?, ?)`, [FSA, WA, A, FSB, WA, B]);
        await execute(`INSERT INTO feed_activity (id, workspace_id, settings_id, linkedin_account_id, occurred_at, last_seen_at, outcome) VALUES (?, ?, ?, ?, NOW(3), NOW(3), 'liked'), (?, ?, ?, ?, NOW(3), NOW(3), 'liked')`, [uid(), WA, FSA, A, uid(), WA, FSB, B]);
        for (const acc of [A, A, B]) await execute(`INSERT INTO scheduled_posts (id, workspace_id, linkedin_account_id, user_id, text) VALUES (?, ?, ?, ?, 'post text')`, [uid(), WA, acc, U]);
        for (const acc of [A, B]) await execute(`INSERT INTO generated_posts (id, workspace_id, linkedin_account_id, content) VALUES (?, ?, ?, 'generated text')`, [uid(), WA, acc]);
        // bot and reply state
        await execute(`INSERT INTO bot_account_switches (workspace_id, account_ref, paused, suggest_only, suggest_reason) VALUES (?, ?, 1, 1, 'restriction'), (?, ?, 0, 0, NULL)`, [WA, A, WA, B]);
        await execute(`INSERT INTO bot_counters_daily (workspace_id, day, kind, scope_key, n) VALUES (?, UTC_DATE(), 'auto_send', ?, 7), (?, UTC_DATE(), 'auto_send', ?, 2)`, [WA, `a:${A}`, WA, `a:${B}`]);
        await execute(`INSERT INTO outbound_message_log (id, workspace_id, origin, account_ref, lead_id) VALUES (?, ?, 'bot', ?, ?), (?, ?, 'bot', ?, ?)`, [uid(), WA, A, lc1, uid(), WA, B, lOther]);
        await execute(`INSERT INTO pending_ai_replies (id, lead_id, campaign_id, chat_id, account_id, message, created_at, workspace_id) VALUES (?, ?, ?, 'chat-1', ?, 'hello', NOW(3), ?), (?, ?, ?, 'chat-2', ?, 'hello', NOW(3), ?)`, [uid(), lc1, C1, A, WA, uid(), lOther, C3, B, WA]);
        await execute(`INSERT INTO lead_scores (id, workspace_id, lead_id) VALUES (?, ?, ?), (?, ?, ?)`, [uid(), WA, lc1, uid(), WA, lOther]);
        await execute(`INSERT INTO lead_stage_events (workspace_id, lead_id, campaign_id, stage, occurred_at, source, idempotency_key) VALUES (?, ?, ?, 'sent', NOW(3), 'test', ?), (?, ?, ?, 'sent', NOW(3), 'test', ?)`, [WA, lc1, C1, `k1-${TAG}`, WA, lOther, C3, `k2-${TAG}`]);
        await execute(`INSERT INTO search_index (workspace_id, entity_type, entity_id, title, title_norm) VALUES (?, 'lead', ?, 'Pat Lead', 'pat lead'), (?, 'campaign', ?, 'single column', 'single column'), (?, 'lead', ?, 'Pat Lead', 'pat lead')`, [WA, lc1, WA, C1, WA, lOther]);
        // a stop request for a lead that moves, and a meeting that stays
        await execute(`INSERT INTO contact_suppressions (id, workspace_id, key_kind, key_hash, lead_id, reason) VALUES (?, ?, 'lead_id', ?, ?, 'stop_request')`, [uid(), WA, (await import("../services/bot/suppression.service.js")).suppressionKeyHash(WA, "lead_id", lc1), lc1]);
        await execute(`INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, lead_id, attendee_name, attendee_timezone, starts_at, ends_at, idempotency_key, location_kind, ics_uid) VALUES (?, ?, 'mt-1', ?, ?, 'Pat', 'UTC', NOW(), DATE_ADD(NOW(), INTERVAL 1 HOUR), ?, 'video', ?)`, [uid(), WA, U, lc1, `idem-${TAG}`, `ics-${TAG}`]);
        return { A, B, C1, C2, C3, S1, S2, S3, lc1, lc2, lc3, lAssigned, lSheet1, lSheet2, lOther, FSA, FSB };
    }

    const move = (user: string, fromWs: string, body: Record<string, unknown>) => app.inject({ method: "POST", url: "/api/v1/linkedin-accounts/move", headers: { "x-test-user": user, "x-workspace-id": fromWs }, payload: body });

    /** rows per workspace for every table a move touches: equal before and after proves nothing was written. */
    async function snapshot(): Promise<Record<string, Record<string, number>>> {
        const tables = [...new Set([...mv.CARRIED_TABLES.map((t) => t.table), "leads", "campaigns", "lead_sheets", "linkedin_accounts", "contact_suppressions"])].sort();
        const out: Record<string, Record<string, number>> = {};
        for (const t of tables) {
            const rows = await query(`SELECT workspace_id AS w, COUNT(*) AS n FROM \`${t}\` WHERE workspace_id IN (?, ?, ?) GROUP BY workspace_id`, WS);
            out[t] = Object.fromEntries(rows.map((r: any) => [r.w, Number(r.n)]));
        }
        const person = await query("SELECT id, person_id, workspace_id, updated_at FROM leads WHERE workspace_id IN (?, ?, ?) ORDER BY id", WS);
        out.__leads = Object.fromEntries(person.map((r: any) => [r.id, r.person_id + "|" + r.workspace_id + "|" + new Date(r.updated_at).getTime()])) as any;
        return out;
    }
    const countIn = async (table: string, ws: string, where = "1=1", params: any[] = []) => Number((await queryOne(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE workspace_id = ? AND (${where})`, [ws, ...params])).n);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        mv = await import("../lib/linkedin-account-move.js");
        app = Fastify({ logger: false });
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ error: "unauthenticated" });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", null);
        await app.register((await import("../routes/linkedin-accounts/index.js")).default);
        await app.ready();
        await wipe();
    }, 120_000);
    afterAll(async () => {
        await wipe();
        await app?.close();
        await closePool?.();
    });
    beforeEach(async () => {
        await wipe();
        s = await seed();
    });

    describe("the preview", () => {
        it("says what would move and writes nothing", async () => {
            const before = await snapshot();
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB, dry_run: true });
            expect(res.statusCode).toBe(200);
            const body = res.json();
            expect(body).toMatchObject({ success: true, dryRun: true, canMove: true, blockers: [] });
            expect(body.willMove).toMatchObject({ campaigns: 2, leads: 6, leadSheets: 2, feedAutomationSettings: 1, scheduledPosts: 2, generatedPosts: 1, feedActivity: 1 });
            expect(body.staysBehind).toEqual({ bookings: 1 });
            expect(body.copied).toEqual({ suppressions: 1 });
            expect(await snapshot()).toEqual(before);
            expect((await queryOne("SELECT workspace_id AS w FROM linkedin_accounts WHERE id = ?", [s.A])).w).toBe(WA);
        });

        it("equals the real result, count for count", async () => {
            const preview = (await move(U, WA, { account_id: s.A, target_workspace_id: WB, dry_run: true })).json();
            const real = (await move(U, WA, { account_id: s.A, target_workspace_id: WB })).json();
            expect(real.success).toBe(true);
            expect(real.moved).toEqual(preview.willMove);
            expect(real.staysBehind).toEqual(preview.staysBehind);
            expect(real.copied).toEqual(preview.copied);
        });
    });

    describe("the move", () => {
        it("carries the campaigns (single column and JSON list), every kind of lead, the lists, this account's settings and posts", async () => {
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            expect(res.statusCode).toBe(200);
            const body = res.json();
            expect(body.account.workspace_id).toBe(WB);
            expect(body.moved).toMatchObject({ campaigns: 2, leads: 6, leadSheets: 2, feedAutomationSettings: 1, scheduledPosts: 2, generatedPosts: 1, feedActivity: 1 });
            const ws = async (table: string, id: string) => (await queryOne(`SELECT workspace_id AS w FROM \`${table}\` WHERE id = ?`, [id])).w;
            for (const c of [s.C1, s.C2]) expect(await ws("campaigns", c)).toBe(WB);
            for (const l of [s.lc1, s.lc2, s.lc3, s.lAssigned, s.lSheet1, s.lSheet2]) expect(await ws("leads", l)).toBe(WB);
            for (const l of [s.S1, s.S2]) expect(await ws("lead_sheets", l)).toBe(WB);
            expect(await ws("feed_automation_settings", s.FSA)).toBe(WB);
            // the other account and everything of it stays
            expect(await ws("campaigns", s.C3)).toBe(WA);
            expect(await ws("lead_sheets", s.S3)).toBe(WA);
            expect(await ws("leads", s.lOther)).toBe(WA);
            expect(await ws("feed_automation_settings", s.FSB)).toBe(WA);
            expect((await queryOne("SELECT workspace_id AS w FROM linkedin_accounts WHERE id = ?", [s.B])).w).toBe(WA);
            expect(await countIn("scheduled_posts", WA)).toBe(1);
            expect(await countIn("scheduled_posts", WB)).toBe(2);
            expect(await countIn("generated_posts", WA)).toBe(1);
        });

        it("carries the bot state, queued replies, history and search entries of what moves, and leaves the rest", async () => {
            await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            // the kill switch and the restriction flag arrive as they were
            const sw = await queryOne("SELECT paused, suggest_only FROM bot_account_switches WHERE workspace_id = ? AND account_ref = ?", [WB, s.A]);
            expect([Number(sw.paused), Number(sw.suggest_only)]).toEqual([1, 1]);
            expect((await queryOne("SELECT n FROM bot_counters_daily WHERE workspace_id = ? AND scope_key = ?", [WB, `a:${s.A}`])).n).toBe(7);
            expect(await countIn("outbound_message_log", WB)).toBe(1);
            expect(await countIn("outbound_message_log", WA)).toBe(1);
            expect(await countIn("pending_ai_replies", WB)).toBe(1);
            expect(await countIn("pending_ai_replies", WA)).toBe(1);
            expect(await countIn("lead_scores", WB)).toBe(1);
            expect(await countIn("lead_stage_events", WB)).toBe(1);
            expect(await countIn("lead_stage_events", WA)).toBe(1);
            expect(await countIn("search_index", WB)).toBe(2);
            expect(await countIn("search_index", WA)).toBe(1);
            // the meeting is the workspace's own record and stays
            expect(await countIn("bookings", WA)).toBe(1);
            expect(await countIn("bookings", WB)).toBe(0);
        });

        it("copies the stop request, keeps the old one, and unlinks the old workspace's contacts", async () => {
            await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            const { suppressionKeyHash } = await import("../services/bot/suppression.service.js");
            expect(await countIn("contact_suppressions", WA, "key_hash = ?", [suppressionKeyHash(WA, "lead_id", s.lc1)])).toBe(1);
            expect(await countIn("contact_suppressions", WB, "key_hash = ? AND lead_id = ?", [suppressionKeyHash(WB, "lead_id", s.lc1), s.lc1])).toBe(1);
            expect((await queryOne("SELECT person_id FROM leads WHERE id = ?", [s.lc1])).person_id).toBeNull();
        });

        it("leaves nothing in the old workspace that points at the account, and nothing in the new one that points at something left behind", async () => {
            await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            const A = s.A;
            const like = `%"${A}"%`;
            const stale: Record<string, number> = {
                leads: await countIn("leads", WA, "assigned_account_id = ?", [A]),
                campaigns: await countIn("campaigns", WA, "linkedin_account_id = ? OR linkedin_account_ids LIKE ?", [A, like]),
                lead_sheets: await countIn("lead_sheets", WA, "linkedin_account_id = ? OR linkedin_account_ids LIKE ?", [A, like]),
                feed_automation_settings: await countIn("feed_automation_settings", WA, "linkedin_account_id = ?", [A]),
                feed_activity: await countIn("feed_activity", WA, "linkedin_account_id = ?", [A]),
                scheduled_posts: await countIn("scheduled_posts", WA, "linkedin_account_id = ?", [A]),
                generated_posts: await countIn("generated_posts", WA, "linkedin_account_id = ?", [A]),
                bot_account_switches: await countIn("bot_account_switches", WA, "account_ref = ?", [A]),
                bot_counters_daily: await countIn("bot_counters_daily", WA, "scope_key = ?", [`a:${A}`]),
                outbound_message_log: await countIn("outbound_message_log", WA, "account_ref = ?", [A]),
                pending_ai_replies: await countIn("pending_ai_replies", WA, "account_id = ?", [A]),
            };
            expect(stale).toEqual(Object.fromEntries(Object.keys(stale).map((k) => [k, 0])));
            // new workspace: every lead's campaign and list, and every campaign's list, is in the new workspace too
            const orphanLeads = await query(
                `SELECT l.id FROM leads l WHERE l.workspace_id = ? AND ((l.campaign_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM campaigns c WHERE c.id = l.campaign_id AND c.workspace_id = ?)) OR (EXISTS (SELECT 1 FROM lead_sheets x WHERE x.id = l.lead_sheet_id) AND NOT EXISTS (SELECT 1 FROM lead_sheets x WHERE x.id = l.lead_sheet_id AND x.workspace_id = ?)))`,
                [WB, WB, WB],
            );
            expect(orphanLeads).toEqual([]);
            // old workspace: no staying lead points at a campaign or list that left
            const strays = await query(
                `SELECT l.id FROM leads l WHERE l.workspace_id = ? AND ((l.campaign_id IS NOT NULL AND EXISTS (SELECT 1 FROM campaigns c WHERE c.id = l.campaign_id AND c.workspace_id <> ?)) OR EXISTS (SELECT 1 FROM lead_sheets x WHERE x.id = l.lead_sheet_id AND x.workspace_id <> ?))`,
                [WA, WA, WA],
            );
            expect(strays).toEqual([]);
        });

        it("keeps whose account it is, and works there and back (A to B to A)", async () => {
            const there = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            expect(there.statusCode).toBe(200);
            expect((await queryOne("SELECT user_id FROM linkedin_accounts WHERE id = ?", [s.A])).user_id).toBe(U);
            const mid = await snapshot();
            expect(mid.campaigns[WB]).toBe(2);
            const back = await move(U, WB, { account_id: s.A, target_workspace_id: WA });
            expect(back.statusCode).toBe(200);
            expect(back.json().moved).toMatchObject({ campaigns: 2, leads: 6, leadSheets: 2, feedAutomationSettings: 1, scheduledPosts: 2 });
            const after = await snapshot();
            expect(after.campaigns).toEqual({ [WA]: 3 });
            expect(after.leads).toEqual({ [WA]: 7 });
            expect(after.lead_sheets).toEqual({ [WA]: 3 });
            expect((await queryOne("SELECT workspace_id AS w FROM linkedin_accounts WHERE id = ?", [s.A])).w).toBe(WA);
        });

        it("moves an account that has nothing attached, with zero counts", async () => {
            const lone = await account(WA, U, `ACoAAlone-${TAG}`, "Lone");
            const res = await move(U, WA, { account_id: lone, target_workspace_id: WB });
            expect(res.statusCode).toBe(200);
            expect(res.json().moved).toMatchObject({ campaigns: 0, leads: 0, leadSheets: 0, feedAutomationSettings: 0, scheduledPosts: 0 });
        });
    });

    describe("all or nothing", () => {
        it("a failure in the middle of the move leaves everything exactly as it was", async () => {
            const before = await snapshot();
            for (const stepName of ["carried:scheduled_posts", "leads", "campaigns", "lead_sheets", "suppressions", "account"]) {
                await expect(
                    mv.moveLinkedInAccount({ accountId: s.A, fromWorkspaceId: WA, toWorkspaceId: WB, dryRun: false, onStep: (n) => { if (n === stepName) throw new Error(`injected failure after ${n}`); } }),
                ).rejects.toThrow(/injected failure/);
                expect(await snapshot()).toEqual(before);
            }
            // and a real move still works afterwards: no lock or half state was left
            expect((await move(U, WA, { account_id: s.A, target_workspace_id: WB })).statusCode).toBe(200);
        });
    });

    describe("refusals, with nothing moved", () => {
        async function refused(res: any, status: number, code: string) {
            expect(res.statusCode).toBe(status);
            expect(res.json().success).toBe(false);
            expect(res.json().error.code).toBe(code);
            expect(res.json().error.message.length).toBeGreaterThan(10);
            expect(res.json().error.message).not.toMatch(/[—–]/);
        }

        it("the target already has this LinkedIn person connected", async () => {
            const there = await account(WB, U, PROV_A, "Same person, live");
            const before = await snapshot();
            const preview = (await move(U, WA, { account_id: s.A, target_workspace_id: WB, dry_run: true })).json();
            expect(preview.canMove).toBe(false);
            expect(preview.blockers[0]).toMatchObject({ code: "already_connected_in_target", items: [{ id: there }] });
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WB }), 409, "already_connected_in_target");
            expect(await snapshot()).toEqual(before);
        });

        it("the target has a removed row of the same person: refused, never merged", async () => {
            const there = await account(WB, U, PROV_A, "Same person, removed", "2026-11-01 00:00:00");
            const before = await snapshot();
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            await refused(res, 409, "removed_in_target");
            expect(res.json().blockers[0].items[0].id).toBe(there);
            expect(await snapshot()).toEqual(before);
        });

        it("a campaign or list that also uses another live account is listed, and nothing moves", async () => {
            await execute("UPDATE campaigns SET linkedin_account_ids = ? WHERE id = ?", [JSON.stringify([s.A, s.B]), s.C2]);
            await execute("UPDATE lead_sheets SET linkedin_account_id = ?, linkedin_account_ids = ? WHERE id = ?", [s.A, JSON.stringify([s.A, s.B]), s.S1]);
            const before = await snapshot();
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            await refused(res, 409, "shared_campaign");
            const blockers = res.json().blockers;
            expect(blockers.map((b: any) => b.code).sort()).toEqual(["shared_campaign", "shared_list"]);
            expect(blockers.find((b: any) => b.code === "shared_campaign").items[0]).toMatchObject({ id: s.C2, otherAccounts: [{ id: s.B, name: "Account B" }] });
            expect(blockers.find((b: any) => b.code === "shared_list").items[0].id).toBe(s.S1);
            expect(await snapshot()).toEqual(before);
        });

        it("a lead of a moving list that is assigned to another account blocks it", async () => {
            await execute("UPDATE leads SET assigned_account_id = ? WHERE id = ?", [s.B, s.lSheet1]);
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            await refused(res, 409, "leads_assigned_elsewhere");
        });

        it("records of other features that cannot move (an email sequence of a moving campaign) block it", async () => {
            const mailbox = uid();
            await execute("INSERT INTO email_campaigns (id, workspace_id, user_id, campaign_id, email_account_id, name) VALUES (?, ?, ?, ?, ?, 'seq')", [uid(), WA, U, s.C1, mailbox]);
            const before = await snapshot();
            const res = await move(U, WA, { account_id: s.A, target_workspace_id: WB });
            await refused(res, 409, "used_by_other_features");
            expect(res.json().blockers[0].items).toEqual([{ table: "email_campaigns", what: "email sequences of the moved campaigns", count: 1 }]);
            expect(await snapshot()).toEqual(before);
        });

        it("different organizations, and a paused bot that would wake up", async () => {
            await execute("UPDATE workspaces SET organization_id = ? WHERE id = ?", [uid(), WB]);
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WB }), 409, "different_organization");
            await execute("UPDATE workspaces SET organization_id = NULL WHERE id = ?", [WB]);
            await execute("UPDATE workspaces SET bot_paused = 1 WHERE id = ?", [WA]);
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WB }), 409, "bot_paused_in_source");
        });

        it("another user's workspace as the target, the same workspace, and a person who did not connect the account", async () => {
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WC }), 403, "target_workspace_denied");
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WA }), 400, "same_workspace");
            await execute("UPDATE linkedin_accounts SET user_id = ? WHERE id = ?", [V, s.A]);
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WB }), 403, "not_account_owner");
            await execute("UPDATE linkedin_accounts SET user_id = ? WHERE id = ?", [U, s.A]);
            await execute("INSERT INTO linkedin_identity_claims (id, provider_id, first_user_id) VALUES (?, ?, ?)", [uid(), PROV_A, V]);
            await refused(await move(U, WA, { account_id: s.A, target_workspace_id: WB }), 403, "linkedin_identity_claimed");
            expect((await queryOne("SELECT workspace_id AS w FROM linkedin_accounts WHERE id = ?", [s.A])).w).toBe(WA);
        });

        it("someone who cannot open the account's workspace gets not found", async () => {
            const res = await move(V, WA, { account_id: s.A, target_workspace_id: WC });
            expect(res.statusCode).toBe(403);
            const res2 = await move(V, WC, { account_id: s.A, target_workspace_id: WC });
            expect([403, 404]).toContain(res2.statusCode);
            expect((await queryOne("SELECT workspace_id AS w FROM linkedin_accounts WHERE id = ?", [s.A])).w).toBe(WA);
        });
    });

    describe("every table that points at a moved thing has a decision", () => {
        /** Tables with a workspace and a reference column that are handled by name elsewhere, with the reason. */
        const HANDLED_ELSEWHERE: Record<string, string> = {
            leads: "moved by the lead selectors in lib/linkedin-account-move.ts",
            campaigns: "moved by the campaign set",
            lead_sheets: "moved by the list set",
            contact_suppressions: "copied (its key hash contains the workspace id)",
            feed_training_posts: "the workspace's style library of other people's posts; account_id there is not a link to be followed",
            bot_configs: "carried by campaign_id (see CARRIED_TABLES)",
        };
        it("a new table with workspace_id and a lead, campaign, list or account column must be added to CARRIED_TABLES, BLOCKING_TABLES or STAYS_BEHIND", async () => {
            const rows = await query(
                `SELECT DISTINCT c.TABLE_NAME AS t FROM information_schema.COLUMNS c JOIN information_schema.COLUMNS w ON w.TABLE_SCHEMA = c.TABLE_SCHEMA AND w.TABLE_NAME = c.TABLE_NAME AND w.COLUMN_NAME = 'workspace_id'
                 JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME AND t.TABLE_TYPE = 'BASE TABLE'
                 WHERE c.TABLE_SCHEMA = DATABASE() AND c.COLUMN_NAME IN ('lead_id', 'campaign_id', 'lead_sheet_id', 'linkedin_account_id', 'account_ref', 'assigned_account_id')`,
            );
            const known = new Set<string>([...mv.CARRIED_TABLES.map((t) => t.table), ...mv.BLOCKING_TABLES.map((t) => t.table), ...mv.STAYS_BEHIND.map((t) => t.table), ...Object.keys(HANDLED_ELSEWHERE)]);
            const undecided = rows.map((r: any) => r.t).filter((t: string) => !known.has(t)).sort();
            expect(undecided).toEqual([]);
        });
    });
});
