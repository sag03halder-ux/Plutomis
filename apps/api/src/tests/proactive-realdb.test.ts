/**
 * Real-database checks for the proactive Pluto (migration 71): preferences and alert settings, the setup score from real tables, briefings (idempotent per person
 * and period, the cron run twice, role and hidden-person filtering, the model step and its fallback, one bell notification), alerts with sample-size honesty and the
 * cooldown, the setup interview (resume, save, delete, proposals only, nothing applied), the launch plan through the real plan system (no start, no send), and tenancy.
 *
 * Skipped unless PROACTIVE_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations 1..71 applied (see the PR description).
 * It writes rows into workspaces pr-one and pr-two: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.PROACTIVE_TEST_DATABASE_URL;

describe.skipIf(!URL_)("the proactive Pluto on a real database", () => {
let execute: any, query: any, queryOne: any, closePool: any;
let db: any, prefs: any, setup: any, briefing: any, alerts: any, interview: any, launch: any, suite: any, plans: any, routes: any, attention: any, settingsSvc: any, common: any;

const WS1 = "pr-one", WS2 = "pr-two";
const log = { warn() {}, error() {}, info() {} };
const mk = (workspaceId: string, userId: string, role: string) => ({ workspaceId, userId, role, log });
const owner = mk(WS1, "u-owner", "owner");
const admin = mk(WS1, "u-admin", "admin");
const member = mk(WS1, "u-member", "member");
const member2 = mk(WS1, "u-member2", "member");
const viewer = mk(WS1, "u-viewer", "viewer");
const other = mk(WS2, "u-other", "owner");
const rejects = async (fn: () => Promise<any>, status: number, code?: string) => {
    try {
        await fn();
    } catch (e: any) {
        assert.equal(e.status, status, `status ${e.status} ${e.message}`);
        if (code) assert.equal(e.code, code);
        return e;
    }
    assert.fail("expected a rejection");
};
const uid = () => crypto.randomUUID();
const ago = (ms: number) => new Date(Date.now() - ms).toISOString().replace("T", " ").replace("Z", "");
const DAY = 86_400_000;
const count = async (sql: string, params: any[] = []) => Number((await queryOne(sql, params)).n);
const run = (name: string, args: any, ctx: any) => suite.executeSuiteTool(name, args, ctx);

async function wipe() {
    const cols = await query(`SELECT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'workspace_id'`);
    for (const { t } of cols) await execute(`DELETE FROM \`${t}\` WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
    await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS1, WS2]);
}

let accMember = "", accMember2 = "", accAdmin = "", sheet = "";
const lead = async (o: any) => {
    const id = uid();
    await execute(
        `INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, campaign_id, person_id, sent_date, first_message_date, first_response_date, response_date, accepted_date, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, o.ws ?? WS1, sheet, `p-${id}`, o.name ?? "Lead", o.status ?? "messaged", o.campaign ?? null, o.person ?? null, o.sent ?? null, o.msg ?? o.sent ?? null, o.reply ?? null, o.reply ?? null, o.accepted ?? o.sent ?? null, o.sent ?? ago(40 * DAY)],
    );
    return id;
};
const person = async (hidden = 0, name = "Person") => {
    const id = uid();
    await execute(`INSERT INTO people (id, workspace_id, full_name, hidden) VALUES (?, ?, ?, ?)`, [id, WS1, name, hidden]);
    return id;
};
/** A cohort of `n` people contacted `daysAgo` days ago of whom `replied` answered. */
async function cohort(n: number, replied: number, daysAgo: number, campaign: string | null = null) {
    for (let i = 0; i < n; i++) {
        const sent = ago(daysAgo * DAY + i * 1000);
        await lead({ sent, status: i < replied ? "replied" : "messaged", reply: i < replied ? ago((daysAgo - 1) * DAY) : null, campaign });
    }
}
const notificationsOf = (user: string, type: string) => count(`SELECT COUNT(*) AS n FROM notifications WHERE workspace_id = ? AND user_id = ? AND type = ?`, [WS1, user, type]);

// the launch and starter plans build a Daily ICP leads list (Pluto makes no keyword search sheet), which needs the feature switched on
const savedDaily = process.env.DAILY_LEADS_ENABLED;
beforeAll(async () => {
    process.env.DAILY_LEADS_ENABLED = "true";
    process.env.DATABASE_URL = URL_;
    ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
    await wipe();
    db = (await import("../services/business-profile/profile.service.js")).realDb;
    common = await import("../services/proactive/common.js");
    prefs = await import("../services/proactive/prefs.service.js");
    setup = await import("../services/proactive/setup.service.js");
    briefing = await import("../services/proactive/briefing.service.js");
    alerts = await import("../services/proactive/alerts.service.js");
    interview = await import("../services/proactive/interview.service.js");
    launch = await import("../services/proactive/launch.service.js");
    suite = await import("../services/agent/suite/index.js");
    plans = await import("../services/copilot/plans.service.js");
    routes = await import("../routes/copilot/index.js");
    attention = await import("../services/dashboard/attention.service.js");
    settingsSvc = await import("../services/copilot/settings.service.js");
    for (const [id, o] of [[WS1, "u-owner"], [WS2, "u-other"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, o]);
    for (const [ws, u, role] of [[WS1, "u-owner", "owner"], [WS1, "u-admin", "admin"], [WS1, "u-member", "member"], [WS1, "u-member2", "member"], [WS1, "u-viewer", "viewer"], [WS2, "u-other", "owner"]]) {
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
    }
    const acc = async (ws: string, user: string, name: string, status = "active") => {
        const id = uid();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, ws, `uni-${id}`, `prov-${id}`, user, name, status]);
        return id;
    };
    accMember = await acc(WS1, "u-member", "Maya Sender");
    accMember2 = await acc(WS1, "u-member2", "Noah Sender", "credentials");
    accAdmin = await acc(WS1, "u-admin", "Pia Admin");
    sheet = uid();
    await execute(`INSERT INTO lead_sheets (id, workspace_id, name) VALUES (?, ?, 'Sheet')`, [sheet, WS1]);
}, 120_000);
afterAll(async () => {
    if (savedDaily === undefined) delete process.env.DAILY_LEADS_ENABLED; else process.env.DAILY_LEADS_ENABLED = savedDaily;
    briefing?.setBriefingLlm?.(null);
    await wipe().catch(() => {});
    await closePool?.();
});

describe("migration 71", () => {
    it("created every table with workspace_id leading its key", async () => {
        for (const t of ["copilot_briefings", "copilot_user_prefs", "copilot_alert_settings", "copilot_alert_state", "copilot_setup_state", "copilot_interviews"]) {
            const k = await queryOne(`SELECT COLUMN_NAME AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = 'PRIMARY' AND SEQ_IN_INDEX = 1`, [t]);
            assert.equal(k.c, "workspace_id", t);
        }
        const u = await query(`SELECT COLUMN_NAME AS c FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'copilot_briefings' AND INDEX_NAME = 'copilot_briefings_period_uq' ORDER BY SEQ_IN_INDEX`);
        assert.deepEqual(u.map((x: any) => x.c), ["workspace_id", "user_id", "kind", "period_key"]);
    });
});

