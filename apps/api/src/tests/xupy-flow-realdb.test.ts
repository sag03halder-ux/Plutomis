/**
 * Real-database checks for the Pluto campaign flow tools (feature flag XUPY_SETUP_FLOW): the read tools, the question card, the AI-SOP follow-up tools
 * with a mandatory goal, the focused edit tools, tenancy, roles and Undo, all through the real services and the real pipeline (confirm cards included).
 *
 * Skipped unless XFLOW_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and every migration applied (recipe in the PR description).
 * It writes rows into workspaces xf-one and xf-two: never point it at a real database.
 */
import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "vitest";

const URL_ = process.env.XFLOW_TEST_DATABASE_URL;

describe.skipIf(!URL_)("Pluto campaign flow on a real database", () => {
let execute: any, query: any, queryOne: any, closePool: any;
let suite: any, answers: any;

const WS1 = "xf-one", WS2 = "xf-two";
const mk = (workspaceId: string, userId: string, role: string) => ({ workspaceId, userId, role, log: { warn() {}, error() {}, info() {} } });
const member = mk(WS1, "u-member", "member");
const viewer = mk(WS1, "u-viewer", "viewer");
const other = mk(WS2, "u-other", "owner");
const run = (name: string, args: any, ctx: any) => suite.executeSuiteTool(name, args, ctx);
const confirm = (ctx: any, id: string) => suite.confirmAction({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role }, id);
const SCHEDULE = { days: ["monday", "tuesday", "wednesday", "thursday", "friday"], from: "09:00", to: "17:00", timezone: "UTC+01:00" };
const row = (id: string) => queryOne(`SELECT * FROM campaigns WHERE id = ?`, [id]);
const steps = async (id: string) => JSON.parse((await row(id)).follow_up_messages ?? "[]");

async function wipe() {
    const cols = await query(`SELECT TABLE_NAME AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME = 'workspace_id'`);
    for (const { t } of cols) await execute(`DELETE FROM \`${t}\` WHERE workspace_id IN (?, ?)`, [WS1, WS2]);
    await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, [WS1, WS2]);
}

let accMember = "", accTeammate = "", accOther = "", sheetA = "", sheetB = "", sheetOther = "", campA = "", campOther = "", docId = "";

beforeAll(async () => {
    process.env.DATABASE_URL = URL_;
    process.env.XUPY_SETUP_FLOW = "1";
    ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
    await wipe();
    suite = await import("../services/agent/suite/index.js");
    answers = await import("../services/agent/answers.js");
    for (const [id, o] of [[WS1, "u-owner"], [WS2, "u-other"]]) await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, ?, ?)`, [id, id, o]);
    for (const [ws, u, role] of [[WS1, "u-owner", "owner"], [WS1, "u-member", "member"], [WS1, "u-viewer", "viewer"], [WS2, "u-other", "owner"]]) {
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, ?, 'api')`, [ws, u, role]);
    }
    const acc = async (ws: string, user: string, name: string) => {
        const id = crypto.randomUUID();
        await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status, is_premium) VALUES (?, ?, ?, ?, ?, ?, 'active', 0)`, [id, ws, `uni-${id}`, `prov-${id}`, user, name]);
        return id;
    };
    accMember = await acc(WS1, "u-member", "Maya Sender");
    accOther = await acc(WS2, "u-other", "Other Sender");
    accTeammate = await acc(WS1, "u-owner", "Olive Sender");
    const sheet = async (ws: string, name: string, count: number, type = "custom_list") => {
        const id = crypto.randomUUID();
        await execute(`INSERT INTO lead_sheets (id, workspace_id, name, type, source_type, lead_count, import_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'idle', NOW(3), NOW(3))`, [id, ws, name, type, type, count]);
        return id;
    };
    sheetA = await sheet(WS1, "Heads of Recruiting DE", 120);
    sheetB = await sheet(WS1, "Founders EU", 40);
    sheetOther = await sheet(WS2, "Their private sheet", 9);
    // a campaign made the way Pluto makes one, with two fixed follow-ups
    const made = await run("create_campaign_draft", {
        name: "Recruiters DE", lead_sheet_id: sheetA, linkedin_account_ids: ["Maya Sender"], connection_note: "Hi {{first_name}}, I would like to connect.", schedule: SCHEDULE,
        follow_ups: [{ message: "Thanks for connecting, {{first_name}}.", delay_days: 1 }, { message: "A short follow-up for {{first_name}}.", delay_days: 3 }],
    }, member);
    assert.equal(made.result.ok, true, JSON.stringify(made.result));
    campA = made.result.campaign_id;
    const theirs = await run("create_campaign_draft", { name: "Theirs", linkedin_account_ids: [accOther], schedule: SCHEDULE }, other);
    campOther = theirs.result.campaign_id;
}, 120_000);
afterAll(async () => {
    delete process.env.XUPY_SETUP_FLOW;
    await wipe().catch(() => {});
    await closePool?.();
});

describe("read tools", () => {
    it("discover_setup shows only this workspace: campaigns, lead sheets with counts, own sender accounts, SOP count, and a summary line", async () => {
        const out = await run("discover_setup", {}, member);
        assert.equal(out.result.ok, true);
        assert.match(out.result.summary_line, /1 campaign, 2 lead sheets, 1 sender account, 0 SOP documents/);
        const names = out.result.lead_sheets.map((s: any) => s.name).sort();
        assert.deepEqual(names, ["Founders EU", "Heads of Recruiting DE"]);
        assert.equal(JSON.stringify(out.result).includes("Their private sheet"), false);
        assert.equal(out.result.campaigns[0].lead_sheet.name, "Heads of Recruiting DE");
        assert.equal(out.result.sender_accounts.length, 1);
    });
    it("a viewer can read", async () => {
        assert.equal((await run("discover_setup", {}, viewer)).result.ok, true);
        assert.equal((await run("list_lead_sheets", {}, viewer)).result.count, 2);
    });
    it("list_lead_sheets filters by name and says which campaign uses a sheet; an empty match is a complete answer", async () => {
        const hit = await run("list_lead_sheets", { query: "recruit" }, member);
        assert.equal(hit.result.count, 1);
        assert.equal(hit.result.lead_sheets[0].used_by[0].name, "Recruiters DE");
        const none = await run("list_lead_sheets", { query: "zzz" }, member);
        assert.equal(none.result.count, 0);
        assert.match(none.result.note, /complete answer/);
    });
    it("get_campaign_definition and list_follow_ups read the whole definition; a foreign campaign id is the same 'not found' as a missing one", async () => {
        const def = await run("get_campaign_definition", { campaign_id: campA }, member);
        assert.equal(def.result.audience.name, "Heads of Recruiting DE");
        assert.equal(def.result.linkedin_follow_ups.length, 2);
        assert.equal(def.result.schedule.from, "09:00");
        assert.equal(def.result.senders[0].name, "Maya Sender");
        const list = await run("list_follow_ups", { campaign_id: campA }, member);
        assert.equal(list.result.count, 2);
        assert.equal(list.result.ai_steps, 0);
        const foreign = await run("get_campaign_definition", { campaign_id: campOther }, member);
        const missing = await run("get_campaign_definition", { campaign_id: "nope" }, member);
        assert.deepEqual(foreign.result, missing.result);
        assert.equal(foreign.result.ok, false);
    });
    it("list_templates lists this workspace's Message Library only, filters by type and name, and an empty match is a complete answer", async () => {
        await execute(`INSERT INTO message_templates (id, workspace_id, name, type, message, is_default, usage_count, created_at, updated_at) VALUES (?, ?, 'Warm intro', 'connection_request', 'Hi {{first_name}}', 1, 4, NOW(3), NOW(3)), (?, ?, 'Quick nudge', 'follow_up', 'Checking in {{first_name}}', 0, 0, NOW(3), NOW(3)), (?, ?, 'Theirs', 'follow_up', 'secret', 0, 0, NOW(3), NOW(3))`, [crypto.randomUUID(), WS1, crypto.randomUUID(), WS1, crypto.randomUUID(), WS2]);
        const all = await run("list_templates", {}, viewer);
        assert.equal(all.result.count, 2);
        assert.equal(JSON.stringify(all.result).includes("secret"), false);
        assert.deepEqual((await run("list_templates", { type: "follow_up" }, member)).result.templates.map((t: any) => t.name), ["Quick nudge"]);
        assert.equal((await run("list_templates", { query: "warm" }, member)).result.templates[0].is_default, true);
        const none = await run("list_templates", { query: "zzz" }, member);
        assert.equal(none.result.count, 0);
        assert.match(none.result.note, /complete answer/);
        assert.match((await run("discover_setup", {}, member)).result.counts.templates === 2 ? "ok" : "bad", /ok/);
    });
    it("list_follow_up_sops is a complete answer when there is no SOP", async () => {
        const out = await run("list_follow_up_sops", {}, member);
        assert.equal(out.result.count, 0);
        assert.match(out.result.note, /no SOP document marked/i);
    });
});

describe("ask_choice builds options from the person's own records", () => {
    it("campaign question: existing campaigns first, 'Create a new campaign' last, nothing from another workspace", async () => {
        const out = await run("ask_choice", { questions: [{ topic: "campaign" }] }, member);
        assert.equal(out.result.awaiting_answer, true);
        const q = out.ui.data.questions[0];
        assert.deepEqual(q.options.map((o: any) => o.label), ["Recruiters DE", "Create a new campaign"]);
        assert.equal(q.options[0].recommended, true);
        assert.equal(JSON.stringify(out.ui).includes("Theirs"), false);
    });
    it("lead sheet question: counts, 'Build a new one from my ICP', and the hint puts the likely sheet first and pre-selects it", async () => {
        const out = await run("ask_choice", { questions: [{ topic: "lead_sheet" }], hint: "founders" }, member);
        const q = out.ui.data.questions[0];
        assert.equal(q.options[0].label, "Founders EU");
        assert.match(q.options[0].detail, /40 leads/);
        assert.equal(q.options[0].recommended, true);
        // with Daily ICP leads on, "from my ICP" is the Daily ICP leads sheet and says so (it built a LinkedIn search sheet on 2026-11-15)
        if (process.env.DAILY_LEADS_ENABLED === "true") {
            assert.equal(q.options.at(-1).label, "Daily ICP leads from my ICP");
            assert.match(q.options.at(-1).detail, /every day at companies hiring/);
        }
        // without it there is no ICP sheet to build (Pluto makes no keyword search sheets), so no "from my ICP" option is offered
        else assert.equal(q.options.some((o: any) => o.id === "__icp__"), false);
        assert.equal(JSON.stringify(out.ui).includes("Their private sheet"), false);
    });
    it("sender question is skipped for a single account, and follow_up_mode says plainly that there is no SOP", async () => {
        const out = await run("ask_choice", { questions: [{ topic: "sender" }, { topic: "follow_up_mode" }] }, member);
        assert.match(out.result.skipped.sender, /Only one sender account \(Maya Sender\)/);
        const q = out.ui.data.questions;
        assert.equal(q.length, 1);
        assert.match(q[0].options[1].detail, /no SOP document/i);
        assert.equal(q[0].options[0].recommended, true);
    });
    it("nothing to ask is not a card", async () => {
        const out = await run("ask_choice", { questions: [{ topic: "sender" }] }, member);
        assert.equal(out.result.awaiting_answer, false);
        assert.equal(out.ui ?? null, null);
    });
    it("the answer is checked against the workspace: a foreign campaign, a foreign sender and a made-up id are refused; names come from the database", async () => {
        const who = { workspaceId: WS1, userId: "u-member" };
        const ok = await answers.resolveAnswers({ query, queryOne }, who, [{ topic: "campaign", id: campA }, { topic: "lead_sheet", id: "__icp__" }, { topic: "sender", id: accMember }, { topic: "follow_up_mode", id: "ai_sop" }]);
        assert.match(ok.text, /^My answers:\n- Campaign: "Recruiters DE" \(id /);
        assert.match(ok.text, /- Lead sheet: (build a new Daily ICP leads sheet from my ICP|a new one from my ICP \(Daily ICP leads is not switched on)/);
        assert.match(ok.text, /- Follow-ups: Written by AI from my SOP \(Pluto follow-ups/);
        for (const bad of [{ topic: "campaign", id: campOther }, { topic: "lead_sheet", id: sheetOther }, { topic: "sender", id: accOther }, { topic: "sender", id: accTeammate }, { topic: "campaign", id: "made-up" }, { topic: "follow_up_mode", id: "other" }]) {
            await assert.rejects(() => answers.resolveAnswers({ query, queryOne }, who, [bad]), { code: "bad_choice" }, JSON.stringify(bad));
        }
        await assert.rejects(() => answers.resolveAnswers({ query, queryOne }, who, [{ topic: "campaign", id: "__other__" }]), { code: "bad_choice" });
        const free = await answers.resolveAnswers({ query, queryOne }, who, [{ topic: "campaign", id: "__other__", other: "the one for\nPortugal" }]);
        assert.match(free.text, /something else: the one for Portugal/);
    });
});

describe("no duplicate creation (setup flow on)", () => {
    it("create_lead_sheet and create_campaign_draft refuse the name of an existing record and point to it", async () => {
        const sheet = await run("create_lead_sheet", { name: "heads of recruiting de", source_type: "existing_connections", linkedin_account_id: "Maya Sender" }, member);
        assert.equal(sheet.result.ok, false);
        assert.equal(sheet.result.code, "already_exists");
        assert.match(sheet.result.error, new RegExp(sheetA));
        const camp = await run("create_campaign_draft", { name: "RECRUITERS DE", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE }, member);
        assert.equal(camp.result.code, "already_exists");
        assert.equal(Number((await queryOne(`SELECT COUNT(*) AS n FROM campaigns WHERE workspace_id = ?`, [WS1])).n), 1);
    });
    it("another workspace's names do not block", async () => {
        const out = await run("create_lead_sheet", { name: "Their private sheet", source_type: "existing_connections", linkedin_account_id: "Maya Sender" }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
    });
});

describe("Pluto follow-ups, with a mandatory goal", () => {
    it("with no SOP document it refuses with no_sop and tells Pluto what to offer (and writes nothing)", async () => {
        const before = await row(campA);
        const out = await run("use_ai_for_follow_up", { campaign_id: campA, position: 1, goal: "Thank them for connecting and ask what they work on" }, member);
        assert.equal(out.result.ok, false);
        assert.equal(out.result.code, "no_sop");
        assert.match(out.result.error, /import_sop_from_text/);
        assert.equal((await row(campA)).follow_up_messages, before.follow_up_messages);
    });
    it("Pluto can save an SOP and mark it for follow-ups (the existing tools), and list_follow_up_sops then shows it", async () => {
        const imp = await run("import_sop_from_text", { title: "Follow-up SOP", text: "Tone: warm, short. Never pitch in the first message. Always mention one thing from their profile. Offer a 15 minute call in the last message." }, member);
        assert.equal(imp.result.ok, true, JSON.stringify(imp.result));
        docId = imp.result.doc_id;
        const listed = await run("list_follow_up_sops", {}, member);
        assert.equal(listed.result.count, 0);
        assert.equal(listed.result.untrusted_data !== undefined, true);
        assert.equal(listed.result.sop_docs_not_marked_for_follow_ups.length, 1);
        assert.deepEqual(listed.result.sop_docs_not_marked_for_follow_ups[0].ai_jobs, ["copilot"]);
        const mark = await run("set_doc_ai_use", { doc_id: docId, ai_jobs: ["copilot", "follow_ups"] }, member);
        assert.equal(mark.result.status, "awaiting_user_confirmation");
        await confirm(member, mark.result.action_id);
        const after = await run("list_follow_up_sops", {}, member);
        assert.equal(after.result.count, 1);
    });
    it("a goal is mandatory: empty, too short, too long and a repeated goal are all refused with a message the model can act on", async () => {
        const base = { campaign_id: campA, position: 1 };
        for (const [goal, re] of [["", /Add a goal/], ["   ", /Add a goal/], ["Hi", /too short/], ["x ".repeat(200), /at most 300/]] as const) {
            const out = await run("use_ai_for_follow_up", { ...base, goal }, member);
            assert.equal(out.result.ok, false, goal);
            assert.match(out.result.error, re, goal);
        }
        const none = await run("use_ai_for_follow_up", base, member);
        assert.equal(none.result.ok, false);
        assert.match(none.result.error, /goal/);
        assert.equal(JSON.stringify(await steps(campA)).includes("ai_sop"), false);
    });
    it("a valid call shows a Confirm card and writes NOTHING until the person presses Confirm", async () => {
        const out = await run("use_ai_for_follow_up", { campaign_id: campA, position: 1, goal: "Thank them for connecting and ask what they are working on" }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation", JSON.stringify(out.result));
        assert.equal(JSON.stringify(await steps(campA)).includes("ai_sop"), false);
        const card = out.ui.data;
        assert.match(JSON.stringify(card), /Goal: Thank them for connecting/);
        const done = await confirm(member, out.result.action_id);
        assert.equal(done.status, "done");
        const s = await steps(campA);
        assert.equal(s[0].mode, "ai_sop");
        assert.equal(s[0].ai_goal, "Thank them for connecting and ask what they are working on");
        assert.equal(s[0].message, "Thanks for connecting, {{first_name}}.", "the fixed text stays as the fallback");
        assert.equal(s[0].delay, 1);
        assert.equal(s[1].mode, undefined, "step 2 is untouched");
        const flow = JSON.parse((await row(campA)).flow_settings);
        assert.equal(flow.find((x: any) => x.id === "follow_up").settings.messages[0].mode, "ai_sop", "the flow mirror agrees");
        assert.equal((await row(campA)).status, "draft", "never started");
    });
    it("the person can edit the goal on the card: the edited goal is what is saved; an empty or repeated edited goal is refused and the card keeps waiting; other cards cannot be edited this way", async () => {
        const made = await run("create_campaign_draft", { name: "Card goal", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "one {{first_name}}", delay_days: 1 }, { message: "two {{first_name}}", delay_days: 2 }] }, member);
        const id = made.result.campaign_id;
        const first = await run("use_ai_for_follow_up", { campaign_id: id, position: 1, goal: "Thank them for connecting and ask a question" }, member);
        assert.equal(first.ui.data.editable_goal, "Thank them for connecting and ask a question");
        await assert.rejects(() => confirm(member, first.result.action_id).then(() => suite.confirmAction({ workspaceId: WS1, userId: "u-member", role: "member" }, first.result.action_id, { goal: "x" })), { code: "not_pending" });
        const second = await run("use_ai_for_follow_up", { campaign_id: id, position: 2, goal: "Offer a call and close the loop politely" }, member);
        for (const bad of ["", "   ", "Hi", "thank them for connecting and ask a question"]) {
            await assert.rejects(() => suite.confirmAction({ workspaceId: WS1, userId: "u-member", role: "member" }, second.result.action_id, { goal: bad }), (e: any) => e.status === 400, JSON.stringify(bad));
        }
        const states = await suite.actionStates({ db: { query, queryOne, execute }, workspaceId: WS1, userId: "u-member" }, [second.result.action_id]);
        assert.equal(states[second.result.action_id].status, "pending", "a refused goal leaves the card waiting");
        assert.equal(JSON.stringify(await steps(id)[1] ?? {}).includes("ai_sop"), false);
        const done = await suite.confirmAction({ workspaceId: WS1, userId: "u-member", role: "member" }, second.result.action_id, { goal: "  Ask for a short call this week  " });
        assert.equal(done.status, "done");
        assert.equal((await steps(id))[1].ai_goal, "Ask for a short call this week");
        const tpl = await run("create_template", { name: "Goal edit probe", type: "follow_up", message: "Hello {{first_name}}" }, other);
        void tpl;
        const stage = await run("use_fixed_follow_up", { campaign_id: id, position: 1 }, member);
        assert.equal(stage.result.status, "awaiting_user_confirmation");
        assert.equal(stage.ui.data.editable_goal, null, "a card of another tool has no goal box");
        await assert.rejects(() => suite.confirmAction({ workspaceId: WS1, userId: "u-member", role: "member" }, stage.result.action_id, { goal: "Sneak a goal in" }), { code: "not_editable" });
        assert.equal((await steps(id))[0].mode, "ai_sop", "nothing ran");
    });
    it("step 2 cannot reuse step 1's goal, and a different goal is accepted; the second step keeps its own fallback", async () => {
        const dup = await run("use_ai_for_follow_up", { campaign_id: campA, position: 2, goal: "thank them for connecting and ask what they are working on" }, member);
        assert.match(dup.result.error, /own goal/);
        const ok = await run("use_ai_for_follow_up", { campaign_id: campA, position: 2, goal: "Offer a 15 minute call and close the loop politely", review_before_send: true }, member);
        await confirm(member, ok.result.action_id);
        const s = await steps(campA);
        assert.equal(s[1].mode, "ai_sop");
        assert.equal(s[1].review_before_send, true);
        const list = await run("list_follow_ups", { campaign_id: campA }, member);
        assert.equal(list.result.ai_steps, 2);
        assert.deepEqual(list.result.steps_missing_a_goal, []);
    });
    it("edit_follow_up_goal changes only the goal of an AI step; a fixed step is refused and pointed to use_ai_for_follow_up", async () => {
        const out = await run("edit_follow_up_goal", { campaign_id: campA, position: 2, goal: "Ask for a short call and thank them either way" }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation");
        await confirm(member, out.result.action_id);
        assert.equal((await steps(campA))[1].ai_goal, "Ask for a short call and thank them either way");
        const second = await run("create_campaign_draft", { name: "Fixed only", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "Hello {{first_name}}", delay_days: 2 }] }, member);
        const fixed = await run("edit_follow_up_goal", { campaign_id: second.result.campaign_id, position: 1, goal: "Ask whether they saw the note" }, member);
        assert.equal(fixed.result.ok, false);
        assert.match(fixed.result.error, /use_ai_for_follow_up/);
    });
    it("a SOP document that is not marked for follow-ups, and a made-up document id, are refused", async () => {
        const out = await run("use_ai_for_follow_up", { campaign_id: campA, position: 1, goal: "Ask what they are working on this quarter", sop_doc_ids: ["made-up"] }, member);
        assert.equal(out.result.code, "unknown_sop_doc");
    });
    it("use_fixed_follow_up takes a step back to a fixed text; Undo restores the AI settings; Undo is refused when someone changed it since", async () => {
        const out = await run("use_fixed_follow_up", { campaign_id: campA, position: 2 }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation");
        const done = await confirm(member, out.result.action_id);
        const s = await steps(campA);
        assert.equal(s[1].mode, undefined);
        assert.equal(s[1].ai_goal, undefined);
        assert.equal(s[1].message, "A short follow-up for {{first_name}}.");
        assert.equal(JSON.stringify(s[0]).includes("ai_sop"), true, "step 1 still AI");
        const undone = await suite.undoAction({ workspaceId: WS1, userId: "u-member", role: "member" }, out.result.action_id);
        assert.equal(undone.status, "undone");
        assert.equal((await steps(campA))[1].mode, "ai_sop");
        assert.equal(done.status, "done");
        // someone edits the step by hand, then Undo of the next change must be refused
        const again = await run("use_fixed_follow_up", { campaign_id: campA, position: 2 }, member);
        await confirm(member, again.result.action_id);
        const hand = await steps(campA);
        hand[1].message = "Edited by a person";
        await execute(`UPDATE campaigns SET follow_up_messages = ? WHERE id = ?`, [JSON.stringify(hand), campA]);
        await assert.rejects(() => suite.undoAction({ workspaceId: WS1, userId: "u-member", role: "member" }, again.result.action_id), { code: "changed_since" });
        assert.equal((await steps(campA))[1].message, "Edited by a person");
    });
    it("create_campaign_draft accepts AI-mode follow-ups with goals, and refuses one without a goal", async () => {
        const noGoal = await run("create_campaign_draft", { name: "AI nogoal", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "Fallback {{first_name}}", delay_days: 2, mode: "ai_sop" }] }, member);
        assert.equal(noGoal.result.ok, false);
        assert.match(noGoal.result.error, /Add a goal/);
        const ok = await run("create_campaign_draft", {
            name: "AI with goals", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE,
            follow_ups: [{ message: "Fallback one {{first_name}}", delay_days: 1, mode: "ai_sop", ai_goal: "Thank them for connecting and ask a question" }, { message: "Fallback two {{first_name}}", delay_days: 4, mode: "ai_sop", ai_goal: "Share one proof point and offer a call" }],
        }, member);
        assert.equal(ok.result.ok, true, JSON.stringify(ok.result));
        const s = await steps(ok.result.campaign_id);
        assert.deepEqual(s.map((x: any) => x.mode), ["ai_sop", "ai_sop"]);
        const same = await run("create_campaign_draft", { name: "AI same goals", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "a {{first_name}}", delay_days: 1, mode: "ai_sop", ai_goal: "Ask whether they saw my note" }, { message: "b {{first_name}}", delay_days: 2, mode: "ai_sop", ai_goal: "ask whether they saw my note" }] }, member);
        assert.equal(same.result.ok, false);
    });
    it("update_campaign accepts an AI step with a goal; with the flag OFF the same keys are refused", async () => {
        const made = await run("create_campaign_draft", { name: "Update me", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "x {{first_name}}", delay_days: 1 }] }, member);
        const id = made.result.campaign_id;
        const ok = await run("update_campaign", { campaign_id: id, follow_ups: [{ message: "x {{first_name}}", delay_days: 1, mode: "ai_sop", ai_goal: "Ask what they are working on this quarter" }] }, member);
        assert.equal(ok.result.ok, true, JSON.stringify(ok.result));
        assert.equal((await steps(id))[0].ai_goal, "Ask what they are working on this quarter");
        process.env.XUPY_SETUP_FLOW = "0";
        try {
            const off = await run("update_campaign", { campaign_id: id, follow_ups: [{ message: "y {{first_name}}", delay_days: 1, mode: "ai_sop", ai_goal: "Ask what they are working on this quarter" }] }, member);
            assert.equal(off.result.ok, false);
            assert.match(off.result.error, /not switched on/);
        } finally {
            process.env.XUPY_SETUP_FLOW = "1";
        }
    });
});

describe("focused edits", () => {
    it("edit_follow_up_text changes one follow-up and keeps the others; the template checks apply; a new one is added with a delay", async () => {
        const made = await run("create_campaign_draft", { name: "Edit text", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "one {{first_name}}", delay_days: 1 }, { message: "two {{first_name}}", delay_days: 3 }] }, member);
        const id = made.result.campaign_id;
        const out = await run("edit_follow_up_text", { campaign_id: id, position: 2, message: "Second text for {{first_name}}" }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
        let s = await steps(id);
        assert.equal(s[0].message, "one {{first_name}}");
        assert.equal(s[1].message, "Second text for {{first_name}}");
        assert.equal(s[1].delay, 3);
        const bad = await run("edit_follow_up_text", { campaign_id: id, position: 1, message: "Hello {{not_a_variable}}" }, member);
        assert.equal(bad.result.ok, false);
        const noDelay = await run("edit_follow_up_text", { campaign_id: id, position: 3, message: "third {{first_name}}" }, member);
        assert.match(noDelay.result.error, /delay_days/);
        const add = await run("edit_follow_up_text", { campaign_id: id, position: 3, message: "third {{first_name}}", delay_days: 5 }, member);
        assert.equal(add.result.ok, true);
        s = await steps(id);
        assert.equal(s.length, 3);
        const far = await run("edit_follow_up_text", { campaign_id: id, position: 9, message: "nine" }, member);
        assert.equal(far.result.ok, false);
    });
    it("edit_follow_up_timing changes only the delay, inside 0 to 365 days and 0 to 23 hours", async () => {
        const made = await run("create_campaign_draft", { name: "Edit timing", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "one {{first_name}}", delay_days: 1 }] }, member);
        const id = made.result.campaign_id;
        const ok = await run("edit_follow_up_timing", { campaign_id: id, position: 1, delay_days: 4, delay_hours: 6 }, member);
        assert.equal(ok.result.ok, true, JSON.stringify(ok.result));
        const s = await steps(id);
        assert.deepEqual([s[0].delay, s[0].delay_hours, s[0].message], [4, 6, "one {{first_name}}"]);
        for (const bad of [{ delay_days: 400 }, { delay_days: -1 }, { delay_days: 1, delay_hours: 24 }]) assert.equal((await run("edit_follow_up_timing", { campaign_id: id, position: 1, ...bad }, member)).result.ok, false, JSON.stringify(bad));
    });
    it("a campaign Pluto did not create asks first (Confirm card), and a viewer gets no write tool", async () => {
        const id = crypto.randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, follow_up_messages, linkedin_account_ids, created_at, updated_at) VALUES (?, ?, 'By hand', 'draft', ?, '[]', NOW(3), NOW(3))`, [id, WS1, JSON.stringify([{ message: "hi {{first_name}}", delay: 1 }])]);
        const out = await run("edit_follow_up_timing", { campaign_id: id, position: 1, delay_days: 2 }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation");
        assert.equal((await steps(id))[0].delay, 1);
        const v = await run("edit_follow_up_timing", { campaign_id: id, position: 1, delay_days: 2 }, viewer);
        assert.equal(v.result.code, "forbidden");
    });
    it("a running campaign: messages always need a Confirm card and the audience cannot change; nothing here can start it", async () => {
        const made = await run("create_campaign_draft", { name: "Running one", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "one {{first_name}}", delay_days: 1 }] }, member);
        const id = made.result.campaign_id;
        await execute(`UPDATE campaigns SET status = 'active' WHERE id = ?`, [id]);
        const out = await run("edit_follow_up_text", { campaign_id: id, position: 1, message: "changed {{first_name}}" }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation");
        const att = await run("attach_lead_sheet", { campaign_id: id, lead_sheet_id: sheetB }, member);
        assert.equal(att.result.code, "running");
        const states = await row(id);
        assert.equal(states.status, "active");
        for (const name of ["start_campaign", "pause_campaign", "send_follow_up"]) assert.equal(await run(name, {}, member), null);
    });
    it("attach_lead_sheet puts a sheet of THIS workspace on a campaign (a foreign sheet is 'not found'), warns when another campaign uses it, and Undo detaches; detach is refused when leads exist", async () => {
        const made = await run("create_campaign_draft", { name: "Needs audience", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE }, member);
        const id = made.result.campaign_id;
        const foreign = await run("attach_lead_sheet", { campaign_id: id, lead_sheet_id: sheetOther }, member);
        assert.equal(foreign.result.ok, false);
        assert.match(foreign.result.error, /Lead sheet not found/);
        const out = await run("attach_lead_sheet", { campaign_id: id, lead_sheet_id: sheetA }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
        assert.equal((await row(id)).lead_sheet_id, sheetA);
        assert.equal(Number((await row(id)).total_leads), 120);
        assert.match(JSON.stringify(out.ui), /already used by Recruiters DE/);
        await suite.undoAction({ workspaceId: WS1, userId: "u-member", role: "member" }, out.result.action_id);
        assert.equal((await row(id)).lead_sheet_id, null);
        // detach: works on an empty campaign, refused once it has leads
        await run("attach_lead_sheet", { campaign_id: id, lead_sheet_id: sheetB }, member);
        const det = await run("detach_lead_sheet", { campaign_id: id }, member);
        assert.equal(det.result.ok, true, JSON.stringify(det.result));
        assert.equal((await row(id)).lead_sheet_id, null);
        await run("attach_lead_sheet", { campaign_id: id, lead_sheet_id: sheetB }, member);
        await execute(`INSERT INTO leads (id, workspace_id, campaign_id, lead_sheet_id, profile_id, name) VALUES (?, ?, ?, ?, 'p1', 'Lead One')`, [crypto.randomUUID(), WS1, id, sheetB]);
        const refused = await run("detach_lead_sheet", { campaign_id: id }, member);
        assert.equal(refused.result.code, "has_leads");
    });
    it("edit_campaign_hours changes days, hours, zone and the campaign cap inside the allowed ranges only", async () => {
        const made = await run("create_campaign_draft", { name: "Hours", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE }, member);
        const id = made.result.campaign_id;
        const ok = await run("edit_campaign_hours", { campaign_id: id, schedule: { days: ["tuesday", "thursday"], from: "10:00", to: "15:00", timezone: "UTC+02:00" }, daily_limit: 20 }, member);
        assert.equal(ok.result.ok, true, JSON.stringify(ok.result));
        const r = await row(id);
        assert.equal(Number(r.daily_limit), 20);
        assert.equal(r.schedule_timezone, "UTC+02:00");
        assert.equal(JSON.parse(r.working_hours).tuesday.from, "10:00");
        assert.equal(JSON.parse(r.working_hours).monday.active, false);
        for (const bad of [{ daily_limit: 100000 }, { daily_limit: 0 }, { schedule: { ...SCHEDULE, from: "18:00", to: "09:00" } }]) {
            const out = await run("edit_campaign_hours", { campaign_id: id, schedule: SCHEDULE, ...bad }, member);
            assert.equal(out.result.ok, false, JSON.stringify(bad));
        }
        assert.equal(Number((await row(id)).daily_limit), 20, "a refused change writes nothing");
    });
    it("a bad range is refused BEFORE a Confirm card is shown, also for a campaign Pluto did not create", async () => {
        const id = crypto.randomUUID();
        await execute(`INSERT INTO campaigns (id, workspace_id, name, status, follow_up_messages, linkedin_account_ids, created_at, updated_at) VALUES (?, ?, 'By hand 2', 'draft', '[]', '[]', NOW(3), NOW(3))`, [id, WS1]);
        const bad = await run("edit_campaign_hours", { campaign_id: id, schedule: SCHEDULE, daily_limit: 100000 }, member);
        assert.equal(bad.result.ok, false);
        assert.equal(bad.result.status, undefined, "no card was staged");
        const good = await run("edit_campaign_hours", { campaign_id: id, schedule: SCHEDULE, daily_limit: 25 }, member);
        assert.equal(good.result.status, "awaiting_user_confirmation");
    });
    it("duplicate_campaign makes a DRAFT copy with no lead sheet by default (AI steps and goals copied), never started, and Undo removes it", async () => {
        const out = await run("duplicate_campaign", { campaign_id: campA }, member);
        assert.equal(out.result.ok, true, JSON.stringify(out.result));
        const copy = await row(out.result.campaign_id);
        assert.equal(copy.status, "draft");
        assert.equal(copy.lead_sheet_id, null);
        assert.equal(copy.name, "Copy of Recruiters DE");
        assert.equal(JSON.parse(copy.follow_up_messages)[0].mode, "ai_sop");
        assert.equal(JSON.parse(copy.follow_up_messages)[0].ai_goal, "Thank them for connecting and ask what they are working on");
        const withAudience = await run("duplicate_campaign", { campaign_id: campA, name: "Same audience", keep_audience: true }, member);
        assert.equal((await row(withAudience.result.campaign_id)).lead_sheet_id, sheetA);
        await suite.undoAction({ workspaceId: WS1, userId: "u-member", role: "member" }, out.result.action_id);
        assert.equal(await row(out.result.campaign_id), null);
        const foreign = await run("duplicate_campaign", { campaign_id: campOther }, member);
        assert.equal(foreign.result.ok, false);
    });
});

describe("email follow-ups", () => {
    it("use_ai_for_follow_up with channel email writes email_follow_up_messages (subject kept as the fallback subject) and leaves the LinkedIn list alone", async () => {
        const made = await run("create_campaign_draft", { name: "Email one", linkedin_account_ids: ["Maya Sender"], schedule: SCHEDULE, follow_ups: [{ message: "li {{first_name}}", delay_days: 1 }] }, member);
        const id = made.result.campaign_id;
        await execute(`UPDATE campaigns SET email_follow_up_messages = ? WHERE id = ?`, [JSON.stringify([{ subject: "Quick question", message: "Email fallback {{first_name}}", delay: 2 }]), id]);
        const out = await run("use_ai_for_follow_up", { campaign_id: id, channel: "email", position: 1, goal: "Ask whether the note reached them and offer a call" }, member);
        assert.equal(out.result.status, "awaiting_user_confirmation", JSON.stringify(out.result));
        await confirm(member, out.result.action_id);
        const r = await row(id);
        const email = JSON.parse(r.email_follow_up_messages);
        assert.equal(email[0].mode, "ai_sop");
        assert.equal(email[0].subject, "Quick question");
        assert.equal(JSON.parse(r.follow_up_messages)[0].mode, undefined);
    });
});
});
