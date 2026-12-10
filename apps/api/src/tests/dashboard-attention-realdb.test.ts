/**
 * Real-database check of the Today "Needs you" list.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (through 52).
 * Seeds two workspaces with the same kinds of trouble and checks: every number against what was seeded, that nothing crosses
 * workspaces (including a foreign workspace id passed as the caller's own), that an admin, a member and a viewer see what their
 * role allows, and that the rules (connection, campaign configuration, stalled, meetings) match the rows.
 * Never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Attention list on a real database", () => {
    let execute: any, closePool: any, getAttention: any, cache: any;
    const WS1 = "ws-att-1", WS2 = "ws-att-2";
    const admin1 = { workspaceId: WS1, userId: "u-att-admin", role: "admin" };
    const member1 = { workspaceId: WS1, userId: "u-att-member", role: "member" };
    const viewer1 = { workspaceId: WS1, userId: "u-att-viewer", role: "viewer" };
    const admin2 = { workspaceId: WS2, userId: "u-att-admin2", role: "admin" };
    const now = Date.now();
    const ago = (ms: number) => new Date(now - ms).toISOString().replace("T", " ").replace("Z", "");
    const DAY = 86_400_000;
    const id = (ws: number, kind: string, i: number) => `00000000-0000-4${ws}00-${kind}-${String(i).padStart(12, "0")}`;

    async function cleanup() {
        for (const t of ["bookings", "bot_drafts", "bot_handoffs", "leads", "campaigns", "linkedin_accounts", "lead_sheets", "workspace_members", "workspaces"]) {
            const col = t === "workspaces" ? "id" : "workspace_id";
            await execute(`DELETE FROM ${t} WHERE ${col} IN (?, ?)`, [WS1, WS2]);
        }
    }

    async function seed(ws: string, no: number, scale: number, owner: string) {
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [ws, ws, owner]);
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, 'sheet')`, [`att-sheet-${no}`, ws]);
        // accounts: one active (owned by the member in workspace 1), one disconnected owned by the admin, one disconnected owned by the member
        const acct = (key: string, user: string, status: string, name: string) =>
            execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, ?, ?, ?, ?, ?)`, [`att-acct-${key}-${no}`, ws, `ua-${key}-${no}`, `pr-${key}-${no}`, user, name, status]);
        await acct("ok", "u-att-member", "active", "Healthy account");
        await acct("bad-admin", owner, "disconnected", "Admin's account");
        await acct("bad-member", "u-att-member", "disconnected", "Member's account");
        // today's counters differ per workspace so a mix-up shows
        await execute(`UPDATE linkedin_accounts SET daily_metrics = ?, weekly_connection_limit = 140 WHERE id = ?`, [JSON.stringify({ [new Date().toISOString().slice(0, 10)]: { connections_sent: 5 * no, messages_sent: no } }), `att-acct-ok-${no}`]);
        // campaigns: healthy, no account, account disconnected, follow-up without message, no working day, draft with no account (must not count), stalled
        const camp = (key: string, status: string, accounts: string[], extra: Record<string, any> = {}) =>
            execute(
                `INSERT INTO campaigns (id, workspace_id, name, status, linkedin_account_ids, flow_settings, follow_up_messages, working_hours, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(3))`,
                [`att-camp-${key}-${no}`, ws, `Camp ${key}`, status, JSON.stringify(accounts), extra.flow ?? null, extra.followUps ?? null, extra.hours ?? null],
            );
        await camp("healthy", "active", [`att-acct-ok-${no}`]);
        await camp("noacct", "active", []);
        await camp("disc", "active", [`att-acct-bad-admin-${no}`]);
        await camp("followup", "active", [`att-acct-ok-${no}`], { flow: JSON.stringify([{ id: "follow_up", isActive: true }]), followUps: "[]" });
        await camp("nodays", "active", [`att-acct-ok-${no}`], { hours: JSON.stringify({ monday: { active: false }, tuesday: { active: false } }) });
        await camp("draft", "draft", []);
        await camp("stalled", "active", [`att-acct-ok-${no}`]);
        // leads: replies waiting (recent), an old reply (outside the window), pending leads for the stalled campaign (old), pending for healthy (fresh)
        const lead = (i: number, status: string, over: Record<string, any>) =>
            execute(
                `INSERT INTO leads (id, workspace_id, lead_sheet_id, campaign_id, profile_id, name, status, response_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [id(no, "9000", i), ws, `att-sheet-${no}`, over.campaign ?? null, `p-${no}-${i}`, `Lead ${i}`, status, over.response ?? null, over.created ?? ago(0)],
            );
        for (let i = 0; i < 3 * scale; i++) await lead(i, "replied", { campaign: `att-camp-healthy-${no}`, response: ago((i + 1) * 3_600_000) });
        await lead(1000, "replied", { campaign: `att-camp-healthy-${no}`, response: ago(45 * DAY) });
        for (let i = 0; i < 4; i++) await lead(2000 + i, "pending", { campaign: `att-camp-stalled-${no}`, created: ago(10 * DAY) });
        for (let i = 0; i < 2; i++) await lead(3000 + i, "pending", { campaign: `att-camp-healthy-${no}`, created: ago(1 * 3_600_000) });
        // bot queue
        for (let i = 0; i < 2 * scale; i++) await execute(`INSERT INTO bot_drafts (id, workspace_id, lead_id, status, draft_text, created_at) VALUES (?, ?, ?, 'pending', 'hi', ?)`, [id(no, "d000", i), ws, id(no, "9000", i), ago(DAY)]);
        await execute(`INSERT INTO bot_drafts (id, workspace_id, lead_id, status, draft_text) VALUES (?, ?, ?, 'approved', 'done')`, [id(no, "d000", 99), ws, id(no, "9000", 0)]);
        for (let i = 0; i < scale; i++) await execute(`INSERT INTO bot_handoffs (id, workspace_id, lead_id, reason, summary, status) VALUES (?, ?, ?, 'asked_for_human', 's', 'open')`, [id(no, "e000", i), ws, id(no, "9000", i)]);
        await execute(`INSERT INTO bot_handoffs (id, workspace_id, lead_id, reason, summary, status) VALUES (?, ?, ?, 'asked_for_human', 's', 'resolved')`, [id(no, "e000", 99), ws, id(no, "9000", 0)]);
        // meetings: hosted by the member (ended, no outcome) x2, by the admin (ended, no outcome) x1, held (outcome set), future, needs_attention by the admin
        const booking = (key: string, host: string, status: string, startsAgoMs: number, outcome = "none") =>
            execute(
                `INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, attendee_name, attendee_timezone, starts_at, ends_at, status, idempotency_key, location_kind, ics_uid, outcome)
         VALUES (?, ?, ?, ?, 'Guest', 'UTC', ?, ?, ?, ?, 'none', ?, ?)`,
                [id(no, "b000", Number(key)), ws, id(no, "c000", 1), host, ago(startsAgoMs), ago(startsAgoMs - 1_800_000), status, `idem-${no}-${key}`, `ics-${no}-${key}`, outcome],
            );
        await booking("1", "u-att-member", "confirmed", 2 * DAY);
        await booking("2", "u-att-member", "confirmed", 3 * DAY);
        await booking("3", owner, "confirmed", 4 * DAY);
        await booking("4", owner, "confirmed", 5 * DAY, "held");
        await booking("5", owner, "confirmed", -2 * DAY); // starts in the future
        await booking("6", owner, "needs_attention", 6 * DAY);
    }

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, closePool } = (await import("@plutomis/db")) as any);
        ({ getAttention, attentionCache: cache } = await import("../services/dashboard/attention.service.js"));
        await cleanup();
        await seed(WS1, 1, 4, "u-att-admin");
        await seed(WS2, 2, 9, "u-att-admin2");
    }, 60_000);

    afterAll(async () => {
        await cleanup();
        await closePool?.();
    });

    const byKind = (r: any, kind: string) => r.items.filter((i: any) => i.kind === kind);
    const one = (r: any, kind: string) => {
        const found = byKind(r, kind);
        assert.equal(found.length, 1, `expected one ${kind}, got ${found.length}`);
        return found[0];
    };

    it("an admin sees every kind of trouble in workspace 1, with the seeded counts", async () => {
        cache.clear();
        const r = await getAttention(admin1, { now });
        assert.deepEqual(r.failed, []);
        assert.equal(r.actionable, true);
        assert.equal(one(r, "replies_waiting").count, 12); // 3 * 4 recent replies; the 45 day old one is outside the window
        assert.equal(one(r, "drafts_pending").count, 8); // 2 * 4 pending; the approved one does not count
        assert.equal(one(r, "handoffs_open").count, 4); // the resolved one does not count
        assert.equal(one(r, "bookings_outcome").count, 3); // two of the member's and one of the admin's; held and future ones do not count
        assert.equal(one(r, "bookings_attention").count, 1);
        const conns = byKind(r, "connection_problem");
        assert.deepEqual(conns.map((c: any) => c.title).sort(), ["LinkedIn account \"Admin's account\" needs reconnecting", "LinkedIn account \"Member's account\" needs reconnecting"]);
        const stuck = byKind(r, "campaign_cannot_send").map((c: any) => c.title).sort();
        assert.deepEqual(stuck, ['"Camp disc" cannot send', '"Camp followup" cannot send', '"Camp noacct" cannot send', '"Camp nodays" cannot send']);
        const stalled = one(r, "campaign_stalled");
        assert.equal(stalled.count, 4);
        assert.match(stalled.title, /Camp stalled/);
    });

    it("every item links somewhere real and the order puts broken things first", async () => {
        cache.clear();
        const r = await getAttention(admin1, { now });
        for (const i of r.items) assert.match(i.action.href, /^\/[a-z]/, i.id);
        const kinds = r.items.map((i: any) => i.kind);
        assert.equal(kinds.indexOf("connection_problem"), 0);
        assert.ok(kinds.lastIndexOf("connection_problem") < kinds.indexOf("campaign_cannot_send"));
        assert.ok(kinds.lastIndexOf("campaign_cannot_send") < kinds.indexOf("handoffs_open"));
        assert.ok(kinds.indexOf("handoffs_open") < kinds.indexOf("replies_waiting"));
        assert.ok(kinds.indexOf("replies_waiting") < kinds.indexOf("drafts_pending"));
        const camp = byKind(r, "campaign_cannot_send")[0];
        assert.match(camp.action.href, /^\/campaigndetails\?id=att-camp-/);
    });

    it("a member sees workspace queues but only their own meetings and accounts", async () => {
        cache.clear();
        const r = await getAttention(member1, { now });
        assert.equal(one(r, "bookings_outcome").count, 2);
        assert.equal(byKind(r, "bookings_attention").length, 0); // the flagged meeting belongs to the admin
        assert.deepEqual(byKind(r, "connection_problem").map((c: any) => c.title), ["LinkedIn account \"Member's account\" needs reconnecting"]);
        assert.equal(one(r, "replies_waiting").count, 12);
        assert.equal(one(r, "drafts_pending").count, 8);
    });

    it("a viewer gets nothing to act on", async () => {
        cache.clear();
        const r = await getAttention(viewer1, { now });
        assert.deepEqual(r, { generated_at: r.generated_at, items: [], total: 0, failed: [], actionable: false });
    });

    it("workspace 2 sees only its own numbers, and workspace 1 is untouched by them", async () => {
        cache.clear();
        const r2 = await getAttention(admin2, { now });
        assert.equal(one(r2, "replies_waiting").count, 27);
        assert.equal(one(r2, "drafts_pending").count, 18);
        assert.equal(one(r2, "handoffs_open").count, 9);
        for (const i of r2.items) assert.ok(!JSON.stringify(i).includes("att-camp-healthy-1") && !i.id.endsWith("-1"), i.id);
        const r1 = await getAttention(admin1, { now });
        assert.equal(one(r1, "replies_waiting").count, 12);
    });

    it("a caller of workspace 2 asking with workspace 1's id as their own role gets workspace 1 only through the verified context, never the other", async () => {
        cache.clear();
        // The route passes request.workspace.id from the guard. A context for WS2 must not read WS1 rows even with a WS1 user id.
        const r = await getAttention({ workspaceId: WS2, userId: "u-att-member", role: "member" }, { now });
        assert.equal(one(r, "replies_waiting").count, 27);
        assert.ok(r.items.every((i: any) => !i.id.includes("-1") || i.id.includes("-2")));
    });

    it("capacity lists only the caller's workspace accounts with today's counts against the daily budget", async () => {
        const { getCapacity } = await import("../services/dashboard/capacity.service.js");
        const c1 = await getCapacity(WS1);
        assert.deepEqual(c1.accounts.map((a: any) => a.name).sort(), ["Admin's account", "Healthy account", "Member's account"]);
        const ok1 = c1.accounts.find((a: any) => a.name === "Healthy account");
        assert.deepEqual(ok1.channels[0], { key: "invites", label: "Invites", sent: 5, limit: 20 });
        assert.equal(ok1.channels[1].sent, 1);
        assert.equal(ok1.sending, true);
        assert.equal(c1.accounts.find((a: any) => a.name === "Admin's account").sending, false);
        const c2 = await getCapacity(WS2);
        assert.equal(c2.accounts.find((a: any) => a.name === "Healthy account").channels[0].sent, 10);
        assert.ok(c2.accounts.every((a: any) => a.id.endsWith("-2")));
    });

    it("the cache is per person and role: a member never gets an admin's list", async () => {
        cache.clear();
        const a = await getAttention(admin1, { now });
        const m = await getAttention(member1, { now });
        assert.notEqual(one(a, "bookings_outcome").count, one(m, "bookings_outcome").count);
        const again = await getAttention(member1, { now });
        assert.equal(one(again, "bookings_outcome").count, 2);
    });
});