describe("preferences and alert settings", () => {
    it("no row means the defaults (briefings off until a person turns them on); saving validates every field and names the problem", async () => {
        const p = await prefs.loadPrefs(db, WS1, "u-member");
        assert.equal(p.exists, false);
        assert.equal(p.briefing_cadence, "off");
        const saved = await prefs.savePrefs(db, member, { briefing_cadence: "daily", briefing_hour: 7, tz: "Europe/Berlin", quiet_days: [0, 6], bell: true });
        assert.deepEqual([saved.briefing_cadence, saved.briefing_hour, saved.tz, saved.quiet_days], ["daily", 7, "Europe/Berlin", [0, 6]]);
        const e = await rejects(() => prefs.savePrefs(db, member, { briefing_hour: 30, tz: "Nowhere/Land" }), 400, "invalid_request");
        assert.deepEqual(e.violations.map((v: any) => v.field).sort(), ["briefing_hour", "tz"]);
        assert.equal((await prefs.loadPrefs(db, WS1, "u-member")).briefing_hour, 7, "a refused patch changes nothing");
        await rejects(() => prefs.savePrefs(db, viewer, { briefing_cadence: "daily" }), 403);
    });
    it("a person's preferences are their own: another member and another workspace see the defaults", async () => {
        assert.equal((await prefs.loadPrefs(db, WS1, "u-member2")).exists, false);
        assert.equal((await prefs.loadPrefs(db, WS2, "u-member")).exists, false);
    });
    it("alert settings: owners and admins only, every value inside the registry range, a stale revision is refused", async () => {
        await rejects(() => prefs.saveAlertConfig(db, member, { types: { reply_rate_drop: { enabled: false } } }), 403);
        const e = await rejects(() => prefs.saveAlertConfig(db, admin, { types: { reply_rate_drop: { min_drop_points: 80 } }, cooldown_hours: 1 }), 400);
        assert.equal(e.violations.length, 2);
        const saved = await prefs.saveAlertConfig(db, admin, { types: { reply_rate_drop: { min_drop_points: 8 }, opportunity: { enabled: false } }, cooldown_hours: 48 });
        assert.equal(saved.types.reply_rate_drop.min_drop_points, 8);
        assert.equal(saved.cooldown_hours, 48);
        assert.equal(saved.revision, 1);
        await rejects(() => prefs.saveAlertConfig(db, admin, { cooldown_hours: 24 }, 99), 409, "stale");
        const again = await prefs.saveAlertConfig(db, admin, { cooldown_hours: 72 }, 1);
        assert.equal(again.revision, 2);
        assert.equal((await prefs.loadAlertConfig(db, WS2)).exists, false, "another workspace has its own settings");
        await prefs.saveAlertConfig(db, admin, { types: { reply_rate_drop: { min_drop_points: 5 }, opportunity: { enabled: true } } });
    });
});

