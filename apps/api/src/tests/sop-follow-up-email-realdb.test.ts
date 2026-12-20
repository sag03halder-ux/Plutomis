/**
 * "Pluto follow-ups" for EMAIL follow-ups on a real database (migrations 103 and 104), through the real email follow-up cron, the real
 * service and the real routes. Only the model and the email queue are faked.
 *
 * The email cron has no claim of its own (it enqueues, then marks the lead), so the audit row is the claim: it is created before the model is asked,
 * the cron claims the hand-over to the email queue with a conditional UPDATE before it enqueues, gives the claim back when the enqueue fails, and
 * does only the bookkeeping (never a second email) when a text was handed over earlier but the lead was not marked.
 *
 * Skipped unless SOP_FOLLOWUP_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with migrations through 104.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GOOD_EMAIL_BODY, GOOD_EMAIL_SUBJECT, llmOk, sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.SOP_FOLLOWUP_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ llm: vi.fn(), profile: vi.fn(), posts: vi.fn(), sendMail: vi.fn(), groq: vi.fn() }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../services/bot/llm.js", async (importOriginal) => ({ ...((await importOriginal()) as any), groqLlm: (req: any) => mocks.llm(req) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: (...a: any[]) => mocks.posts(...a), fetchLinkedInProfile: (...a: any[]) => mocks.profile(...a), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: (...a: any[]) => mocks.groq(...a) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: (...a: any[]) => mocks.sendMail(...a) }) } }));

const transient = () => Object.assign(new Error("Model call failed: 503 Service Unavailable"), { retryable: true });

describe.skipIf(!URL_)("SOP email follow-ups (real database)", () => {
    let execute: any, query: any, queryOne: any, closePool: any, runEmailCron: any, sendEmail: any, app: any;
    let F: Fixture;
    let EA: string;
    let SHEET: string;
    let CAMP: string;
    let REV: string;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const STEP = { mode: "ai_sop", subject: "Following up with you", message: "Hi {{first_name}}, following up on my note. Happy to share details.", delay: 1 };
    const FALLBACK_BODY = "Hi Jordan, following up on my note. Happy to share details.";
    const reply = () => llmOk(GOOD_EMAIL_BODY, undefined, GOOD_EMAIL_SUBJECT);
    const queue = () => ({ add: vi.fn(async (..._a: any[]) => ({})) });
    const jobs = (q: any) => q.add.mock.calls.map((c: any[]) => c[1]);
    const tick = (q: any) => runEmailCron(null, null, log, q);
    const row = async (leadId: string) => (await F.rows(leadId, "email"))[0];
    const addLead = (campaign: string, over: Record<string, any> = {}) => F.lead(campaign, { lead_sheet_id: SHEET, email: `lead-${randomUUID().slice(0, 6)}@example.test`, ...over });
    const decide = (user: string, id: string, action: string, payload: any = {}) => app.inject({ method: "POST", url: `/api/v1/follow-ups/reviews/${id}/${action}`, headers: F.H(user, F.WS), payload });
    const reset = async () => {
        await execute(`DELETE FROM leads WHERE workspace_id = ?`, [F.WS]);
        await execute(`DELETE FROM follow_up_ai_messages WHERE workspace_id = ?`, [F.WS]);
        await execute(`UPDATE email_accounts SET sent_today = 0, last_sent_at = NULL WHERE id = ?`, [EA]);
    };

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ runCronHandleEmailLeadsJob: runEmailCron } = await import("../queues/cron-handle-email-leads.job.js"));
        ({ sendEmail } = await import("../services/send-email.service.js"));
        F = sopFixture("sope", { execute, query, queryOne });
        await F.seed();
        SHEET = `${F.SHEET}-email`;
        EA = randomUUID();
        await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, status, daily_limit) VALUES (?, ?, ?, 'Priya Mail', 'smtp', 'priya@example.test', 'active', 100)`, [EA, F.WS, F.users.admin]);
        const base = { lead_sheet_id: SHEET, enable_email: 1, email_account_id: EA };
        CAMP = await F.campaign({ ...base, name: "Email AI", email_follow_up_messages: [STEP, { subject: "Second", message: "Plain second email", delay: 2 }] });
        REV = await F.campaign({ ...base, name: "Email AI reviewed", lead_sheet_id: `${SHEET}-rev`, email_follow_up_messages: [{ ...STEP, review_before_send: true }] });
        app = await F.app();
    });
    afterAll(async () => {
        await F?.cleanup();
        await app?.close();
        await closePool?.();
    });
    beforeEach(async () => {
        await reset();
        mocks.llm.mockReset();
        mocks.llm.mockResolvedValue(reply());
        mocks.profile.mockReset();
        mocks.posts.mockReset();
        mocks.profile.mockResolvedValue({ summary: "I build outbound teams.", public_identifier: "jordan-lee" });
        mocks.posts.mockResolvedValue({ items: [] });
        mocks.sendMail.mockReset();
        mocks.groq.mockReset();
        mocks.sendMail.mockResolvedValue({ messageId: "<m1@test>" });
        await F.tagDoc(true);
    });

    it("writes subject and body for the lead, claims the hand-over, enqueues exactly that, and marks the lead", async () => {
        const lead = await addLead(CAMP);
        const q = queue();
        await tick(q);
        expect(q.add).toHaveBeenCalledTimes(1);
        expect(jobs(q)[0]).toMatchObject({ email_account_id: EA, lead_id: lead, campaign_id: CAMP, subject: GOOD_EMAIL_SUBJECT, body: GOOD_EMAIL_BODY });
        const prompt = JSON.stringify(mocks.llm.mock.calls[0]![0].messages);
        expect(prompt).toContain("follow-up email (a subject and a body)");
        expect(prompt).toContain("Offer a free 15 minute pipeline review");
        expect(await row(lead)).toMatchObject({ channel: "email", mode: "ai", status: "ready", final_subject: GOOD_EMAIL_SUBJECT, final_text: GOOD_EMAIL_BODY, fallback_text: FALLBACK_BODY, step_index: 0 });
        expect((await row(lead)).claimed_at).toBeTruthy();
        expect((await row(lead)).sent_at).toBeTruthy();
        expect(JSON.parse((await queryOne(`SELECT email_follow_up_indexes e FROM leads WHERE id = ?`, [lead])).e)).toEqual([0]);
        // the next tick does nothing for this step
        const q2 = queue();
        await tick(q2);
        expect(jobs(q2).filter((j: any) => j.lead_id === lead)).toEqual([]);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
    });

    it("two ticks at the same moment enqueue ONE email and ask the model once", async () => {
        const lead = await addLead(CAMP);
        mocks.llm.mockImplementation(async () => {
            await new Promise((r) => setTimeout(r, 120));
            return reply();
        });
        const q = queue();
        await Promise.all([tick(q), tick(q)]);
        expect(jobs(q).filter((j: any) => j.lead_id === lead)).toHaveLength(1);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
        expect(await F.rows(lead, "email")).toHaveLength(1);
    });

    it("a hand-over that already happened (the lead update had failed) only does the bookkeeping, never a second email", async () => {
        const lead = await addLead(CAMP);
        await tick(queue());
        await execute(`UPDATE leads SET email_follow_up_indexes = NULL, last_follow_up_date = DATE_SUB(NOW(3), INTERVAL 3 DAY) WHERE id = ?`, [lead]); // as if the update after the hand-over had failed
        const q = queue();
        await tick(q);
        expect(jobs(q).filter((j: any) => j.lead_id === lead)).toEqual([]);
        expect(JSON.parse((await queryOne(`SELECT email_follow_up_indexes e FROM leads WHERE id = ?`, [lead])).e)).toEqual([0]);
        expect(mocks.llm).toHaveBeenCalledTimes(1);
    });

    it("an enqueue that fails gives the claim back, and the next tick sends the SAME stored text without asking the model again", async () => {
        const lead = await addLead(CAMP);
        const bad = { add: vi.fn(async () => { throw new Error("redis down"); }) };
        await tick(bad);
        expect(await row(lead)).toMatchObject({ status: "ready", claimed_at: null, sent_at: null });
        const q = queue();
        await tick(q);
        expect(jobs(q)[0]).toMatchObject({ lead_id: lead, subject: GOOD_EMAIL_SUBJECT, body: GOOD_EMAIL_BODY });
        expect(mocks.llm).toHaveBeenCalledTimes(1);
    });

    it("a failed gate sends the step's own subject and body, and records why (here an invented number in the subject)", async () => {
        mocks.llm.mockResolvedValue(llmOk(GOOD_EMAIL_BODY, undefined, "Grow pipeline 300 percent"));
        const lead = await addLead(CAMP);
        const q = queue();
        await tick(q);
        expect(jobs(q)[0]).toMatchObject({ lead_id: lead, subject: "Following up with you", body: FALLBACK_BODY });
        expect(await row(lead)).toMatchObject({ mode: "fallback", status: "ready", fallback_reason: "ungrounded_number" });
        expect(mocks.llm).toHaveBeenCalledTimes(2);
    });

    it("no SOP: the template goes out and the model is not asked", async () => {
        await F.tagDoc(false);
        const lead = await addLead(CAMP);
        const q = queue();
        await tick(q);
        expect(jobs(q)[0]).toMatchObject({ lead_id: lead, subject: "Following up with you", body: FALLBACK_BODY });
        expect(await row(lead)).toMatchObject({ mode: "fallback", fallback_reason: "no_sop" });
        expect(mocks.llm).not.toHaveBeenCalled();
    });

    it("a temporary failure enqueues nothing and is retried; after 3 attempts the template goes out", async () => {
        mocks.llm.mockRejectedValue(transient());
        const lead = await addLead(CAMP);
        const q = queue();
        await tick(q);
        expect(q.add).not.toHaveBeenCalled();
        expect(await row(lead)).toMatchObject({ status: "attempting", attempts: 1 });
        const q2 = queue();
        await tick(q2); // its next try is not due: left alone, the model is not asked
        expect(q2.add).not.toHaveBeenCalled();
        expect(mocks.llm).toHaveBeenCalledTimes(1);
        for (let i = 0; i < 2; i++) {
            await execute(`UPDATE follow_up_ai_messages SET next_attempt_at = DATE_SUB(NOW(3), INTERVAL 1 SECOND) WHERE lead_id = ?`, [lead]);
            await tick(q);
        }
        expect(jobs(q)).toHaveLength(1);
        expect(jobs(q)[0]).toMatchObject({ lead_id: lead, subject: "Following up with you", body: FALLBACK_BODY });
        expect(await row(lead)).toMatchObject({ mode: "fallback", status: "ready", fallback_reason: "model_error", attempts: 3 });
    });

    it("review: the AI email waits, the cron moves on to other leads, and an approved or edited email is enqueued at the next tick", async () => {
        const sheet = `${SHEET}-rev`;
        const waiter = await F.lead(REV, { lead_sheet_id: sheet, name: "Jordan Lee", email: "waiter@example.test", accepted_date: new Date(Date.now() - 20 * 86400000) });
        const q = queue();
        await tick(q);
        expect(q.add).not.toHaveBeenCalled();
        expect(await row(waiter)).toMatchObject({ status: "pending_review", final_subject: GOOD_EMAIL_SUBJECT });
        // the list has the subject and body, and a person edits both
        const list = (await app.inject({ method: "GET", url: `/api/v1/follow-ups/reviews?campaign_id=${REV}`, headers: F.H(F.users.member, F.WS) })).json().data;
        expect(list.pending[0]).toMatchObject({ channel: "email", subject: GOOD_EMAIL_SUBJECT, text: GOOD_EMAIL_BODY, fallback_subject: "Following up with you", fallback_text: FALLBACK_BODY });
        // a second lead of the same account is not starved behind the waiting one
        const other = await F.lead(REV, { lead_sheet_id: sheet, name: "Jordan Lee", email: "other@example.test", accepted_date: new Date(Date.now() - 2 * 86400000) });
        const q2 = queue();
        await tick(q2);
        expect(q2.add).not.toHaveBeenCalled(); // it also waits for review: its text was just written
        expect((await row(other)).status).toBe("pending_review");
        expect(mocks.llm).toHaveBeenCalledTimes(2);
        const bad = await decide(F.users.member, (await row(waiter)).id, "approve", { text: "Hi Jordan, edited", subject: "" });
        expect([bad.statusCode, bad.json().error.code]).toEqual([422, "empty_subject"]);
        const ok = await decide(F.users.member, (await row(waiter)).id, "approve", { text: "Hi Jordan, my own words.", subject: "My own subject" });
        expect(ok.json().data).toMatchObject({ review_action: "edited", subject: "My own subject" });
        const q3 = queue();
        await tick(q3);
        expect(jobs(q3)).toHaveLength(1);
        expect(jobs(q3)[0]).toMatchObject({ lead_id: waiter, subject: "My own subject", body: "Hi Jordan, my own words." });
        expect(await row(waiter)).toMatchObject({ original_text: GOOD_EMAIL_BODY, original_subject: GOOD_EMAIL_SUBJECT });
        expect(mocks.llm).toHaveBeenCalledTimes(2);
    });

    it("email on but no email steps: no email at all, the LinkedIn follow-ups are never emailed (2026-11-16)", async () => {
        for (const emailSteps of ["[]", null]) {
            const borrow = await F.campaign({ lead_sheet_id: `${SHEET}-b${emailSteps ? "1" : "2"}`, enable_email: 1, email_account_id: EA, name: `No email steps ${emailSteps}`, follow_up_messages: [STEP], email_follow_up_messages: emailSteps });
            const lead = await F.lead(borrow, { lead_sheet_id: `${SHEET}-b${emailSteps ? "1" : "2"}`, email: `b${emailSteps ? "1" : "2"}@example.test` });
            const q = queue();
            await tick(q);
            expect(jobs(q).find((j: any) => j.lead_id === lead)).toBeUndefined();
            expect(mocks.llm).not.toHaveBeenCalled();
            expect(await F.rows(lead, "email")).toHaveLength(0);
        }
    });

    it("a dry run writes nothing and asks nothing", async () => {
        const lead = await addLead(CAMP);
        const out = await runEmailCron(null, null, log, queue(), { dryRun: true });
        expect(out.dry_run).toBe(true);
        expect(mocks.llm).not.toHaveBeenCalled();
        expect(await F.rows(lead, "email")).toHaveLength(0);
    });

    it("the preview of an email step returns a subject and the fallback subject", async () => {
        const lead = await addLead(CAMP);
        const res = await app.inject({
            method: "POST", url: "/api/v1/follow-ups/ai-preview", headers: F.H(F.users.member, F.WS),
            payload: { campaign_id: CAMP, lead_id: lead, step_index: 0, channel: "email", step: { message: STEP.message, subject: STEP.subject } },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json().data).toMatchObject({ source: "ai", subject: GOOD_EMAIL_SUBJECT, text: GOOD_EMAIL_BODY, fallback_subject: "Following up with you", fallback_text: FALLBACK_BODY });
        expect(await F.rows(lead, "email")).toHaveLength(0);
    });

    describe("sender and lead tokens in the email send (regression)", () => {
        it("fills the lead tokens that were empty ({{Lead Time at Company}}, {{Lead Job Title}}) and the sender name from the email account", async () => {
            const lead = await addLead(CAMP, { time_at_current_company: "3 years" });
            const out = await sendEmail(null, {
                email_account_id: EA, to_address: "jordan@example.test", lead_id: lead, campaign_id: CAMP,
                subject: "{{Lead Job Title}} at {{company}}", body: "Hi {{first_name}}, {{Lead Time at Company}} at {{Lead Company Name}}.\n\nRegards, {{Sender First Name}} ({{Sender Full Name}})",
            }, log);
            expect(out.success).toBe(true);
            const mail = mocks.sendMail.mock.calls[0]![0];
            expect(mail.subject).toBe("Head of Sales at Northwind");
            expect(mail.html).toContain("Hi Jordan, 3 years at Northwind.");
            expect(mail.html).toContain("Regards, Priya (Priya Mail)");
        });
    });

    describe("email follow-ups that are not written by AI use every variable and AI tag, like LinkedIn", () => {
        const emailStep = {
            subject: "{{Lead First Name}}, quick one about {{company}}",
            message: "Hi {{first_name}} {{last_name}}, I saw you are {{headline}} at {{Lead Company Name}}.\n{{AI:opener:Write one friendly sentence}}\nBest,\n{{Sender First Name}} ({{Sender Occupation}})",
            delay: 0,
        };
        it("replaces the variables the editor offers and writes the AI tag, instead of sending the braces as they are", async () => {
            const eCamp = await F.campaign({ name: "Email tokens", lead_sheet_id: `${SHEET}-tok`, enable_email: 1, email_account_id: EA, email_follow_up_messages: [emailStep] });
            const lead = await addLead(eCamp, { lead_sheet_id: `${SHEET}-tok`, email: "jordan@northwind.example" });
            mocks.groq.mockResolvedValue({ generatedText: "Your team has been busy lately." });
            const q = queue();
            await tick(q);
            const job = jobs(q).find((j: any) => j.lead_id === lead);
            expect(job).toBeTruthy();
            expect(job.subject).toBe("Jordan, quick one about Northwind");
            expect(job.body).toBe("Hi Jordan Lee, I saw you are Head of Sales at Northwind at Northwind.\nYour team has been busy lately.\nBest,\nPriya (Founder)");
            expect(job.body).not.toMatch(/\{\{|\}\}/);
            expect(mocks.llm).not.toHaveBeenCalled(); // a plain template step never asks the SOP writer
        });
        it("an empty first name leaves no stray space or comma in the greeting", async () => {
            const eCamp = await F.campaign({ name: "Email empty name", lead_sheet_id: `${SHEET}-tok2`, enable_email: 1, email_account_id: EA, email_follow_up_messages: [{ subject: "Hello", message: "Hi {{first_name}}, did you see my note?", delay: 0 }] });
            const lead = await addLead(eCamp, { lead_sheet_id: `${SHEET}-tok2`, email: "x@northwind.example", name: "", first_name: "", last_name: "" });
            const q = queue();
            await tick(q);
            expect(jobs(q).find((j: any) => j.lead_id === lead).body).toBe("Hi, did you see my note?");
        });
    });
});
