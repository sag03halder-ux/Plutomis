/**
 * Career "Send this note": ONE connection note to ONE person, from the person's own LinkedIn account, through the real route and a real database. The LinkedIn
 * invite is a recorder (no network, no real account). Checks: exactly the saved draft is sent, once; the account's daily connection budget and the shared
 * per-account call cap are respected; a double click or a second request cannot send twice; LinkedIn refusing gives the person back as "to contact"; private
 * to the person; a viewer cannot; an ended Career trial or plan (read only) cannot. Skipped unless SUITE_PLANS_TEST_DATABASE_URL points at a throwaway MariaDB
 * 10.11 with the schema and migrations applied. It deletes the rows of its own test workspaces.
 */
import assert from "node:assert/strict";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, it, vi } from "vitest";

const URL_ = process.env.SUITE_PLANS_TEST_DATABASE_URL;
const WS = "ws-cs-a", WS_RO = "ws-cs-ro";
const U1 = "u-cs-1", U2 = "u-cs-2";
const ORG_RO = "org-cs-ro";

vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-ws"] ?? WS), role: request.headers["x-test-role"] ?? "owner" };
    },
}));

describe.skipIf(!URL_)("Career: send one note", () => {
    let execute: any, query: any, queryOne: any, closePool: any, f: any, grants: any, dm: any;
    const invites: any[] = [];
    let answer: () => Promise<any> = async () => ({ ok: true, data: { invitation_id: "inv-1" } });
    const B = "/api/v1/career";
    const as = (ws = WS, user = U1, role = "owner") => ({ "x-ws": ws, "x-user": user, "x-test-role": role });
    const send = (id: string, h = as()) => f.inject({ method: "POST", url: `${B}/contacts/${id}/send-note`, headers: h, payload: {} });
    const NOTE = "Hi Alex, I applied for the Senior Product Designer role and would love 10 minutes.";
    let n = 0;
    async function contact(o: { ws?: string; user?: string; note?: string | null; status?: string } = {}) {
        const ws = o.ws ?? WS, user = o.user ?? U1, appId = `cs-app-${++n}`, id = `cs-con-${n}`;
        await execute("INSERT INTO career_applications (id, workspace_id, user_id, title, company_name) VALUES (?, ?, ?, 'Senior Product Designer', 'Northwind')", [appId, ws, user]);
        await execute(
            "INSERT INTO career_contacts (id, workspace_id, user_id, application_id, role, name, headline, profile_url, provider_id, status, note_draft) VALUES (?, ?, ?, ?, 'hiring_manager', 'Alex Kim', 'Head of Design', 'https://www.linkedin.com/in/alex', ?, ?, ?)",
            [id, ws, user, appId, `ACo-alex-${n}`, o.status ?? "to_contact", o.note === null ? null : JSON.stringify({ note: o.note ?? NOTE, message: "Longer message" })],
        );
        return { id, appId, provider: `ACo-alex-${n}` };
    }
    const status = async (id: string) => (await queryOne("SELECT status FROM career_contacts WHERE id = ?", [id])).status;
    const cleanup = async () => {
        for (const t of ["career_contacts", "career_application_events", "career_applications"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [WS, WS_RO]);
        await execute("DELETE FROM linkedin_accounts WHERE workspace_id IN (?, ?)", [WS, WS_RO]);
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-cs-%'");
        await execute("DELETE FROM suite_subscriptions WHERE scope_id = ?", [ORG_RO]);
        await execute("DELETE FROM workspaces WHERE id = ?", [WS_RO]);
        await execute("DELETE FROM organizations WHERE id = ?", [ORG_RO]);
    };
    const account = (ws: string, user: string, id: string) => execute("INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'active', NOW())", [id, ws, `uni-${id}`, `ACo-${id}`, user, "Ana"]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.CAREERS_SUITE = `${WS}`;
        delete process.env.SUITE_PLANS;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        grants = await import("../services/suite-plans/grants.js");
        dm = await import("../lib/daily-metrics.js");
        const routes = (await import("../routes/career/index.js")).default;
        f = Fastify();
        f.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-user"] ?? U1) }; });
        await f.register(routes, { llm: async () => ({}), sendInvite: async (p: any) => { invites.push(p); return answer(); } });
        await cleanup();
        await account(WS, U1, "cs-1");
    }, 120_000);
    afterAll(async () => {
        if (!execute) return;
        await cleanup();
        await closePool?.();
    }, 60_000);
    beforeEach(async () => {
        invites.length = 0;
        answer = async () => ({ ok: true, data: { invitation_id: "inv-1" } });
        (await import("../routes/career/index.js")).linkedinBurst.reset();
        await execute("UPDATE linkedin_accounts SET daily_metrics = NULL WHERE id = 'cs-1'");
        await execute("DELETE FROM linkedin_api_usage WHERE account_id LIKE 'uni-cs-%'");
    });

    it("sends exactly the saved note, once, from the person's own account, and counts it", async () => {
        const c = await contact();
        const r = await send(c.id);
        assert.equal(r.statusCode, 200, r.body);
        assert.equal(r.json().data.sent, true);
        assert.equal(r.json().data.contact.status, "contacted");
        assert.equal(invites.length, 1);
        assert.deepEqual(invites[0], { profile_id: c.provider, account_id: "uni-cs-1", message: NOTE });
        assert.equal(await status(c.id), "contacted");
        const events = (await query("SELECT body FROM career_application_events WHERE application_id = ? AND kind = 'contact'", [c.appId])) as any[];
        assert.deepEqual(events.map((e) => e.body), ["Sent a connection note to Alex Kim"]);
        const acc = await queryOne("SELECT daily_metrics FROM linkedin_accounts WHERE id = 'cs-1'");
        assert.equal(dm.getDailyMetric(acc.daily_metrics, "connections_sent"), 1, "a campaign on the same account sees this send");
        assert.equal(Number((await queryOne("SELECT calls FROM linkedin_api_usage WHERE account_id = 'uni-cs-1'")).calls), 1, "one call of the shared per-account cap");
    });
    it("one note per person: a second request, and two at the same moment, send once", async () => {
        const c = await contact();
        assert.equal((await send(c.id)).statusCode, 200);
        const again = await send(c.id);
        assert.equal(again.statusCode, 409);
        assert.equal(again.json().error.code, "already_contacted");
        assert.equal(invites.length, 1);
        const d = await contact();
        const [x, y] = await Promise.all([send(d.id), send(d.id)]);
        assert.deepEqual([x.statusCode, y.statusCode].sort(), [200, 409]);
        assert.equal(invites.length, 2, "one for the first person, one for the second: never two for one person");
    });
    it("sends only the saved draft: the request cannot bring other text, and without a draft there is nothing to send", async () => {
        const c = await contact();
        const r = await f.inject({ method: "POST", url: `${B}/contacts/${c.id}/send-note`, headers: as(), payload: { text: "buy my thing", note: "buy my thing" } });
        assert.equal(r.statusCode, 200);
        assert.equal(invites[0].message, NOTE);
        const none = await contact({ note: null });
        const r2 = await send(none.id);
        assert.equal(r2.statusCode, 400);
        assert.equal(invites.length, 1);
        assert.equal(await status(none.id), "to_contact");
    });
    it("runs the message checks: a note over LinkedIn's 300 characters or with a stray variable is refused, nothing sent", async () => {
        const long = await contact({ note: "x".repeat(301) });
        assert.equal((await send(long.id)).statusCode, 400);
        const stray = await contact({ note: "Hi {{not a real variable}}, I applied." });
        const r = await send(stray.id);
        assert.equal(r.statusCode, 400);
        assert.equal(invites.length, 0);
        assert.equal(await status(stray.id), "to_contact");
    });
    it("is private to the person and needs write access", async () => {
        const c = await contact();
        assert.equal((await send(c.id, as(WS, U2))).statusCode, 404, "another person in the same workspace");
        assert.equal((await send(c.id, as("ws-other", U1))).statusCode, 404, "another workspace");
        assert.equal((await send(c.id, as(WS, U1, "viewer"))).statusCode, 403);
        assert.equal((await send("nope")).statusCode, 404);
        assert.equal(invites.length, 0);
        assert.equal(await status(c.id), "to_contact");
    });
    it("needs the person's OWN connected LinkedIn account: nobody else's is ever used", async () => {
        await account(WS, U2, "cs-2-noaccount-yet").catch(() => {});
        await execute("DELETE FROM linkedin_accounts WHERE id = 'cs-2-noaccount-yet'");
        const c = await contact({ user: U2 });
        const r = await send(c.id, as(WS, U2));
        assert.equal(r.statusCode, 409);
        assert.equal(r.json().error.code, "no_linkedin_account");
        assert.equal(invites.length, 0);
        assert.equal(await status(c.id), "to_contact");
    });
    it("respects the account's daily connection budget: at the limit nothing is claimed or sent", async () => {
        const row = await queryOne("SELECT * FROM linkedin_accounts WHERE id = 'cs-1'");
        const limit = dm.effectiveDaily(row, "connection");
        await execute("UPDATE linkedin_accounts SET daily_metrics = ? WHERE id = 'cs-1'", [JSON.stringify({ [dm.todayUtc()]: { connections_sent: limit } })]);
        const c = await contact();
        const r = await send(c.id);
        assert.equal(r.statusCode, 429);
        assert.equal(r.json().error.code, "daily_limit");
        assert.equal(invites.length, 0);
        assert.equal(await status(c.id), "to_contact");
        await execute("UPDATE linkedin_accounts SET daily_metrics = ? WHERE id = 'cs-1'", [JSON.stringify({ [dm.todayUtc()]: { connections_sent: limit - 1 } })]);
        assert.equal((await send(c.id)).statusCode, 200, "one below the limit still goes");
    });
    it("respects the shared per-account LinkedIn call cap", async () => {
        const { accountCallCap } = await import("../services/daily-leads/daily-leads.service.js");
        await execute("INSERT INTO linkedin_api_usage (account_id, usage_date, calls) VALUES ('uni-cs-1', ?, ?)", [dm.todayUtc(), accountCallCap()]);
        const c = await contact();
        const r = await send(c.id);
        assert.equal(r.statusCode, 429);
        assert.equal(r.json().error.code, "linkedin_budget");
        assert.equal(invites.length, 0);
        assert.equal(await status(c.id), "to_contact");
    });
    it("when LinkedIn does not take the note the person is given back to contact, with a plain reason; an invitation already out stays contacted", async () => {
        answer = async () => ({ ok: false, status: 422, body: { type: "errors/already_connected" } });
        const a = await contact();
        const ra = await send(a.id);
        assert.deepEqual([ra.statusCode, ra.json().error.code], [409, "already_connected"]);
        assert.equal(await status(a.id), "to_contact");
        answer = async () => ({ ok: false, status: 429, body: {} });
        const b = await contact();
        assert.equal((await send(b.id)).statusCode, 429);
        assert.equal(await status(b.id), "to_contact");
        answer = async () => { throw new Error("socket hang up"); };
        const c = await contact();
        const rc = await send(c.id);
        assert.deepEqual([rc.statusCode, rc.json().error.code], [503, "linkedin_error"]);
        assert.equal(await status(c.id), "to_contact");
        answer = async () => ({ ok: false, status: 500, body: { secret: "do not leak" } });
        const d = await contact();
        const rd = await send(d.id);
        assert.equal(rd.statusCode, 503);
        assert.ok(!JSON.stringify(rd.json()).includes("do not leak"));
        assert.equal(await status(d.id), "to_contact");
        answer = async () => ({ ok: false, status: 422, body: { type: "errors/already_invited_recently" } });
        const e = await contact();
        const re = await send(e.id);
        assert.deepEqual([re.statusCode, re.json().error.code], [409, "already_invited"]);
        assert.equal(await status(e.id), "contacted");
        const acc = await queryOne("SELECT daily_metrics FROM linkedin_accounts WHERE id = 'cs-1'");
        assert.equal(dm.getDailyMetric(acc.daily_metrics, "connections_sent"), 0, "nothing was sent, so nothing is counted");
    });
    it("a person already marked as contacted, replied or not now cannot be sent a note", async () => {
        for (const st of ["contacted", "replied", "not_now"]) {
            const c = await contact({ status: st });
            const r = await send(c.id);
            assert.deepEqual([r.statusCode, r.json().error.code], [409, "already_contacted"], st);
        }
        assert.equal(invites.length, 0);
    });
    it("a Career plan that has ended is read only: no send (402), a running trial sends", async () => {
        await execute("INSERT INTO organizations (id, name, slug, createdAt, owner_user_id, billing_owner_user_id) VALUES (?, 'Org cs', 'org-cs-ro', NOW(3), ?, ?)", [ORG_RO, U1, U1]);
        await execute("INSERT INTO workspaces (id, name, owner_user_id, organization_id) VALUES (?, 'WS ro', ?, ?)", [WS_RO, U1, ORG_RO]);
        await account(WS_RO, U1, "cs-ro");
        await execute("INSERT INTO suite_subscriptions (id, scope_type, scope_id, suite, kind, plan_key, status, provider, seats, billing_user_id, trial_started_at, trial_ends_at) VALUES ('cs-sub-1', 'org', ?, 'career', 'standalone', 'career_seeker', 'trialing', 'trial', 1, ?, DATE_SUB(NOW(), INTERVAL 9 DAY), DATE_SUB(NOW(), INTERVAL 2 DAY))", [ORG_RO, U1]);
        const saved = { SUITE_PLANS: process.env.SUITE_PLANS, CAREERS_SUITE: process.env.CAREERS_SUITE };
        process.env.SUITE_PLANS = "all";
        process.env.CAREERS_SUITE = "";
        try {
            await grants.refreshSuiteGrants();
            const c = await contact({ ws: WS_RO });
            const r = await send(c.id, as(WS_RO));
            assert.equal(r.statusCode, 402);
            assert.equal(r.json().error.code, "suite_read_only");
            assert.equal(invites.length, 0);
            assert.equal(await status(c.id), "to_contact");
            await execute("UPDATE suite_subscriptions SET trial_ends_at = DATE_ADD(NOW(), INTERVAL 3 DAY) WHERE id = 'cs-sub-1'");
            await grants.refreshSuiteGrants();
            assert.equal((await send(c.id, as(WS_RO))).statusCode, 200);
            assert.equal(invites.length, 1);
        } finally {
            if (saved.SUITE_PLANS === undefined) delete process.env.SUITE_PLANS; else process.env.SUITE_PLANS = saved.SUITE_PLANS;
            process.env.CAREERS_SUITE = saved.CAREERS_SUITE ?? "";
        }
    });
});