describe("the setup score from real tables", () => {
    const state = async (key: string) => (await setup.getSetupScore(db, WS1, { fresh: true })).items.find((i: any) => i.key === key).state;
    it("a workspace with only an unhealthy account is partial, and every item flips when its fact becomes true", async () => {
        const s0 = await setup.getSetupScore(db, WS1, { fresh: true });
        assert.equal(s0.items.find((i: any) => i.key === "linkedin_account").state, "done", "u-member's account is healthy");
        assert.equal(await state("business_profile"), "todo");
        await execute(`INSERT INTO business_profiles (workspace_id, what_we_do, what_we_sell, how_we_sell) VALUES (?, 'We help recruiting teams hire engineers', 'A hiring sprint service', 'Intro call then a pilot')`, [WS1]);
        assert.equal(await state("business_profile"), "partial", "company text but no segment with job titles");
        await execute(`INSERT INTO business_icp_segments (workspace_id, id, name, titles) VALUES (?, ?, 'Heads', ?)`, [WS1, uid(), JSON.stringify(["Head of Recruiting"])]);
        assert.equal(await state("business_profile"), "done");
        assert.equal(await state("sop"), "todo");
        const doc = uid();
        await execute(`INSERT INTO docs (id, workspace_id, title, content_json, content_md, content_hash, created_by, doc_role) VALUES (?, ?, 'SOP', '{}', 'x', 'h', 'u-owner', 'sop')`, [doc, WS1]);
        assert.equal(await state("sop"), "partial", "a role but no AI job");
        await execute(`INSERT INTO doc_ai_jobs (workspace_id, doc_id, job, set_by) VALUES (?, ?, 'copilot', 'u-owner')`, [WS1, doc]);
        assert.equal(await state("sop"), "done");
        assert.equal(await state("brain_check"), "todo");
        await execute(`INSERT INTO brain_check_runs (workspace_id, id, status) VALUES (?, ?, 'done')`, [WS1, uid()]);
        assert.equal(await state("brain_check"), "done");
        assert.equal(await state("reply_bot"), "todo");
        await execute(`INSERT INTO bot_configs (id, workspace_id, scope, scope_key, status, persona) VALUES (?, ?, 'workspace', 'workspace', 'draft', 'We reply politely')`, [uid(), WS1]);
        assert.equal(await state("reply_bot"), "partial", "configured but not published");
        await execute(`UPDATE bot_configs SET status = 'published' WHERE workspace_id = ?`, [WS1]);
        assert.equal(await state("reply_bot"), "done");
        assert.equal(await state("campaign"), "todo");
        const camp = uid();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, follow_up_messages, working_hours) VALUES (?, ?, 'C1', 'draft', '[]', NULL)`, [camp, WS1]);
        assert.equal(await state("campaign"), "partial");
        await execute(`UPDATE campaigns SET follow_up_messages = ?, working_hours = ? WHERE id = ?`, [JSON.stringify([{ message: "Hi", delay: 2 }]), JSON.stringify({ monday: { active: true, from: "09:00", to: "17:00" } }), camp]);
        assert.equal(await state("campaign"), "done");
        assert.equal(await state("team"), "done", "five members");
        assert.equal(await state("email_inbox"), "todo");
        assert.equal(await state("calendar"), "todo");
        assert.equal(await state("content_automation"), "todo");
        assert.equal(await state("booking"), "todo");
    });
    it("local calendar mode chosen on purpose counts (admins only), skipping hides a step for a week without raising the score, and the result is cached", async () => {
        await rejects(() => setup.chooseLocalCalendar(db, member, true), 403);
        const before = await setup.getSetupScore(db, WS1, { fresh: true });
        await setup.chooseLocalCalendar(db, admin, true);
        const after = await setup.getSetupScore(db, WS1);
        assert.equal(after.items.find((i: any) => i.key === "calendar").state, "done");
        assert.ok(after.score > before.score);
        const next = after.next;
        await setup.skipSetupItem(db, member, next, true);
        const skipped = await setup.getSetupScore(db, WS1);
        assert.notEqual(skipped.next, next);
        assert.equal(skipped.score, after.score, "skipping never raises the score");
        assert.equal(skipped.cached, true, "the facts came from the cache; the skip applied at once");
        await setup.skipSetupItem(db, member, next, false);
        assert.equal((await setup.getSetupScore(db, WS1)).next, next);
        await rejects(() => setup.skipSetupItem(db, member, "nope", true), 404);
        await rejects(() => setup.skipSetupItem(db, viewer, next, true), 403);
        assert.equal((await setup.getSetupScore(db, WS2, { fresh: true })).items.find((i: any) => i.key === "linkedin_account").state, "todo", "another workspace is scored on its own facts");
    });
});

describe("alerts and opportunities", () => {
    it("live rules: a broken account is shown only to its owner and to admins, with the same text and the link", async () => {
        const forMember2 = (await alerts.listAlerts(db, member2)).alerts.filter((a: any) => a.type === "sender_account_problem");
        assert.equal(forMember2.length, 1);
        assert.equal(forMember2[0].href, "/accounts");
        assert.equal((await alerts.listAlerts(db, member)).alerts.filter((a: any) => a.type === "sender_account_problem").length, 0, "another member's account is not theirs");
        assert.equal((await alerts.listAlerts(db, admin)).alerts.filter((a: any) => a.type === "sender_account_problem").length, 1);
        assert.deepEqual((await alerts.listAlerts(db, viewer)).alerts, []);
    });
    it("replies waiting too long: counted, hidden people left out for members, a threshold changes the answer", async () => {
        const visible = await person(0, "Visible");
        const hidden = await person(1, "Hidden");
        await lead({ status: "replied", reply: ago(2 * DAY), person: visible, sent: ago(5 * DAY) });
        await lead({ status: "replied", reply: ago(2 * DAY), person: hidden, sent: ago(5 * DAY) });
        await lead({ status: "replied", reply: ago(3_600_000), person: visible, sent: ago(5 * DAY) }); // an hour old: not long
        const forAdmin = (await alerts.listAlerts(db, admin)).alerts.find((a: any) => a.type === "replies_waiting_long");
        const forMember = (await alerts.listAlerts(db, member)).alerts.find((a: any) => a.type === "replies_waiting_long");
        assert.equal(forAdmin.evidence.value, 2);
        assert.equal(forMember.evidence.value, 1, "the hidden person's reply is not counted for a member");
        await prefs.saveAlertConfig(db, admin, { types: { replies_waiting_long: { after_hours: 168 } } });
        assert.equal((await alerts.listAlerts(db, admin)).alerts.find((a: any) => a.type === "replies_waiting_long"), undefined, "nothing has waited a week");
        await prefs.saveAlertConfig(db, admin, { types: { replies_waiting_long: { after_hours: 24, enabled: false } } });
        assert.equal((await alerts.listAlerts(db, admin)).alerts.find((a: any) => a.type === "replies_waiting_long"), undefined, "a switched off type never appears");
        await prefs.saveAlertConfig(db, admin, { types: { replies_waiting_long: { enabled: true } } });
    });
    it("meetings without an outcome: a member sees only the meetings they host", async () => {
        const mt = uid();
        await execute(`INSERT INTO meeting_types (id, workspace_id, name, slug, duration_min) VALUES (?, ?, 'Intro', 'intro', 30)`, [mt, WS1]);
        const b = async (host: string) => execute(
            `INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, attendee_name, attendee_timezone, starts_at, ends_at, status, idempotency_key, location_kind, ics_uid) VALUES (?, ?, ?, ?, 'Guest', 'UTC', ?, ?, 'confirmed', ?, 'meet', ?)`,
            [uid(), WS1, mt, host, ago(3 * DAY), ago(3 * DAY - 1_800_000), uid(), uid()],
        );
        await b("u-member");
        await b("u-member2");
        const find = async (ctx: any) => (await alerts.listAlerts(db, ctx)).alerts.find((a: any) => a.type === "meetings_need_outcome");
        assert.equal((await find(admin)).evidence.value, 2);
        assert.equal((await find(member)).evidence.value, 1);
        assert.equal((await find(member2)).evidence.value, 1);
        assert.equal((await find(viewer)), undefined);
    });
    it("reply rate: under 5 people there is no alert, 5 to 19 is directional, 20 or more is firm, and a steady rate is no alert", async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        const now = new Date();
        const heavy = async () => (await alerts.heavyAlerts({ db, workspaceId: WS1, audience: { userId: "system:copilot", role: "admin" }, config: await prefs.loadAlertConfig(db, WS1), now })).filter((a: any) => a.type === "reply_rate_drop");
        // windows end a week ago: current 8 to 21 days back, previous 22 to 35 days back
        await cohort(3, 0, 12);
        await cohort(30, 15, 28);
        assert.deepEqual(await heavy(), [], "3 people: counts only");
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        await cohort(10, 1, 12);
        await cohort(10, 5, 28);
        const dir = await heavy();
        assert.equal(dir.length, 1);
        assert.equal(dir[0].sample.directional, true);
        assert.match(dir[0].title, /directional/);
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        await cohort(40, 6, 12);
        await cohort(40, 14, 28);
        const firm = await heavy();
        assert.equal(firm.length, 1);
        assert.equal(firm[0].sample.directional, false);
        assert.deepEqual([firm[0].sample.num, firm[0].sample.den], [6, 40]);
        assert.match(firm[0].detail, /6 of 40/);
        assert.doesNotMatch(firm[0].detail, /\d{4}-\d{2}-\d{2}/, "days are written for people, not as ISO dates");
        assert.match(firm[0].detail, /14 of 40/);
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        await cohort(40, 13, 12);
        await cohort(40, 14, 28);
        assert.deepEqual(await heavy(), [], "a steady rate raises nothing");
    });
    it("a clearly better campaign is an opportunity only with enough people on both sides", async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        const good = uid(), rest = uid();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status) VALUES (?, ?, 'Great one', 'active'), (?, ?, 'The rest', 'active')`, [good, WS1, rest, WS1]);
        await cohort(60, 24, 14, good);
        await cohort(120, 12, 14, rest);
        const found = await alerts.heavyAlerts({ db, workspaceId: WS1, audience: { userId: "system:copilot", role: "admin" }, config: await prefs.loadAlertConfig(db, WS1), now: new Date() });
        const opp = found.filter((a: any) => a.type === "opportunity");
        assert.equal(opp.length, 1);
        assert.match(opp[0].title, /Great one/);
        assert.equal(opp[0].sample.directional, false);
        // a template used by the better campaign (and another used by the rest) is a hint about the wording
        const tGood = uid(), tRest = uid();
        await execute(`INSERT INTO message_templates (id, workspace_id, name, type, message) VALUES (?, ?, 'Warm opener', 'connection_request', 'Hi {{first_name}}'), (?, ?, 'Cold opener', 'connection_request', 'Hello')`, [tGood, WS1, tRest, WS1]);
        await execute(`INSERT INTO template_usage (id, workspace_id, template_id, campaign_id, step_key) VALUES (?, ?, ?, ?, 'connection'), (?, ?, ?, ?, 'connection')`, [uid(), WS1, tGood, good, uid(), WS1, tRest, rest]);
        const withTemplates = (await alerts.heavyAlerts({ db, workspaceId: WS1, audience: { userId: "system:copilot", role: "admin" }, config: await prefs.loadAlertConfig(db, WS1), now: new Date() })).filter((a: any) => a.type === "opportunity");
        assert.ok(withTemplates.some((a: any) => /template "Warm opener"/.test(a.title)), withTemplates.map((a: any) => a.title).join(" | "));
        assert.ok(!withTemplates.some((a: any) => /Cold opener/.test(a.title)));
        await execute(`DELETE FROM template_usage WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM message_templates WHERE workspace_id = ? AND id IN (?, ?)`, [WS1, tGood, tRest]);
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        await cohort(8, 6, 14, good); // 75% of 8 is luck
        await cohort(120, 12, 14, rest);
        const small = await alerts.heavyAlerts({ db, workspaceId: WS1, audience: { userId: "system:copilot", role: "admin" }, config: await prefs.loadAlertConfig(db, WS1), now: new Date() });
        assert.equal(small.filter((a: any) => a.type === "opportunity").length, 0);
        await execute(`DELETE FROM campaigns WHERE workspace_id = ? AND id IN (?, ?)`, [WS1, good, rest]);
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
    });
    it("interested leads with no meeting offered: a qualified reply with no booking and no offered time, hidden people left out for members; a booking or an offer clears it", async () => {
        const visible = await person(0, "Qualified Quinn");
        const hidden = await person(1, "Qualified Hidden");
        const a = await lead({ status: "replied", person: visible, sent: ago(9 * DAY), reply: ago(5 * DAY), name: "Quinn" });
        const b = await lead({ status: "replied", person: hidden, sent: ago(9 * DAY), reply: ago(5 * DAY), name: "Hidden" });
        for (const l of [a, b]) await execute(`INSERT INTO lead_stage_events (workspace_id, lead_id, stage, occurred_at, source, idempotency_key) VALUES (?, ?, 'qualified', ?, 'bot', ?)`, [WS1, l, ago(4 * DAY), uid()]);
        const find = async (ctx: any) => (await alerts.listAlerts(db, ctx)).alerts.find((x: any) => x.type === "interested_no_meeting");
        assert.equal((await find(admin)).evidence.value, 2);
        assert.equal((await find(member)).evidence.value, 1, "the hidden person is left out for a member");
        await execute(`INSERT INTO bot_scheduling_state (workspace_id, lead_id, phase) VALUES (?, ?, 'slot_offered')`, [WS1, a]);
        assert.equal((await find(admin)).evidence.value, 1, "an offered time is a meeting offered");
        const mt = uid();
        await execute(`INSERT INTO meeting_types (id, workspace_id, name, slug, duration_min) VALUES (?, ?, 'Q call', ?, 30)`, [mt, WS1, `q-${mt.slice(0, 6)}`]);
        await execute(`INSERT INTO bookings (id, workspace_id, meeting_type_id, host_user_id, lead_id, attendee_name, attendee_timezone, starts_at, ends_at, status, idempotency_key, location_kind, ics_uid, outcome) VALUES (?, ?, ?, 'u-admin', ?, 'G', 'UTC', ?, ?, 'confirmed', ?, 'meet', ?, 'held')`, [uid(), WS1, mt, b, ago(DAY), ago(DAY - 1_800_000), uid(), uid()]);
        assert.equal(await find(admin), undefined, "a booked meeting is too");
        await execute(`DELETE FROM lead_stage_events WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM bot_scheduling_state WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM bookings WHERE workspace_id = ? AND lead_id = ?`, [WS1, b]);
        await execute(`DELETE FROM meeting_types WHERE workspace_id = ? AND id = ?`, [WS1, mt]);
        await execute(`DELETE FROM leads WHERE workspace_id = ? AND id IN (?, ?)`, [WS1, a, b]);
    });
    it("a question many leads ask that no SOP answers comes from the Brain check's coverage gaps: admins only, and only from the minimum number of askers", async () => {
        const gap = (n: number, fp: string) => execute(`INSERT INTO brain_check_findings (workspace_id, id, fingerprint, check_id, area, severity, title, detail, status) VALUES (?, ?, ?, 'coverage.gap', 'coverage', 'medium', ?, ?, 'open')`, [WS1, uid(), fp, `Leads ask "Do you work with agencies" (${fp}) and no SOP answers it`, `Asked ${n} times in the last 90 days (3 in replies, 2 in meetings).`]);
        await gap(7, "gap-many");
        await gap(2, "gap-few");
        const forAdmin = (await alerts.listAlerts(db, admin)).alerts.filter((a: any) => a.type === "unanswered_question");
        assert.equal(forAdmin.length, 1, "the gap asked twice is under the minimum of 5");
        assert.equal(forAdmin[0].evidence.value, 7);
        assert.equal(forAdmin[0].kind, "opportunity");
        assert.equal((await alerts.listAlerts(db, member)).alerts.filter((a: any) => a.type === "unanswered_question").length, 0, "Brain check material is for admins");
        await prefs.saveAlertConfig(db, admin, { types: { unanswered_question: { min_asked: 8 } } });
        assert.equal((await alerts.listAlerts(db, admin)).alerts.filter((a: any) => a.type === "unanswered_question").length, 0, "a higher threshold hides it");
        await prefs.saveAlertConfig(db, admin, { types: { unanswered_question: { min_asked: 5 } } });
        await execute(`DELETE FROM brain_check_findings WHERE workspace_id = ?`, [WS1]);
    });
    it("the sweep rings the bell once per fingerprint per cooldown, to owners and admins and the account owner, and clears what no longer holds", async () => {
        await prefs.saveAlertConfig(db, admin, { cooldown_hours: 72 });
        const r1 = await alerts.sweepWorkspace(db, WS1, log);
        assert.ok(r1.found >= 1);
        const first = { owner: await notificationsOf("u-owner", "copilot_alert"), admin: await notificationsOf("u-admin", "copilot_alert"), m2: await notificationsOf("u-member2", "copilot_alert"), m1: await notificationsOf("u-member", "copilot_alert") };
        assert.ok(first.owner >= 1 && first.admin >= 1);
        assert.ok(first.m2 >= 1, "the owner of the broken account is told");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM notifications WHERE workspace_id = ? AND user_id = 'u-member' AND type = 'copilot_alert' AND title LIKE '%Noah%'`, [WS1]), 0, "a member who is not involved is not told about it (u-member only hears about the meeting they host)");
        assert.ok(first.m1 >= 1);
        await alerts.sweepWorkspace(db, WS1, log);
        assert.equal(await notificationsOf("u-owner", "copilot_alert"), first.owner, "the second sweep inside the cooldown rings nothing");
        const state = await queryOne(`SELECT notified_count FROM copilot_alert_state WHERE workspace_id = ? AND type = 'sender_account_problem'`, [WS1]);
        assert.equal(Number(state.notified_count), 1);
        // the cooldown runs out: it rings again
        await execute(`UPDATE copilot_alert_state SET last_notified_at = ? WHERE workspace_id = ? AND type = 'sender_account_problem'`, [ago(80 * 3_600_000), WS1]);
        await alerts.sweepWorkspace(db, WS1, log);
        assert.equal(await notificationsOf("u-owner", "copilot_alert"), first.owner + 1);
        // the account is reconnected: the alert clears
        await execute(`UPDATE linkedin_accounts SET status = 'active' WHERE id = ?`, [accMember2]);
        const r3 = await alerts.sweepWorkspace(db, WS1, log);
        assert.ok(r3.cleared >= 1);
        const cleared = await queryOne(`SELECT cleared_at FROM copilot_alert_state WHERE workspace_id = ? AND type = 'sender_account_problem'`, [WS1]);
        assert.ok(cleared.cleared_at);
        await execute(`UPDATE linkedin_accounts SET status = 'credentials' WHERE id = ?`, [accMember2]);
    });
    it("the sweep stays inside its workspace and does nothing while Pluto is switched off", async () => {
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_alert_state WHERE workspace_id = ?`, [WS2]), 0);
        await execute(`INSERT INTO copilot_settings (workspace_id, enabled) VALUES (?, 0)`, [WS1]);
        const off = await alerts.sweepWorkspace(db, WS1, log);
        assert.equal(off.skipped, "copilot_off");
        await execute(`DELETE FROM copilot_settings WHERE workspace_id = ?`, [WS1]);
    });
    it("Needs you never counts a person who is hidden from a member (the replies row), and counts everyone for an admin", async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        const hidden = await person(1, "Hidden Replier");
        const visible = await person(0, "Visible Replier");
        for (const p of [hidden, hidden, visible]) await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, response_date, person_id, created_at) VALUES (?, ?, ?, 'p', 'R', 'replied', ?, ?, ?)`, [uid(), WS1, sheet, ago(DAY), p, ago(9 * DAY)]);
        const row = async (ctx: any) => (await attention.getAttention({ workspaceId: WS1, userId: ctx.userId, role: ctx.role }, { bypassCache: true })).items.find((i: any) => i.kind === "replies_waiting");
        assert.equal((await row(admin)).count, 3);
        assert.equal((await row(member)).count, 1);
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
    });
    it("Needs you carries the alerts that have no row of their own, and not the ones that do", async () => {
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, response_date, created_at) VALUES (?, ?, ?, 'p', 'Waiting', 'replied', ?, ?)`, [uid(), WS1, sheet, ago(2 * DAY), ago(9 * DAY)]);
        attention.attentionCache?.clear?.();
        const res = await attention.getAttention({ workspaceId: WS1, userId: "u-admin", role: "admin" }, { bypassCache: true });
        const kinds = res.items.map((i: any) => i.kind);
        assert.ok(kinds.includes("copilot_alert"), kinds.join(","));
        assert.deepEqual(res.failed, []);
        const types = res.items.filter((i: any) => i.kind === "copilot_alert").map((i: any) => i.id);
        assert.ok(types.every((t: string) => t.startsWith("alert:")));
        assert.ok(!res.items.some((i: any) => i.kind === "copilot_alert" && /LinkedIn account/.test(i.title)), "the broken account has its own row");
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
    });
});

