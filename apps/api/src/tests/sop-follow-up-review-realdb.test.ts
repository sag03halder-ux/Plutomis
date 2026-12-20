/**
 * Retries and review for "Pluto follow-ups" follow-ups on a real database (migrations 103 and 104), through the real send service, the real
 * follow-up cron and the real routes. Only the model and Unipile are faked.
 *
 *   - a temporary model failure (timeout, 429, 5xx) leaves the step due, is retried on later cycles, and only after 3 attempts stores the fallback;
 *   - a lease that is still running blocks a second writer, a crashed one is taken over;
 *   - "Review each message before it is sent": the text waits, nothing is sent and nothing is generated again; approve, edit then approve, use the
 *     fallback and skip; a text nobody reviewed in 3 days is skipped and marked; viewers cannot decide; tenancy;
 *   - the cron does not starve behind a lead that waits, and sends an approved text at its next cycle;
 *   - the sender and lead tokens of a template are filled by the follow-up cron, the connection-note cron and the send service (the {{Sender ...}} bug).
 *
 * Skipped unless SOP_FOLLOWUP_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations through 104.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GOOD, llmOk, sopFixture, TWO_FACTS, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.SOP_FOLLOWUP_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ llm: vi.fn(), increment: vi.fn(), profile: vi.fn(), posts: vi.fn() }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/bot/llm.js", async (importOriginal) => ({ ...((await importOriginal()) as any), groqLlm: (req: any) => mocks.llm(req) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: (...a: any[]) => mocks.posts(...a), fetchLinkedInProfile: (...a: any[]) => mocks.profile(...a), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-sop", row: { id: "x" } }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));

const transient = () => Object.assign(new Error("Model call failed: 503 Service Unavailable"), { retryable: true });

describe.skipIf(!URL_)("SOP follow-ups: retries, review, cron, sender tokens (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any, sendFollowUpMessage: any, resolveFollowUpText: any, expireStaleReviews: any, runCron: any, app: any;
    let F: Fixture;
    let CAMP: string; // AI step, sent automatically
    let REV: string; // AI step, reviewed first
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sent: string[] = [];
    const TEMPLATE = "Hi {{first_name}}, did you see my note? Happy to share details.";
    const AI_STEP = { mode: "ai_sop", message: TEMPLATE, delay: 1, ai_goal: "Ask if they saw my note" };
    const REV_STEP = { ...AI_STEP, review_before_send: true };
    const FILLED = "Hi Jordan, did you see my note? Happy to share details.";

    const send = (leadId: string, over: Record<string, any> = {}, campaign = CAMP, index = 0) =>
        sendFollowUpMessage(null, { lead_id: leadId, account_id: F.ACC, message: TEMPLATE, message_index: index, campaign_id: campaign, sop_mode: true, ...over }, log);
    const row = async (leadId: string) => (await F.rows(leadId))[0];
    const resolveInput = async (leadId: string, campaign = CAMP, stepRaw: any = AI_STEP) => ({
        workspaceId: F.WS, campaignId: campaign, lead: await queryOne(`SELECT * FROM leads WHERE id = ?`, [leadId]), account: await queryOne(`SELECT * FROM linkedin_accounts WHERE id = ?`, [F.ACC]),
        stepIndex: 0, stepTotal: 2, stepRaw, templateText: FILLED,
    });
    const backoffOver = (leadId: string) => execute(`UPDATE follow_up_ai_messages SET next_attempt_at = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE lead_id = ?`, [leadId]);
    const decide = (user: string, id: string, action: string, payload: any = {}, ws = F.WS) =>
        app.inject({ method: "POST", url: `/api/v1/follow-ups/reviews/${id}/${action}`, headers: F.H(user, ws), payload });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ sendFollowUpMessage } = await import("../services/send-follow-up-message.service.js"));
        ({ resolveFollowUpText } = await import("../services/follow-ups/sop-follow-up.service.js"));
        ({ expireStaleReviews } = await import("../services/follow-ups/review.service.js"));
        ({ runCronHandleAcceptedJob: runCron } = await import("../queues/cron-handle-accepted.job.js"));
        F = sopFixture("sopr", { execute, query, queryOne });
        await F.seed();
        CAMP = await F.campaign({ name: "Auto", follow_up_messages: [AI_STEP, { message: "Plain second", delay: 2 }] });
        REV = await F.campaign({ name: "Reviewed", follow_up_messages: [REV_STEP, { message: "Plain second", delay: 2 }] });
        mocks.increment.mockResolvedValue({ success: true });
        vi.stubGlobal("fetch", async (_url: string, init: any) => {
            sent.push(String(init?.body?.get?.("text") ?? ""));
            return { ok: true, status: 200, text: async () => JSON.stringify({ chat_id: "chat-sop", id: `m-${sent.length}` }), json: async () => ({}) };
        });
        app = await F.app();
    });
    afterAll(async () => {
        await F?.cleanup();
        await app?.close();
        vi.unstubAllGlobals();
        await closePool?.();
    });
    beforeEach(async () => {
        sent.length = 0;
        mocks.llm.mockReset();
        mocks.llm.mockResolvedValue(llmOk());
        mocks.profile.mockReset();
        mocks.posts.mockReset();
        mocks.profile.mockResolvedValue({ summary: "I build outbound teams.", public_identifier: "jordan-lee" });
        mocks.posts.mockResolvedValue({ items: [] });
        await F.tagDoc(true);
    });

    describe("temporary failures are retried, then the fallback is stored", () => {
        it("a 503 stores nothing final: the step stays due, the claim is released, the attempt is counted", async () => {
            mocks.llm.mockRejectedValue(transient());
            const lead = await F.lead(CAMP);
            const r = await send(lead);
            expect(r).toMatchObject({ success: false, skipped: true, waiting: "retry_later" });
            expect(sent).toEqual([]);
            expect((await queryOne(`SELECT sent_follow_up_indexes s FROM leads WHERE id = ?`, [lead])).s).toBe("[]");
            expect(await row(lead)).toMatchObject({ status: "attempting", attempts: 1, final_text: "", fallback_reason: null });
            expect((await row(lead)).last_error).toMatch(/did not answer/i);
            expect((await row(lead)).next_attempt_at).toBeTruthy();
        });

        it("before its next try the model is not asked again; then it is, and a 429 and a timeout count too", async () => {
            mocks.llm.mockRejectedValue(Object.assign(new Error("Model call failed: 429 rate limit"), { retryable: true }));
            const lead = await F.lead(CAMP);
            await send(lead);
            expect(mocks.llm).toHaveBeenCalledTimes(1);
            expect(await send(lead)).toMatchObject({ skipped: true, waiting: "retry_later" });
            expect(mocks.llm).toHaveBeenCalledTimes(1);
            await backoffOver(lead);
            mocks.llm.mockRejectedValue(new Error("Model call timed out"));
            expect(await send(lead)).toMatchObject({ skipped: true, waiting: "retry_later" });
            expect(mocks.llm).toHaveBeenCalledTimes(2);
            expect((await row(lead)).attempts).toBe(2);
        });

        it("after 3 attempts the template is sent and stored with the reason", async () => {
            mocks.llm.mockRejectedValue(transient());
            const lead = await F.lead(CAMP);
            await send(lead);
            await backoffOver(lead);
            await send(lead);
            await backoffOver(lead);
            expect(sent).toEqual([]);
            const third = await send(lead);
            expect(third.success).toBe(true);
            expect(sent).toEqual([FILLED]);
            expect(await row(lead)).toMatchObject({ status: "ready", mode: "fallback", fallback_reason: "model_error", attempts: 3, final_text: FILLED });
            expect((await row(lead)).fallback_detail).toMatch(/3 times/);
            expect(mocks.llm).toHaveBeenCalledTimes(3);
        });

        it("a later attempt can succeed, and then the AI text is sent", async () => {
            mocks.llm.mockRejectedValueOnce(transient()).mockResolvedValueOnce(llmOk());
            const lead = await F.lead(CAMP);
            await send(lead);
            await backoffOver(lead);
            expect((await send(lead)).success).toBe(true);
            expect(sent).toEqual([GOOD()]);
            expect(await row(lead)).toMatchObject({ status: "ready", mode: "ai", attempts: 2 });
        });

        it("a FINAL failure (a message that fails its gates after the repair) stores the fallback at once", async () => {
            mocks.llm.mockResolvedValue(llmOk("Hi Jordan, as Head of Sales at Northwind you will like how we lifted rates by 83 percent. Free 15 minute call?"));
            const lead = await F.lead(CAMP);
            await send(lead);
            expect(sent).toEqual([FILLED]);
            expect(await row(lead)).toMatchObject({ status: "ready", mode: "fallback", fallback_reason: "ungrounded_number", attempts: 1 });
        });

        it("a lease that is still running blocks a second writer; a crashed writer is taken over", async () => {
            const lead = await F.lead(CAMP);
            const input = await resolveInput(lead);
            await execute(`INSERT INTO follow_up_ai_messages (id, workspace_id, lead_id, campaign_id, channel, step_index, mode, status, final_text, attempts, lease_until) VALUES (UUID(), ?, ?, ?, 'linkedin', 0, 'fallback', 'attempting', '', 0, DATE_ADD(NOW(3), INTERVAL 60 SECOND))`, [F.WS, lead, CAMP]);
            expect(await resolveFollowUpText(input)).toMatchObject({ kind: "wait", why: "in_progress" });
            expect(mocks.llm).not.toHaveBeenCalled();
            await execute(`UPDATE follow_up_ai_messages SET lease_until = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE lead_id = ?`, [lead]);
            expect(await resolveFollowUpText(input)).toMatchObject({ kind: "send", source: "ai", text: GOOD() });
            expect(mocks.llm).toHaveBeenCalledTimes(1);
        });
    });

    describe("review before send", () => {
        it("the AI text waits: nothing is sent, nothing is generated again, and the row holds the text", async () => {
            const lead = await F.lead(REV);
            const r = await send(lead, {}, REV);
            expect(r).toMatchObject({ success: false, skipped: true, waiting: "pending_review" });
            expect(sent).toEqual([]);
            expect(await row(lead)).toMatchObject({ status: "pending_review", mode: "ai", final_text: GOOD(), fallback_text: FILLED, attempts: 1 });
            expect(await send(lead, {}, REV)).toMatchObject({ waiting: "pending_review" });
            expect(mocks.llm).toHaveBeenCalledTimes(1);
            expect((await queryOne(`SELECT sent_follow_up_indexes s FROM leads WHERE id = ?`, [lead])).s).toBe("[]");
        });

        it("approve: the next send goes out with exactly that text", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            const id = (await row(lead)).id;
            const res = await decide(F.users.member, id, "approve");
            expect(res.statusCode).toBe(200);
            expect(res.json().data).toMatchObject({ status: "ready", review_action: "approved", text: GOOD() });
            expect((await row(lead)).reviewed_by).toBe(F.users.member);
            expect((await send(lead, {}, REV)).success).toBe(true);
            expect(sent).toEqual([GOOD()]);
            expect((await row(lead)).sent_at).toBeTruthy();
            expect(mocks.llm).toHaveBeenCalledTimes(1);
        });

        it("edit then approve sends the person's words and keeps the AI text for the audit; a variable, an empty text and a stray bracket are refused", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            const id = (await row(lead)).id;
            for (const [text, code] of [["Hi {{first_name}}, edited", "variables"], ["   ", "empty"], ["Hi Jordan, stray { bracket here", "template_check"]] as const) {
                const bad = await decide(F.users.member, id, "approve", { text });
                expect([bad.statusCode, bad.json().error.code]).toEqual([422, code]);
            }
            expect((await row(lead)).status).toBe("pending_review");
            const ok = await decide(F.users.admin, id, "approve", { text: "Hi Jordan, my own words after reading the AI draft." });
            expect(ok.json().data).toMatchObject({ review_action: "edited", status: "ready" });
            expect(await row(lead)).toMatchObject({ original_text: GOOD(), final_text: "Hi Jordan, my own words after reading the AI draft." });
            await send(lead, {}, REV);
            expect(sent).toEqual(["Hi Jordan, my own words after reading the AI draft."]);
        });

        it("use fallback instead: the step's own text for this lead is sent and the reason is recorded", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            const id = (await row(lead)).id;
            expect((await decide(F.users.member, id, "fallback")).json().data).toMatchObject({ review_action: "fallback", mode: "fallback", text: FILLED });
            await send(lead, {}, REV);
            expect(sent).toEqual([FILLED]);
            expect(await row(lead)).toMatchObject({ fallback_reason: "reviewer_fallback", original_text: GOOD() });
        });

        it("skip: nothing is sent to this lead on this channel any more, and the item stays in the list", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            const id = (await row(lead)).id;
            expect((await decide(F.users.member, id, "skip")).json().data).toMatchObject({ status: "skipped", review_action: "skipped" });
            expect(await send(lead, {}, REV)).toMatchObject({ waiting: "skipped" });
            expect(sent).toEqual([]);
            const list = (await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews?campaign_id=${REV}`, headers: F.H(F.users.viewer, F.WS) })).json().data;
            expect(list.pending.map((p: any) => p.id)).not.toContain(id);
            expect(list.resolved.find((p: any) => p.id === id)).toMatchObject({ status: "skipped", review_action: "skipped", lead: { name: "Jordan Lee" } });
        });

        it("a text nobody reviewed in 3 days is skipped and marked expired, never sent", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            await execute(`UPDATE follow_up_ai_messages SET created_at = DATE_SUB(NOW(3), INTERVAL 4 DAY) WHERE lead_id = ?`, [lead]);
            expect(await expireStaleReviews()).toBeGreaterThanOrEqual(1);
            expect(await row(lead)).toMatchObject({ status: "skipped", review_action: "expired" });
            expect(await send(lead, {}, REV)).toMatchObject({ waiting: "skipped" });
            expect(sent).toEqual([]);
            const list = (await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews?campaign_id=${REV}`, headers: F.H(F.users.admin, F.WS) })).json().data;
            expect(list.resolved.find((p: any) => p.lead.id === lead)).toMatchObject({ review_action: "expired" });
        });

        it("the list shows lead, step, text and the facts used, with the count; a viewer reads but cannot decide; tenancy; a double decision is a 409", async () => {
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            const id = (await row(lead)).id;
            const list = (await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews?campaign_id=${REV}`, headers: F.H(F.users.viewer, F.WS) })).json().data;
            const item = list.pending.find((p: any) => p.id === id);
            expect(item).toMatchObject({ channel: "linkedin", step_number: 1, text: GOOD(), lead: { name: "Jordan Lee", company: "Northwind" }, facts: TWO_FACTS });
            expect(item.docs).toEqual([{ id: F.DOC, title: "Follow-up SOP", version: 4 }]);
            expect(list.count).toBe(list.pending.length);
            const count = (await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews/count?campaign_id=${REV}`, headers: F.H(F.users.viewer, F.WS) })).json().data.count;
            expect(count).toBe(list.pending.length);
            expect((await decide(F.users.viewer, id, "approve")).statusCode).toBe(403);
            expect((await decide(F.users.other, id, "approve", {}, F.WS2)).statusCode).toBe(404);
            expect((await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews?campaign_id=${REV}`, headers: F.H(F.users.other, F.WS2) })).statusCode).toBe(404);
            expect((await decide(F.users.admin, "not-an-id", "approve")).statusCode).toBe(404);
            expect((await decide(F.users.admin, id, "approve")).statusCode).toBe(200);
            expect((await decide(F.users.admin, id, "skip")).statusCode).toBe(409);
            expect((await decide(F.users.admin, id, "approve", { nope: 1 })).statusCode).toBe(400);
        });
    });

    describe("the follow-up cron", () => {
        const queue = () => ({ getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) });
        // the database is shared with other test files running at the same time: only this workspace's jobs count
        const jobFor = (q: any) => q.add.mock.calls.map((c: any[]) => c[1]).filter((j: any) => j.workspace_id === F.WS);
        const clean = async () => {
            await execute(`DELETE FROM leads WHERE workspace_id = ?`, [F.WS]);
            await execute(`DELETE FROM follow_up_ai_messages WHERE workspace_id = ?`, [F.WS]);
        };

        it("does not starve behind a lead that waits for review, marks AI jobs with sop_mode, and sends an approved text at its next cycle", async () => {
            await clean();
            const old = await F.lead(REV, { name: "Old Waiter", first_name: "Old", accepted_date: new Date(Date.now() - 20 * 86400000) });
            const fresh = await F.lead(REV, { name: "Fresh Lead", first_name: "Fresh", accepted_date: new Date(Date.now() - 5 * 86400000) });
            mocks.llm.mockResolvedValue(llmOk(GOOD("Old")));
            await send(old, {}, REV);
            expect((await row(old)).status).toBe("pending_review");
            const q1 = queue();
            const out = await runCron(null, q1, log);
            expect(out.success).toBe(true);
            expect(jobFor(q1).map((j: any) => j.lead_id)).toEqual([fresh]);
            expect(jobFor(q1)[0]).toMatchObject({ sop_mode: true, message_index: 0, campaign_id: REV });
            // the fresh lead is done, then the waiting one is approved: the cron picks it
            await execute(`UPDATE leads SET sent_follow_up_indexes = '[0,1]', status = 'messaged', process_step = 'completed' WHERE id = ?`, [fresh]);
            const q2 = queue();
            await runCron(null, q2, log);
            expect(jobFor(q2)).toEqual([]);
            await decide(F.users.member, (await row(old)).id, "approve");
            const q3 = queue();
            await runCron(null, q3, log);
            expect(jobFor(q3).map((j: any) => j.lead_id)).toEqual([old]);
            // and the job that follows sends the approved text
            expect((await send(old, {}, REV)).success).toBe(true);
            expect(sent).toHaveLength(1);
            expect(sent[0]).toBe((await row(old)).final_text);
        });

        it("leaves a lead alone while its next try is waiting, and skips leads that were skipped", async () => {
            await clean();
            const a = await F.lead(CAMP, { name: "Retry Lead", first_name: "Retry", accepted_date: new Date(Date.now() - 20 * 86400000) });
            const b = await F.lead(CAMP, { name: "Skipped Lead", first_name: "Skipped", accepted_date: new Date(Date.now() - 19 * 86400000) });
            const c = await F.lead(CAMP, { name: "Other Lead", first_name: "Other", accepted_date: new Date(Date.now() - 3 * 86400000) });
            mocks.llm.mockRejectedValue(transient());
            await send(a);
            mocks.llm.mockResolvedValue(llmOk());
            await execute(`INSERT INTO follow_up_ai_messages (id, workspace_id, lead_id, campaign_id, channel, step_index, mode, status, final_text, review_action) VALUES (UUID(), ?, ?, ?, 'linkedin', 0, 'ai', 'skipped', 'x', 'skipped')`, [F.WS, b, CAMP]);
            const q = queue();
            await runCron(null, q, log);
            expect(jobFor(q).map((j: any) => j.lead_id)).toEqual([c]);
        });

        it("skips and marks texts nobody reviewed in time when it starts, and never sends them", async () => {
            await clean();
            const lead = await F.lead(REV);
            await send(lead, {}, REV);
            await execute(`UPDATE follow_up_ai_messages SET created_at = DATE_SUB(NOW(3), INTERVAL 4 DAY) WHERE lead_id = ?`, [lead]);
            const q = queue();
            await runCron(null, q, log);
            expect(await row(lead)).toMatchObject({ status: "skipped", review_action: "expired" });
            expect(jobFor(q)).toEqual([]);
        });
    });

    describe("sender and lead tokens (the {{Sender ...}} bug)", () => {
        const TOKENS = "Hi {{first_name}} at {{company}}, I am {{Sender First Name}} ({{Sender Full Name}}, {{Sender Occupation}} at {{Sender Current Company}}). Saw you work on {{headline}} in {{location}}.";
        const FILLED_TOKENS = "Hi Jordan at Northwind, I am Priya (Priya Shah, Founder at Acme). Saw you work on Head of Sales at Northwind in Austin.";

        it("the send service fills the sender tokens of a template (it read acct.name, a column that does not exist)", async () => {
            const lead = await F.lead(CAMP);
            expect((await send(lead, { sop_mode: undefined, message: "Regards, {{Sender First Name}} {{Sender Full Name}}, {{Sender Occupation}} at {{Sender Current Company}}", message_index: 1 })).success).toBe(true);
            expect(sent[0]).toBe("Regards, Priya Priya Shah, Founder at Acme");
        });

        it("the follow-up cron fills the lead and sender tokens before it queues the message ({{company}} and every {{Sender ...}} token were empty)", async () => {
            await execute(`DELETE FROM leads WHERE workspace_id = ?`, [F.WS]);
            const tok = await F.campaign({ name: "Tokens", follow_up_messages: [{ message: TOKENS, delay: 1 }] });
            const lead = await F.lead(tok);
            const q = { getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) };
            await runCron(null, q, log);
            const job: any = (q.add.mock.calls as any[][]).map((c) => c[1]).filter((j: any) => j.workspace_id === F.WS);
            expect(job).toHaveLength(1);
            expect(job[0].lead_id).toBe(lead);
            expect(job[0].message).toBe(FILLED_TOKENS);
            expect(job[0].sop_mode).toBeUndefined();
        });

        it("the connection-note cron fills them too", async () => {
            const { runCronSendConnectionsJob } = await import("../queues/cron-send-connections.job.js");
            await execute(`DELETE FROM leads WHERE workspace_id = ?`, [F.WS]);
            const sheet = `${F.SHEET}-notes`;
            const note = await F.campaign({ name: "Notes", lead_sheet_id: sheet, message_template: "Hi {{first_name}} ({{headline}}), {{Sender First Name}} from {{Sender Current Company}}." });
            const lead = await F.lead(note, { lead_sheet_id: sheet, status: "profile_viewed", process_step: "connection_request", accepted_date: null, scheduled_for: new Date(Date.now() - 60000) });
            const q = { getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) };
            await runCronSendConnectionsJob(null, q, log);
            const jobs = (q.add.mock.calls as any[][]).map((c) => c[1]);
            const mine = jobs.find((j: any) => j.lead_id === lead);
            expect(mine?.message).toBe("Hi Jordan (Head of Sales at Northwind), Priya from Acme.");
        });
    });
});
