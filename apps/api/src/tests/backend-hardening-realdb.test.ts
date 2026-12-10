/**
 * Backend hardening on a real database: the relation webhook is scoped to the account that received the event, a duplicate or stale queued
 * connection request / email sends nothing, and two overlapping email ticks queue the same step once.
 *
 * Skipped unless HARDENING_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied. It writes rows for two
 * test workspaces (hb-ws-a, hb-ws-b) and deletes them again: never point it at a real database. Only Unipile, SMTP and the queue are faked.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.HARDENING_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ invite: vi.fn(), sendMail: vi.fn(), increment: vi.fn() }));
vi.mock("../lib/unipile.js", () => ({ sendLinkedInInvite: (...a: any[]) => mocks.invite(...a), unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: (...a: any[]) => mocks.sendMail(...a) }) } }));

describe.skipIf(!URL_)("backend hardening on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let handleRelationWebhook: any, sendConnectionRequest: any, runConnect: any, runEmailCron: any, runEmailSendJob: any, enqueueEmailSend: any;
    let F: Fixture;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const SHEET_CONN = `sheet-hb-conn-${randomUUID().slice(0, 6)}`;
    const SHEET_EMAIL = `sheet-hb-email-${randomUUID().slice(0, 6)}`;
    let ACC2: string, ACC_B: string, CONN: string, EA: string, ECAMP: string;

    /** a queue that behaves like BullMQ for ids: the first job with an id wins, a repeat is ignored */
    const dedupQueue = () => {
        const jobs = new Map<string, any>();
        return { jobs, getJobCounts: async () => ({ waiting: 0 }), getWaitingCount: async () => 0, add: vi.fn(async (name: string, data: any, opts: any) => { if (!jobs.has(opts.jobId)) jobs.set(opts.jobId, { name, data, opts }); return jobs.get(opts.jobId); }) };
    };
    const lead = (id: string) => queryOne(`SELECT * FROM leads WHERE id = ?`, [id]);
    const connLead = (over: Record<string, any> = {}) => F.lead(CONN, { lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null, ...over });
    const emailLead = (over: Record<string, any> = {}) => F.lead(ECAMP, { lead_sheet_id: SHEET_EMAIL, email: `lead-${randomUUID().slice(0, 6)}@example.test`, accepted_date: new Date(Date.now() - 20 * 86400000), ...over });

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ handleRelationWebhook } = await import("../services/relation-webhook.service.js"));
        ({ sendConnectionRequest } = await import("../services/send-connection-request.service.js"));
        ({ runCronSendConnectionsJob: runConnect } = await import("../queues/cron-send-connections.job.js"));
        ({ runCronHandleEmailLeadsJob: runEmailCron } = await import("../queues/cron-handle-email-leads.job.js"));
        ({ runEmailSendJob, enqueueEmailSend } = await import("../queues/email-send.job.js"));
        F = sopFixture("hb", { execute, query, queryOne });
        await F.seed();
        ACC2 = randomUUID();
        ACC_B = randomUUID();
        // a second account in the same workspace, and an account in the other workspace
        for (const [id, ws] of [[ACC2, F.WS], [ACC_B, F.WS2]]) {
            await execute(`INSERT INTO linkedin_accounts (id, workspace_id, account_id, provider_id, user_id, account_name, status) VALUES (?, ?, ?, ?, ?, 'Other Account', 'active')`, [id, ws, `uni-${id.slice(0, 8)}`, `prov-${id.slice(0, 8)}`, F.users.admin]);
        }
        CONN = await F.campaign({ name: "Hardening note", lead_sheet_id: SHEET_CONN, message_template: "Hi {{first_name}}" });
        EA = randomUUID();
        await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, status, daily_limit) VALUES (?, ?, ?, 'Mail', 'smtp', 'sender@example.test', 'active', 100)`, [EA, F.WS, F.users.admin]);
        ECAMP = await F.campaign({ name: "Hardening email", lead_sheet_id: SHEET_EMAIL, enable_email: 1, email_account_id: EA, email_follow_up_messages: [{ subject: "Hello {{first_name}}", message: "Hi {{first_name}}, quick note.", delay: 1 }] });
        mocks.increment.mockResolvedValue({ success: true });
    }, 120_000);
    afterAll(async () => {
        if (!execute) return;
        await F?.cleanup();
        await closePool?.();
    }, 60_000);
    beforeEach(async () => {
        vi.clearAllMocks();
        mocks.invite.mockReset();
        mocks.invite.mockResolvedValue({ ok: true, status: 201, data: { invitation_id: "inv-1" } });
        mocks.sendMail.mockReset();
        mocks.sendMail.mockResolvedValue({ messageId: "<m1@test>" });
        await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]);
        await execute(`UPDATE campaigns SET status = 'active' WHERE id IN (?, ?)`, [CONN, ECAMP]);
        await execute(`UPDATE email_accounts SET status = 'active', sent_today = 0, last_sent_at = NULL WHERE id = ?`, [EA]);
        await execute(`UPDATE linkedin_accounts SET status = 'active' WHERE id = ?`, [F.ACC]);
    });

    describe("relation webhook is scoped to the account that received the event", () => {
        const PROFILE = "ACoAAA-shared-person";
        const event = (accountRef: string) => ({ event: "new_relation", account_id: accountRef, user_provider_id: PROFILE, user_full_name: "Someone Real" });
        const sent = (over: Record<string, any>) => ({ profile_id: PROFILE, status: "connection_sent", process_step: "wait_acceptance", ...over });

        it("accepts only the lead of the receiving workspace when the same person is a lead in two workspaces", async () => {
            const mine = await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN }));
            const theirs = await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN, workspace_id: F.WS2, assigned_account_id: ACC_B }));
            const out = await handleRelationWebhook(null, event(`uni-${F.RUN}`), log);
            expect(out.updated).toBe(1);
            expect((await lead(mine)).status).toBe("accepted");
            expect((await lead(mine)).connection_status).toBe("connected");
            expect((await lead(theirs)).status).toBe("connection_sent");
            // and the other way round
            const out2 = await handleRelationWebhook(null, event(`uni-${ACC_B.slice(0, 8)}`), log);
            expect(out2.updated).toBe(1);
            expect((await lead(theirs)).status).toBe("accepted");
        });
        it("does not touch a lead of the same workspace that belongs to another account", async () => {
            const other = await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN, assigned_account_id: ACC2 }));
            const out = await handleRelationWebhook(null, event(`uni-${F.RUN}`), log);
            expect(out.message).toBe("No lead found");
            expect((await lead(other)).status).toBe("connection_sent");
        });
        it("updates EVERY matching lead of that account (the person is in two of its campaigns), not one random row", async () => {
            const sheet2 = `sheet-hb-two-${randomUUID().slice(0, 6)}`;
            const a = await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN }));
            const b = await F.lead(CONN, sent({ lead_sheet_id: sheet2 }));
            const out = await handleRelationWebhook(null, event(F.ACC), log); // the internal id works too
            expect(out.updated).toBe(2);
            expect((await lead(a)).status).toBe("accepted");
            expect((await lead(b)).status).toBe("accepted");
        });
        it("writes nothing for an unknown or missing account, and leaves an ignored lead alone", async () => {
            const a = await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN }));
            expect((await handleRelationWebhook(null, event("no-such-account"), log)).message).toBe("Unknown account");
            expect((await handleRelationWebhook(null, { event: "new_relation", user_provider_id: PROFILE }, log)).message).toBe("Unknown account");
            expect((await lead(a)).status).toBe("connection_sent");
            await execute(`UPDATE leads SET status = 'ignored', process_step = 'ignored' WHERE id = ?`, [a]);
            expect((await handleRelationWebhook(null, event(F.ACC), log)).message).toBe("Lead is ignored");
            expect((await lead(a)).status).toBe("ignored");
        });
        it("keeps the person's name out of the log", async () => {
            await F.lead(CONN, sent({ lead_sheet_id: SHEET_CONN }));
            log.info.mockClear();
            await handleRelationWebhook(null, event(F.ACC), log);
            expect(JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls])).not.toContain("Someone Real");
        });
    });

    describe("queued connection requests", () => {
        const job = (leadId: string, over: Record<string, any> = {}) => ({ lead_id: leadId, profile_id: "p-1", account_id: `uni-${F.RUN}`, campaign_id: CONN, message: "Hi", ...over });

        it("the cron queues the same lead in the same state under the SAME job id, so a second tick adds nothing", async () => {
            const l = await connLead();
            const q = dedupQueue();
            await runConnect(null, q, log);
            await runConnect(null, q, log);
            expect(q.add).toHaveBeenCalledTimes(2);
            expect(q.jobs.size).toBe(1);
            const [id] = [...q.jobs.keys()];
            expect(id).toMatch(new RegExp(`^send-connection-${l}-connection_request-\\d+$`));
            expect([...q.jobs.values()][0].data).toMatchObject({ lead_id: l, campaign_id: CONN });
        });
        it("a lead that moved on (its updated_at changed after a temporary failure) gets a NEW id, so it is not blocked", async () => {
            const l = await connLead();
            const q = dedupQueue();
            await runConnect(null, q, log);
            await execute(`UPDATE leads SET updated_at = ? WHERE id = ?`, [new Date(Date.now() + 60_000), l]);
            await runConnect(null, q, log);
            expect(q.jobs.size).toBe(2);
        });
        it("a failed job with the same id is cleared so the retry can queue", async () => {
            await connLead();
            const q: any = dedupQueue();
            const remove = vi.fn();
            q.getJob = vi.fn(async () => ({ isFailed: async () => true, remove }));
            await runConnect(null, q, log);
            expect(remove).toHaveBeenCalledTimes(1);
        });
        it("a duplicate job sends nothing: the first one invites, the second finds the lead already at connection_sent", async () => {
            const l = await connLead();
            const first = await sendConnectionRequest(null, job(l), log, { fromQueue: true });
            const second = await sendConnectionRequest(null, job(l), log, { fromQueue: true });
            expect(first.success).toBe(true);
            expect(second).toMatchObject({ success: false, skipped: true, skip_reason: "stale_job", stale_reason: "lead_not_waiting_for_connection_request" });
            expect(mocks.invite).toHaveBeenCalledTimes(1);
            expect(log.info.mock.calls.some((c) => String(c[1]).includes("Stale queued job dropped"))).toBe(true);
        });
        it("a job that was queued before the campaign was paused sends nothing", async () => {
            const l = await connLead();
            await execute(`UPDATE campaigns SET status = 'paused' WHERE id = ?`, [CONN]);
            const out = await sendConnectionRequest(null, job(l), log, { fromQueue: true });
            expect(out).toMatchObject({ skipped: true, skip_reason: "stale_job", stale_reason: "campaign_not_active" });
            expect(mocks.invite).not.toHaveBeenCalled();
            expect((await lead(l)).status).toBe("profile_viewed"); // untouched: it goes out when the campaign resumes
        });
        it("a job for an account that is no longer active, or no longer the lead's account, sends nothing", async () => {
            const l = await connLead();
            await execute(`UPDATE linkedin_accounts SET status = 'disconnected' WHERE id = ?`, [F.ACC]);
            expect((await sendConnectionRequest(null, job(l), log, { fromQueue: true })).stale_reason).toBe("account_not_active");
            await execute(`UPDATE linkedin_accounts SET status = 'active' WHERE id = ?`, [F.ACC]);
            await execute(`UPDATE leads SET assigned_account_id = ? WHERE id = ?`, [ACC2, l]);
            expect((await sendConnectionRequest(null, job(l), log, { fromQueue: true })).stale_reason).toBe("lead_assigned_to_another_account");
            expect(mocks.invite).not.toHaveBeenCalled();
        });
        it("a job for a lead that replied, was ignored or whose campaign was deleted sends nothing", async () => {
            for (const over of [{ status: "replied" }, { status: "ignored", process_step: "ignored" }, { process_step: "follow_up_message" }]) {
                const l = await connLead(over);
                const out = await sendConnectionRequest(null, job(l), log, { fromQueue: true });
                expect(out.skipped, JSON.stringify(over)).toBe(true);
            }
            const l = await connLead();
            expect((await sendConnectionRequest(null, job(l, { campaign_id: randomUUID() }), log, { fromQueue: true })).stale_reason).toBe("campaign_not_found");
            expect(mocks.invite).not.toHaveBeenCalled();
        });
        it("the manual send route (no queue) is unchanged: it does not apply the queue's expected-state check", async () => {
            const l = await connLead({ status: "pending", process_step: "pending" });
            const out = await sendConnectionRequest(null, job(l), log);
            expect(out.success).toBe(true);
            expect(mocks.invite).toHaveBeenCalledTimes(1);
        });
    });

    describe("email follow-ups", () => {
        const cronOnce = (q: any) => runEmailCron(null, null, log, q);

        it("two overlapping ticks queue the step ONCE (the step is claimed before it is queued)", async () => {
            const l = await emailLead();
            const q = dedupQueue();
            const slow = { ...q, add: vi.fn(async (...a: any[]) => { await new Promise((r) => setTimeout(r, 50)); return (q.add as any)(...a); }), getJob: undefined };
            await Promise.all([cronOnce(slow), cronOnce(slow)]);
            expect((slow.add as any).mock.calls.length).toBe(1);
            expect(JSON.parse((await lead(l)).email_follow_up_indexes)).toEqual([0]);
        });
        it("queues under one id per lead and step, with the step in the job", async () => {
            const l = await emailLead();
            const q = dedupQueue();
            await cronOnce(q);
            const [id] = [...q.jobs.keys()];
            expect(id).toBe(`email-send-${l}-0`);
            expect([...q.jobs.values()][0].data).toMatchObject({ lead_id: l, campaign_id: ECAMP, step_index: 0 });
            // the same step offered again (as if the claim had been lost) makes no second job
            await enqueueEmailSend(q, [...q.jobs.values()][0].data, log);
            expect(q.jobs.size).toBe(1);
        });
        it("a failed enqueue gives the step AND the timing back, so the lead is still due", async () => {
            const l = await emailLead();
            const before = await lead(l);
            const q: any = { getWaitingCount: async () => 0, add: vi.fn(async () => { throw new Error("redis down"); }) };
            await cronOnce(q);
            const after = await lead(l);
            expect(after.email_follow_up_indexes ?? null).toBe(before.email_follow_up_indexes ?? null);
            expect(after.last_follow_up_date ?? null).toBe(before.last_follow_up_date ?? null);
            const q2 = dedupQueue();
            await cronOnce(q2);
            expect(q2.jobs.size).toBe(1);
        });
        it("no email address reaches the info log of the cron or the job", async () => {
            const l = await emailLead({ email: "very.private@example.test" });
            log.info.mockClear();
            const q = dedupQueue();
            await cronOnce(q);
            const data = [...q.jobs.values()][0].data;
            await runEmailSendJob(null, { id: "j1", attemptsMade: 0, opts: {}, data }, log, {});
            const logged = JSON.stringify([...log.info.mock.calls, ...log.warn.mock.calls, ...log.error.mock.calls]);
            expect(logged).not.toContain("very.private");
            expect(logged).not.toContain("sender@example.test");
            expect(l).toBeTruthy();
        });
        it("the worker drops a job queued before the campaign was paused: nothing is sent and the step is given back", async () => {
            const l = await emailLead();
            const q = dedupQueue();
            await cronOnce(q);
            const data = [...q.jobs.values()][0].data;
            expect(JSON.parse((await lead(l)).email_follow_up_indexes)).toEqual([0]);
            await execute(`UPDATE campaigns SET status = 'paused' WHERE id = ?`, [ECAMP]);
            const out = await runEmailSendJob(null, { id: "j1", attemptsMade: 0, opts: {}, data }, log, {});
            expect(out).toMatchObject({ skipped: true, skip_reason: "stale_job", stale_reason: "campaign_not_active" });
            expect(mocks.sendMail).not.toHaveBeenCalled();
            expect(JSON.parse((await lead(l)).email_follow_up_indexes)).toEqual([]);
            // after the campaign resumes the step is offered again
            await execute(`UPDATE campaigns SET status = 'active' WHERE id = ?`, [ECAMP]);
            const q2 = dedupQueue();
            await cronOnce(q2);
            expect(q2.jobs.size).toBe(1);
        });
        it("the worker drops a job for a lead that replied meanwhile, or an account that was paused", async () => {
            const l = await emailLead();
            const q = dedupQueue();
            await cronOnce(q);
            const data = [...q.jobs.values()][0].data;
            await execute(`UPDATE leads SET status = 'replied' WHERE id = ?`, [l]);
            expect((await runEmailSendJob(null, { id: "j", attemptsMade: 0, opts: {}, data }, log, {})).stale_reason).toBe("lead_no_longer_due");
            await execute(`UPDATE leads SET status = 'accepted' WHERE id = ?`, [l]);
            await execute(`UPDATE email_accounts SET status = 'paused' WHERE id = ?`, [EA]);
            expect((await runEmailSendJob(null, { id: "j", attemptsMade: 0, opts: {}, data }, log, {})).stale_reason).toBe("account_not_active");
            expect(mocks.sendMail).not.toHaveBeenCalled();
        });
        it("a live job still sends exactly one email", async () => {
            await emailLead();
            const q = dedupQueue();
            await cronOnce(q);
            const data = [...q.jobs.values()][0].data;
            const out = await runEmailSendJob(null, { id: "j", attemptsMade: 0, opts: {}, data }, log, {});
            expect(out.success).toBe(true);
            expect(mocks.sendMail).toHaveBeenCalledTimes(1);
        });
    });
});