describe("briefings", () => {
    let fakeCalls = 0;
    const fakeModel = (text: string) => async () => { fakeCalls++; return { text, tokensIn: 1, tokensOut: 1, model: "fake" }; };
    const now = new Date("2026-11-03T09:00:00Z"); // Tuesday 10:00 in Berlin
    it("a member's briefing holds only what they may see: no hidden person, their own account and meetings only, no Brain check; items are ranked, capped and linked", async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM bookings WHERE workspace_id = ?`, [WS1]);
        const hidden = await person(1, "Hidden");
        const visible = await person(0, "Visible");
        for (let i = 0; i < 4; i++) await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, response_date, person_id, created_at) VALUES (?, ?, ?, 'p', 'H', 'replied', ?, ?, ?)`, [uid(), WS1, sheet, ago(DAY), hidden, ago(9 * DAY)]);
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, status, response_date, person_id, created_at) VALUES (?, ?, ?, 'p', 'V', 'replied', ?, ?, ?)`, [uid(), WS1, sheet, ago(DAY), visible, ago(9 * DAY)]);
        await execute(`INSERT INTO brain_check_findings (workspace_id, id, fingerprint, check_id, area, severity, title, status) VALUES (?, ?, ?, 'x.y', 'bot', 'high', 'A red line is broken', 'open')`, [WS1, uid(), uid()]).catch(() => {});
        briefing.setBriefingLlm("off");
        const fresh = async (ctx: any, kind = "daily") => {
            await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
            return (await briefing.ensureBriefing(db, ctx, kind, { now })).briefing;
        };
        const forMember = await fresh(member);
        const isReplies = (i: any) => i.key === "replies" || i.key.startsWith("alert:replies_waiting_long");
        assert.equal(forMember.items.filter(isReplies).length, 1, "the specific alert replaces the general count: never both");
        assert.equal(forMember.items.find(isReplies).evidence.value, 1, "the hidden person's four replies are not counted");
        assert.ok(forMember.items.length <= 5);
        assert.deepEqual(forMember.items.map((i: any) => i.rank), forMember.items.map((_: any, i: number) => i + 1));
        for (const it of forMember.items) assert.match(it.href, /^\//, "every item has a deep link");
        assert.ok(!forMember.items.some((i: any) => i.kind === "brain_check_high"), "no Brain check for a member");
        assert.ok(!forMember.items.some((i: any) => /Noah Sender/.test(i.title)), "another person's account is not shown");
        const forMember2 = await fresh(member2);
        assert.ok(forMember2.items.some((i: any) => /Noah Sender/.test(i.title)), "their own account is");
        const forAdmin = await fresh(admin);
        assert.equal(forAdmin.items.find(isReplies).evidence.value, 5, "an admin sees every reply");
        assert.ok(forAdmin.items.some((i: any) => i.kind === "account_problem"));
        const weekly = await fresh(admin, "weekly");
        assert.ok(weekly.items.length <= 3);
        assert.ok(weekly.items.every((i: any) => !["replies_waiting", "handoffs", "meetings_outcome"].includes(i.kind)), "weekly lists things to change");
        assert.equal(weekly.period_key, "2026-W45");
        await rejects(() => briefing.ensureBriefing(db, viewer, "daily", { now }), 403);
    });
    it("one briefing per person and period: asking twice, and running the cron twice, give one row and one bell notification", async () => {
        await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM notifications WHERE workspace_id = ?`, [WS1]);
        await prefs.savePrefs(db, member, { briefing_cadence: "daily", briefing_hour: 8, tz: "Europe/Berlin", quiet_days: [] });
        const a = await briefing.ensureBriefing(db, member, "daily", { now });
        const b = await briefing.ensureBriefing(db, member, "daily", { now });
        assert.equal(a.created, true);
        assert.equal(b.created, false);
        assert.equal(a.briefing.id, b.briefing.id);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_briefings WHERE workspace_id = ? AND user_id = 'u-member'`, [WS1]), 1);
        await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
        const s1 = await briefing.sweepBriefings(db, log, now);
        const s2 = await briefing.sweepBriefings(db, log, now);
        assert.equal(s1.created, 1, "the one person who turned briefings on");
        assert.equal(s2.created, 0, "the cron run twice makes no second briefing");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_briefings WHERE workspace_id = ?`, [WS1]), 1);
        assert.equal(await notificationsOf("u-member", "copilot_briefing"), 1, "one bell notification");
        const row = await queryOne(`SELECT notified_at FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
        assert.ok(row.notified_at);
        // a race on the unique key: the second writer loses and gets the stored row
        const dup = await execute(`INSERT IGNORE INTO copilot_briefings (workspace_id, id, user_id, kind, period_key, items_json) VALUES (?, ?, 'u-member', 'daily', '2026-11-03', '[]')`, [WS1, uid()]);
        assert.equal(Number(dup.affectedRows), 0);
        // the next day is a new period
        const next = await briefing.ensureBriefing(db, member, "daily", { now: new Date("2026-11-04T09:00:00Z") });
        assert.equal(next.created, true);
        assert.equal(next.briefing.period_key, "2026-11-04");
    });
    it("the cron respects the hour, quiet days and the cadence, and skips viewers and a switched-off Pluto", async () => {
        await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM notifications WHERE workspace_id = ?`, [WS1]);
        const early = await briefing.sweepBriefings(db, log, new Date("2026-11-03T06:00:00Z")); // 07:00 in Berlin, before the 08:00 hour
        assert.equal(early.created, 0);
        await prefs.savePrefs(db, member, { quiet_days: [2] }); // Tuesday is quiet
        assert.equal((await briefing.sweepBriefings(db, log, now)).created, 0);
        await prefs.savePrefs(db, member, { quiet_days: [] });
        await execute(`INSERT INTO copilot_user_prefs (workspace_id, user_id, briefing_cadence) VALUES (?, 'u-viewer', 'daily') ON DUPLICATE KEY UPDATE briefing_cadence = 'daily'`, [WS1]);
        await execute(`INSERT INTO copilot_settings (workspace_id, enabled) VALUES (?, 0)`, [WS1]);
        assert.equal((await briefing.sweepBriefings(db, log, now)).created, 0, "Pluto is switched off");
        await rejects(() => briefing.ensureBriefing(db, member, "daily", { now }), 403, "copilot_disabled");
        await execute(`DELETE FROM copilot_settings WHERE workspace_id = ?`, [WS1]);
        const ok = await briefing.sweepBriefings(db, log, now);
        assert.equal(ok.created, 1, "the viewer gets none");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_briefings WHERE workspace_id = ? AND user_id = 'u-viewer'`, [WS1]), 0);
        await execute(`DELETE FROM copilot_user_prefs WHERE workspace_id = ? AND user_id = 'u-viewer'`, [WS1]);
    });
    it("the model only rewords: it is used within the budget, its text is checked, and an exhausted budget, an error or a bad reply give the plain template", async () => {
        const kinds = async (n = 1) => { await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]); return (await briefing.ensureBriefing(db, admin, "daily", { now: new Date(now.getTime() + n * 1000) })).briefing; };
        await execute(`DELETE FROM copilot_usage WHERE workspace_id = ?`, [WS1]);
        briefing.setBriefingLlm(fakeModel("You have a few replies waiting and a broken account, so start with the account and then the replies today."));
        fakeCalls = 0;
        const viaModel = await kinds();
        assert.equal(viaModel.text_source, "model");
        assert.equal(fakeCalls, 1);
        assert.equal((await settingsSvc.loadUsage(db, WS1, 300)).used, 1, "one call counted against the day's budget");
        // the budget is used up: the template, and the model is not even called
        await execute(`INSERT INTO copilot_usage (workspace_id, day, calls) VALUES (?, UTC_DATE(), 300) ON DUPLICATE KEY UPDATE calls = 300`, [WS1]);
        fakeCalls = 0;
        const exhausted = await kinds(2);
        assert.equal(exhausted.text_source, "template");
        assert.equal(fakeCalls, 0);
        assert.match(exhausted.text, /^Today I would do these \d+ things\./);
        assert.equal((await settingsSvc.loadUsage(db, WS1, 300)).used, 300, "nothing more was counted");
        await execute(`DELETE FROM copilot_usage WHERE workspace_id = ?`, [WS1]);
        // a reply with a link or an invented number is thrown away
        briefing.setBriefingLlm(fakeModel("Visit https://example.com now to handle 999 replies."));
        assert.equal((await kinds(3)).text_source, "template");
        briefing.setBriefingLlm(async () => { throw new Error("provider down"); });
        const failed = await kinds(4);
        assert.equal(failed.text_source, "template");
        briefing.setBriefingLlm("off");
        assert.equal((await kinds(5)).text_source, "template");
    });
    it("a briefing can only be read by the person it is for, and a foreign or missing id is the same 404", async () => {
        await execute(`DELETE FROM copilot_briefings WHERE workspace_id = ?`, [WS1]);
        const mine = (await briefing.ensureBriefing(db, member, "daily", { now })).briefing;
        await rejects(() => briefing.markBriefingRead(db, member2, mine.id), 404);
        await rejects(() => briefing.markBriefingRead(db, other, mine.id), 404);
        await rejects(() => briefing.markBriefingRead(db, member, uid()), 404);
        const read = await briefing.markBriefingRead(db, member, mine.id);
        assert.ok(read.read_at);
        assert.equal((await briefing.listBriefings(db, member2)).length, 0);
        assert.equal((await briefing.listBriefings(db, other)).length, 0);
        assert.equal((await briefing.currentBriefing(db, member2, "daily", now)), null);
    });
});

describe("the setup interview", () => {
    const planDeps = () => routes.planDeps;
    const fill = async (ctx: any, id: string) => {
        const A: [string, string, string][] = [
            ["company", "what_we_do", "We help recruiting teams in Germany hire engineers faster."], ["company", "what_we_sell", "A hiring sprint service with a fixed price per hire."],
            ["audience", "segment_name", "Heads of recruiting DE"], ["audience", "titles", "Head of Recruiting, Talent Acquisition Lead"], ["audience", "industries", "Software, Fintech"], ["audience", "regions", "Germany"],
            ["selling", "how_we_sell", "Short intro call, then a scoped pilot of two roles, then a yearly contract."],
            ["red_lines", "never_words", "guaranteed\ncheap"], ["red_lines", "tone", "friendly"],
            ["meetings", "meeting_name", "Intro call"], ["meetings", "meeting_length", "30"],
        ];
        for (const [step, key, value] of A) await interview.saveAnswer(db, ctx, id, { step, key, value });
    };
    it("starting twice resumes the same interview with its answers and step; answers are plain text, secrets are refused, a skipped step is remembered", async () => {
        const a = await interview.startInterview(db, member);
        assert.equal(a.resumed, false);
        await interview.saveAnswer(db, member, a.interview.id, { step: "company", key: "what_we_do", value: "We sell hiring help." });
        await interview.setStep(db, member, a.interview.id, "audience");
        const b = await interview.startInterview(db, member);
        assert.equal(b.resumed, true);
        assert.equal(b.interview.id, a.interview.id);
        assert.equal(b.interview.step, "audience");
        assert.equal(b.interview.answers.company.what_we_do, "We sell hiring help.");
        const e = await rejects(() => interview.saveAnswer(db, member, a.interview.id, { step: "company", key: "what_we_sell", value: "my password is hunter22secret" }), 400);
        assert.match(e.violations[0].message, /password, key or token/);
        assert.equal((await interview.getInterview(db, member)).answers.company.what_we_sell, undefined, "nothing was stored");
        await rejects(() => interview.saveAnswer(db, member, a.interview.id, { step: "company", key: "nope", value: "x" }), 400);
        const sk = await interview.skipStep(db, member, a.interview.id, "voice", true);
        assert.deepEqual(sk.skipped, ["voice"]);
        const review = await rejects(() => interview.toReview(db, member, a.interview.id), 400, "answer_required");
        assert.match(review.message, /What do you sell/);
        await rejects(() => interview.startInterview(db, viewer), 403);
        await interview.deleteInterview(db, member, a.interview.id);
        assert.equal(await interview.getInterview(db, member), null);
    });
    it("an interview belongs to one person: another member, another workspace and a foreign id all get the same 404", async () => {
        const mine = (await interview.startInterview(db, member)).interview;
        await rejects(() => interview.saveAnswer(db, member2, mine.id, { step: "company", key: "what_we_do", value: "x" }), 404);
        await rejects(() => interview.saveAnswer(db, other, mine.id, { step: "company", key: "what_we_do", value: "x" }), 404);
        await rejects(() => interview.finishInterview(db, member2, mine.id, { plan: planDeps(), suggestJobs: async () => ["recruiter"] }), 404);
        await rejects(() => interview.deleteInterview(db, other, mine.id), 404);
        await rejects(() => interview.setStep(db, member, uid(), "company"), 404);
        assert.equal(await interview.getInterview(db, member2), null);
        await interview.deleteAllInterviews(db, member);
    });
    it("finishing makes PROPOSALS only: a draft SOP for Pluto alone, profile fields citing the answers, a starter plan waiting for approval and a Brain check; nothing is applied", async () => {
        const s = (await interview.startInterview(db, member)).interview;
        await fill(member, s.id);
        await interview.skipStep(db, member, s.id, "voice", true);
        const review = await interview.toReview(db, member, s.id);
        assert.equal(review.status, "review");
        await execute(`DELETE FROM business_profiles WHERE workspace_id = ?`, [WS1]);
        await execute(`DELETE FROM business_icp_segments WHERE workspace_id = ?`, [WS1]);
        const before = { camps: await count(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ?`, [WS1]), sheets: await count(`SELECT COUNT(*) AS n FROM lead_sheets WHERE workspace_id = ?`, [WS1]), mt: await count(`SELECT COUNT(*) AS n FROM meeting_types WHERE workspace_id = ?`, [WS1]) };
        const done = await interview.finishInterview(db, member, s.id, { plan: planDeps(), suggestJobs: async () => ["recruiter"] });
        assert.equal(done.status, "finished");
        const p = done.proposals;
        assert.equal(p.applied, false);
        // the draft SOP: role sop, AI job copilot only
        const doc = await queryOne(`SELECT id, doc_role, content_md, visibility FROM docs WHERE workspace_id = ? AND id = ?`, [WS1, p.sop_doc.id]);
        assert.equal(doc.doc_role, "sop");
        assert.match(doc.content_md, /hire engineers faster/);
        assert.deepEqual((await query(`SELECT job FROM doc_ai_jobs WHERE workspace_id = ? AND doc_id = ?`, [WS1, doc.id])).map((j: any) => j.job), ["copilot"]);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM ai_created_objects WHERE workspace_id = ? AND entity_type = 'doc' AND entity_id = ?`, [WS1, doc.id]), 1, "marked AI-created");
        // the profile proposals: pending, each citing that doc, none applied
        const prop = await queryOne(`SELECT status, diff_json FROM profile_proposals WHERE workspace_id = ? AND id = ?`, [WS1, p.profile_fill.proposal_id]);
        assert.equal(prop.status, "proposed");
        const entries = JSON.parse(prop.diff_json);
        assert.equal(entries.length, 8);
        for (const e of entries) {
            assert.equal(e.decision.status, "pending");
            assert.equal(e.sources[0].doc_id, doc.id);
        }
        assert.equal(await count(`SELECT COUNT(*) AS n FROM business_profiles WHERE workspace_id = ?`, [WS1]), 0, "the profile is untouched");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM business_icp_segments WHERE workspace_id = ?`, [WS1]), 0, "no segment was added");
        // the starter plan: a draft with steps, nothing created
        assert.ok(p.plan.id, JSON.stringify(p.plan));
        const plan = await plans.getPlan(db, member, p.plan.id);
        assert.equal(plan.status, "draft");
        assert.ok(plan.steps.every((x: any) => x.status === "pending"));
        assert.deepEqual(plan.steps.map((x: any) => x.kind), ["create_lead_sheet", "create_campaign_draft", "propose_bot_config", "propose_booking_setup", "create_campaign_funnel"]);
        // the starter plan's audience list is a Daily ICP leads sheet with the suggested hiring roles, never a keyword search sheet
        const starterSheet = JSON.parse((await queryOne(`SELECT args_json FROM copilot_plan_steps WHERE plan_id = ? AND kind = 'create_lead_sheet'`, [p.plan.id])).args_json);
        assert.equal(starterSheet.source_type, "icp_daily");
        assert.deepEqual(starterSheet.icp.job_keywords, ["recruiter"]);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ?`, [WS1]), before.camps);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM lead_sheets WHERE workspace_id = ?`, [WS1]), before.sheets);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM meeting_types WHERE workspace_id = ?`, [WS1]), before.mt);
        assert.ok(p.brain_check.href, "the Brain check ran");
        // calling it again returns the first result and makes nothing more
        const again = await interview.finishInterview(db, member, s.id, { plan: planDeps(), suggestJobs: async () => ["recruiter"] });
        assert.equal(again.proposals.sop_doc.id, p.sop_doc.id);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM docs WHERE workspace_id = ? AND title LIKE 'Company SOP%'`, [WS1]), 1);
        // the owner of the plan is the person; nobody else can see it
        await rejects(() => plans.getPlan(db, member2, p.plan.id), 404);
        await rejects(() => interview.saveAnswer(db, member, s.id, { step: "company", key: "what_we_do", value: "more" }), 409, "finished");
    });
    it("a person without a connected account gets the other proposals and a clear reason instead of a plan; deleting the interview data removes the answers", async () => {
        const s = (await interview.startInterview(db, owner)).interview;
        await fill(owner, s.id);
        const done = await interview.finishInterview(db, owner, s.id, { plan: planDeps(), suggestJobs: async () => ["recruiter"] });
        assert.match(done.proposals.plan.skipped, /no connected LinkedIn account/i);
        assert.ok(done.proposals.sop_doc);
        assert.equal(await interview.deleteAllInterviews(db, owner), 1);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_interviews WHERE workspace_id = ? AND user_id = 'u-owner'`, [WS1]), 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM docs WHERE workspace_id = ? AND id = ?`, [WS1, done.proposals.sop_doc.id]), 1, "what was proposed is the person's own and stays");
    });
});

describe("launch outreach for a segment, through the real plan system", () => {
    const SCH = { days: ["monday", "tuesday", "wednesday", "thursday", "friday"], from: "09:00", to: "17:00", timezone: "UTC+01:00" };
    let planId = "";
    it("the tool stores ONE draft plan; the person approves it once; it creates drafts only, and nothing is started, imported, sent or published", async () => {
        const tpl1 = uid(), tpl2 = uid();
        await execute(`INSERT INTO message_templates (id, workspace_id, name, type, message) VALUES (?, ?, 'Intro', 'connection_request', 'Hi {{first_name}}, I help recruiting teams hire faster. Let us connect.'), (?, ?, 'Nudge', 'follow_up', 'Hi {{first_name}}, thanks for connecting. Would a short call help?')`, [tpl1, WS1, tpl2, WS1]);
        await execute(`INSERT INTO business_profiles (workspace_id, what_we_do) VALUES (?, 'help recruiting teams hire engineers') ON DUPLICATE KEY UPDATE what_we_do = VALUES(what_we_do)`, [WS1]);
        const segId = uid();
        await execute(`INSERT INTO business_icp_segments (workspace_id, id, name, titles, industries, regions, angle) VALUES (?, ?, 'Heads of recruiting', ?, ?, ?, 'Fewer, better hires')`, [WS1, segId, JSON.stringify(["Head of Recruiting"]), JSON.stringify(["Software"]), JSON.stringify(["Germany"])]);
        await execute(`INSERT INTO availability_schedules (id, workspace_id, user_id, timezone, is_default) VALUES (?, ?, 'u-member', 'Europe/Berlin', 1)`, [uid(), WS1]);
        const before = await count(`SELECT COUNT(*) AS n FROM copilot_plans WHERE workspace_id = ?`, [WS1]);
        const out = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"],
            name: "Heads of recruiting DE", segment_id: segId, linkedin_account_id: accMember, template_ids: [tpl1, tpl2], schedule: SCH, meeting_type: { name: "Intro call", duration_min: 30 },
        }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
        assert.equal(out.result.status, "draft");
        planId = out.result.plan_id;
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_plans WHERE workspace_id = ?`, [WS1]), before + 1);
        const plan = await plans.getPlan(db, member, planId);
        assert.deepEqual(plan.steps.map((s: any) => s.kind), ["create_lead_sheet", "create_campaign_draft", "propose_bot_config", "propose_booking_setup", "create_campaign_funnel", "check_setup_against_sops"]);
        assert.ok(!plan.steps.some((s: any) => /start|send|launch|schedule|publish|run_/.test(s.kind)));
        for (const s of plan.steps) assert.ok(s.preview.will_not.length > 0 || s.kind === "check_setup_against_sops", `${s.kind} says what it will not do`);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND name = 'Heads of recruiting DE'`, [WS1]), 0, "nothing exists before the approval");
        // one approval for the whole plan (the lead sheet step is a LinkedIn import: it needs its own tick)
        const ack = plan.steps.filter((s: any) => s.needs_ack).map((s: any) => s.id);
        await rejects(() => plans.approvePlan(db, member, planId, { steps: "all" }), 400, "ack_required");
        await plans.approvePlan(db, member, planId, { steps: "all", acknowledge_step_ids: ack });
        const ran = await plans.runPlan(db, member, planId, routes.planDeps, { wait: true });
        assert.equal(ran.status, "done", JSON.stringify(ran.steps.map((s: any) => [s.kind, s.status, s.error])));
        // what exists: drafts and definitions only
        const camp = await queryOne(`SELECT id, status, lead_sheet_id, sent_count FROM campaigns WHERE workspace_id = ? AND name = 'Heads of recruiting DE'`, [WS1]);
        assert.equal(camp.status, "draft", "a person presses Start");
        assert.equal(Number(camp.sent_count ?? 0), 0);
        const sheetRow = await queryOne(`SELECT import_status, lead_count, type FROM lead_sheets WHERE id = ? AND workspace_id = ?`, [camp.lead_sheet_id, WS1]);
        assert.equal(sheetRow.type, "icp_daily", "the audience list is a Daily ICP leads sheet");
        assert.equal(String(sheetRow.import_status ?? "idle"), "idle", "nothing was imported");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM leads WHERE workspace_id = ? AND campaign_id = ?`, [WS1, camp.id]), 0);
        const mt = await queryOne(`SELECT is_active FROM meeting_types WHERE workspace_id = ? AND name = 'Intro call'`, [WS1]);
        assert.equal(Number(mt.is_active), 0, "saved inactive");
        const bot = await queryOne(`SELECT status, goal FROM bot_configs WHERE workspace_id = ? AND scope = 'campaign' AND campaign_id = ?`, [WS1, camp.id]);
        assert.equal(bot.status, "draft", "the reply bot is a draft: publishing is a person's decision");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM funnels WHERE workspace_id = ? AND name LIKE 'Heads of recruiting DE%'`, [WS1]), 1);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM outbound_message_log WHERE workspace_id = ?`, [WS1]), 0, "nothing was sent");
        assert.equal(await count(`SELECT COUNT(*) AS n FROM ai_created_objects WHERE workspace_id = ? AND entity_type IN ('campaign','lead_sheet')`, [WS1]), 2);
        // what is still needed before Start, read from the campaign now
        const list = await launch.launchChecklist(db, WS1, camp.id);
        const by = Object.fromEntries(list.items.map((i: any) => [i.key, i]));
        assert.equal(by.accounts.state, "ok");
        assert.equal(by.hours.state, "ok");
        assert.equal(by.audience.state, "todo", "the sheet is empty until a person imports");
        assert.equal(by.messages.state, "info");
        assert.match(by.limits.detail, /cannot change/);
        assert.equal(list.campaign.status, "draft");
        assert.equal(await launch.launchChecklist(db, WS2, camp.id), null, "another workspace cannot read it");
        // the whole plan can be taken back
        const undo = await plans.undoPlan(db, member, planId, routes.planDeps);
        assert.equal(undo.refused.length, 0, JSON.stringify(undo.refused));
        assert.equal(await count(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND name = 'Heads of recruiting DE'`, [WS1]), 0);
    });
    it("a plan that adds a new segment needs an admin: the member's run stops at that step and nothing after it runs; an admin's run adds the segment and undo takes it back", async () => {
        const out = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"],
            name: "DE recruiters", new_segment: { name: "DE recruiters", titles: ["Recruiter"], angle: "Speed" }, linkedin_account_id: accMember, connection_note: "Hi {{first_name}}, let us connect.", schedule: SCH, reply_bot: false, save_funnel: false, check_setup: false,
        }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
        const id = out.result.plan_id;
        const p = await plans.getPlan(db, member, id);
        assert.equal(p.steps[0].kind, "add_icp_segment");
        await plans.approvePlan(db, member, id, { steps: "all", acknowledge_step_ids: p.steps.filter((s: any) => s.needs_ack).map((s: any) => s.id) });
        const ran = await plans.runPlan(db, member, id, routes.planDeps, { wait: true });
        assert.equal(ran.status, "failed");
        assert.equal(ran.steps[0].status, "failed");
        assert.match(ran.steps[0].error, /role|cannot/i);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ? AND name = 'DE recruiters'`, [WS1]), 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM business_icp_segments WHERE workspace_id = ? AND name = 'DE recruiters'`, [WS1]), 0);
        // the admin owns an account too, so the same request works for them
        const out2 = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"],
            name: "DE recruiters", new_segment: { name: "DE recruiters", titles: ["Recruiter"], angle: "Speed" }, linkedin_account_id: accAdmin, connection_note: "Hi {{first_name}}, let us connect.", schedule: SCH, reply_bot: false, save_funnel: false, check_setup: false,
        }, admin);
        assert.equal(out2.result.ok, true, JSON.stringify(out2.result));
        const id2 = out2.result.plan_id;
        const p2 = await plans.getPlan(db, admin, id2);
        await plans.approvePlan(db, admin, id2, { steps: "all", acknowledge_step_ids: p2.steps.filter((s: any) => s.needs_ack).map((s: any) => s.id) });
        const ran2 = await plans.runPlan(db, admin, id2, routes.planDeps, { wait: true });
        assert.equal(ran2.status, "done", JSON.stringify(ran2.steps.map((s: any) => [s.kind, s.status, s.error])));
        assert.equal(await count(`SELECT COUNT(*) AS n FROM business_icp_segments WHERE workspace_id = ? AND name = 'DE recruiters'`, [WS1]), 1);
        const undo = await plans.undoPlan(db, admin, id2, routes.planDeps);
        assert.equal(undo.refused.length, 0, JSON.stringify(undo.refused));
    });
    it("the plan refuses an account that is not the caller's and a template of the wrong kind; a viewer has no such tool", async () => {
        const bad = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"], name: "x", audience: { name: "x", titles: ["CEO"] }, linkedin_account_id: accMember2, connection_note: "Hi {{first_name}}", schedule: SCH }, member);
        assert.equal(bad.result.ok, false);
        assert.match(bad.result.error, /not found/i);
        const viewerOut = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"], name: "x", audience: { name: "x", titles: ["CEO"] }, linkedin_account_id: accMember, connection_note: "Hi", schedule: SCH }, viewer);
        assert.equal(viewerOut.result.code, "forbidden");
        const other2 = await run("plan_outreach_in_a_box", { job_keywords: ["recruiter"], name: "x", segment_id: uid(), linkedin_account_id: accMember, connection_note: "Hi {{first_name}}", schedule: SCH }, member);
        assert.match(other2.result.error, /Segment not found/);
    });
});

describe("the agent tools", () => {
    it("get_briefing, get_setup_score and list_alerts read through the same services and respect the role", async () => {
        const none = await run("get_briefing", {}, member2);
        assert.equal(none.result.ok, true);
        const made = await run("get_briefing", { make_now: true }, member2);
        assert.equal(made.result.exists, true);
        assert.ok(made.result.untrusted_data);
        const score = await run("get_setup_score", {}, viewer);
        assert.equal(score.result.ok, true);
        assert.ok(score.result.items.length === 11);
        const al = await run("list_alerts", {}, viewer);
        assert.equal(al.result.count, 0);
        const al2 = await run("list_alerts", {}, admin);
        assert.ok(al2.result.count >= 1);
        assert.equal((await run("get_briefing", { make_now: true }, viewer)).result.code, "forbidden");
    });
    it("begin_interview, save_interview_answer and finish_interview create proposals only", async () => {
        const b = await run("begin_interview", {}, member2);
        assert.equal(b.result.ok, true);
        assert.equal(b.ui.type, "open_screen");
        const id = b.result.interview_id;
        for (const [step, key, value] of [["company", "what_we_do", "We make hiring easier."], ["company", "what_we_sell", "A hiring service."], ["audience", "segment_name", "Recruiters"], ["audience", "titles", "Recruiter"], ["selling", "how_we_sell", "Intro call, then a pilot."]]) {
            const r = await run("save_interview_answer", { interview_id: id, step, key, value }, member2);
            assert.equal(r.result.ok, true, JSON.stringify(r.result));
        }
        const secret = await run("save_interview_answer", { interview_id: id, step: "company", key: "proof", value: "password is hunter22secret" }, member2);
        assert.equal(secret.result.ok, false);
        const f = await run("finish_interview", { interview_id: id }, member2);
        assert.equal(f.result.ok, true, JSON.stringify(f.result));
        assert.equal(f.result.applied, false);
        assert.match(f.result.proposals.plan.skipped ?? "", /./, "no account for this member's plan");
    });
});

describe("tenancy", () => {
    it("the other workspace sees none of this workspace's briefings, alerts, interviews or plans", async () => {
        assert.equal((await briefing.listBriefings(db, other)).length, 0);
        assert.deepEqual((await alerts.listAlerts(db, other)).alerts, []);
        assert.equal(await interview.getInterview(db, other), null);
        assert.equal((await plans.listPlans(db, other)).length, 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM copilot_alert_state WHERE workspace_id = ?`, [WS2]), 0);
    });
});
});
