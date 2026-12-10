/**
 * Attachments of outgoing messages on a REAL database (migration 116), through the real services, crons and routes. Only the outside world is faked:
 * R2 is a Map, Unipile and SMTP are recorded (nothing is sent anywhere).
 *
 * Skipped unless ATTACHMENTS_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema, baseline 28, every migration through 116 and
 * 28-lead-ignore.sql applied. Never point it at a real database: it deletes the rows of two test workspaces.
 *
 * Checks:
 *   - migration 116 re-runs without error and keeps its data;
 *   - LinkedIn follow-up: the Unipile multipart call carries the file (`attachments` part: name, type, exact bytes), the lead is marked sent, a hold is cleared;
 *     a deleted file, a file grown past the limit, a file of another workspace, an object missing from R2 and a Unipile 415 each leave the message UNSENT,
 *     the follow-up index free, a hold row and one notice; the cron then leaves that lead alone for the cool-off and offers the others;
 *   - email campaign step: the cron puts references (not bytes) in the job, the sender reads the file and nodemailer gets it; a deleted file holds the step;
 *   - inbox composer: tenant check at queue time, the provider call (SMTP and Unipile) carries the files, a file deleted in the undo window blocks the send;
 *   - campaign and template saves: foreign file, connection note, size and type rules, and the stored list is rewritten from Files;
 *   - routes: config and check;
 *   - the hold notice: ONE summary per campaign, channel and reason per 24 hours, however many leads are held, with the count ("12 leads are waiting ...");
 *   - where a file is used (Files delete confirmation): templates, campaign steps, queued emails, the pitch deck, scoped to the workspace;
 *   - LinkedIn inbox replies with files: the Unipile multipart call, own-workspace files only, refusals send nothing.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.ATTACHMENTS_TEST_DATABASE_URL;
const MB = 1024 * 1024;

const h = vi.hoisted(() => ({ store: new Map<string, { bytes: Buffer; type: string }>(), sendMail: vi.fn(), fetch: vi.fn() }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../lib/cron-delay.js", async (orig) => ({ ...(await orig<typeof import("../lib/cron-delay.js")>()), applyCronDelay: async () => {} }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: (...a: any[]) => h.sendMail(...a) }) } }));
vi.mock("../lib/r2-sign.js", async (orig) => ({
    ...(await orig<typeof import("../lib/r2-sign.js")>()),
    r2PutObject: async (_r2: any, key: string, bytes: Buffer, type: string) => { h.store.set(key, { bytes, type }); },
    r2DeleteObject: async (_r2: any, key: string) => h.store.delete(key),
    r2GetObject: async (_r2: any, key: string) => {
        const o = h.store.get(key);
        return o ? new Response(new Uint8Array(o.bytes), { status: 200, headers: { "content-type": o.type, "content-length": String(o.bytes.length) } }) : new Response("missing", { status: 404 });
    },
}));
vi.mock("../middleware/workspace-guard.js", () => ({
    verifyWorkspaceAccess: async (request: any) => {
        request.workspace = { id: String(request.headers["x-ws"] ?? "att-ws-a"), role: request.headers["x-test-role"] ?? "owner" };
    },
}));

const pdf = (tag: string) => Buffer.from(`%PDF-1.7\n% ${tag}\n1 0 obj\n<<>>\nendobj\n%%EOF`, "latin1");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 3)]);
const noopLog: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return noopLog; } };
const R2 = { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };

describe.skipIf(!URL_)("message attachments on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let F: Fixture;
    let files: any, sendFollowUp: any, runLinkedInCron: any, runEmailCron: any, runEmailJob: any, sendEmailFn: any, inboxSend: any, providers: any, campaignSvc: any, templates: any, att: any;
    let CAMP: string, EA: string, app: any;
    const calls = { smtp: [] as any[], unipile: [] as any[] };
    const fctx = () => ({ r2: R2, queues: null, log: noopLog });
    const mkFile = async (ws: string, name: string, bytes: Buffer = pdf(name)) => (await files.createFile(fctx(), { workspaceId: ws, userId: F.users.admin, name, bytes })) as any;
    const ref = (f: any) => ({ kind: "file", file_id: f.id });
    const unipileOk = () => new Response(JSON.stringify({ object: "MessageSent", message_id: "msg-1" }), { status: 201, headers: { "content-type": "application/json" } });
    const lead = async (campaign: string, over: Record<string, any> = {}) => F.lead(campaign, { chat_id: "chat-1", ...over });
    const leadRow = (id: string) => queryOne(`SELECT * FROM leads WHERE id = ?`, [id]);
    const hold = (leadId: string, channel = "linkedin") => queryOne(`SELECT * FROM message_attachment_holds WHERE lead_id = ? AND channel = ?`, [leadId, channel]);
    const notices = () => query(`SELECT * FROM notifications WHERE user_id = ? AND type = 'attachment_held'`, [F.users.admin]);
    const setSteps = (campaign: string, steps: unknown[], col = "follow_up_messages") => execute(`UPDATE campaigns SET ${col} = ? WHERE id = ?`, [JSON.stringify(steps), campaign]);
    const send = (leadId: string, over: Record<string, any> = {}) => sendFollowUp(null, { lead_id: leadId, account_id: F.ACC, message: "Hi {{first_name}}, our deck", message_index: 0, campaign_id: CAMP, ...over }, noopLog, R2);
    const unipileCalls = () => h.fetch.mock.calls.filter((c: any[]) => String(c[0]).includes("/chats"));

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.UNIPILE_API_KEY = "test-key";
        process.env.UNIPILE_API_URL = "https://unipile.test:1";
        process.env.FUNDING_SUITE = "on";
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        files = await import("../services/files.service.js");
        att = await import("../services/message-attachments.service.js");
        ({ sendFollowUpMessage: sendFollowUp } = await import("../services/send-follow-up-message.service.js"));
        ({ runCronHandleAcceptedJob: runLinkedInCron } = await import("../queues/cron-handle-accepted.job.js"));
        ({ runCronHandleEmailLeadsJob: runEmailCron } = await import("../queues/cron-handle-email-leads.job.js"));
        ({ runEmailSendJob: runEmailJob } = await import("../queues/email-send.job.js"));
        ({ sendEmail: sendEmailFn } = await import("../services/send-email.service.js"));
        inboxSend = await import("../services/inbox/email/send.service.js");
        providers = await import("../services/inbox/email/providers/index.js");
        templates = await import("../services/template-library.service.js");
        const { CampaignService } = await import("../services/campaign.service.js");
        campaignSvc = new CampaignService(null);
        F = sopFixture("att", { execute, query, queryOne });
        await F.seed();
        CAMP = await F.campaign({ name: "Attach campaign", user_id: F.users.admin, follow_up_messages: "[]" });
        EA = randomUUID();
        await execute(
            `INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_user, status, daily_limit, sent_today)
             VALUES (?, ?, ?, 'Priya Mail', 'smtp', 'priya@example.test', 'smtp.example.test', 587, 'priya@example.test', 'active', 100, 0)`,
            [EA, F.WS, F.users.admin],
        );
        app = Fastify();
        app.decorate("authenticate", async (request: any) => { request.auth = { userId: String(request.headers["x-user"] ?? F.users.admin) }; });
        app.decorate("r2", R2);
        await app.register((await import("../routes/message-attachments/index.js")).default);
        await app.register((await import("../routes/files/index.js")).default);
        await app.register((await import("../routes/chats/index.js")).default);
        await app.ready();
    }, 120_000);

    afterAll(async () => {
        providers?.resetEmailProviders();
        await app?.close();
        if (execute) {
            for (const t of ["message_attachment_holds", "message_attachment_notices", "files", "search_index", "file_chunks", "email_outbox", "email_attachments", "email_messages", "email_threads", "email_participants", "email_message_refs", "email_inbox_accounts", "email_thread_user_state", "raise_decks", "message_templates", "template_versions", "email_replies", "funnel_stage_events", "activity_event_entities", "activity_events", "bot_conversation_state"]) {
                await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]).catch(() => undefined);
            }
            await execute(`DELETE FROM notifications WHERE user_id IN (?, ?)`, [F.users.admin, F.users.other]).catch(() => undefined);
            await F.cleanup();
        }
        await closePool?.();
    });

    beforeEach(async () => {
        h.store.clear();
        h.sendMail.mockReset();
        h.sendMail.mockResolvedValue({ messageId: "<sent1@example.test>" });
        h.fetch.mockReset();
        h.fetch.mockImplementation(async () => unipileOk());
        vi.stubGlobal("fetch", (...a: any[]) => h.fetch(...a));
        calls.smtp = [];
        calls.unipile = [];
        providers.setEmailProviders({
            smtpSend: async (_a: any, m: any) => { calls.smtp.push(m); return { messageId: m.messageId }; },
            imapFetch: async () => [],
            unipile: {
                list: async () => ({ items: [], cursor: null }), get: async () => null,
                send: async (_id: string, m: any) => { calls.unipile.push(m); return { providerId: "prov-1", messageId: null }; },
                attachment: async () => ({ bytes: Buffer.alloc(0), mime: null, name: null }),
            },
        });
        for (const t of ["message_attachment_holds", "message_attachment_notices", "leads", "files", "search_index", "file_chunks", "email_outbox", "email_attachments", "email_messages", "email_threads", "email_participants", "email_message_refs", "outbound_message_log", "raise_decks", "email_replies"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]).catch(() => undefined);
        }
        await execute(`DELETE FROM notifications WHERE user_id IN (?, ?)`, [F.users.admin, F.users.other]);
        for (const t of ["message_templates", "template_versions"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]).catch(() => undefined);
        await execute(`UPDATE email_accounts SET sent_today = 0, last_sent_at = NULL WHERE id = ?`, [EA]);
        await setSteps(CAMP, []);
        await execute(`UPDATE campaigns SET email_follow_up_messages = NULL, enable_email = 0, email_account_id = NULL WHERE id = ?`, [CAMP]);
    });

    // ------------------------------------------------------------------------------------------------ migration
    it("migration 116 re-runs without error and keeps its data", async () => {
        const mysql = (await import("mysql2/promise")) as any;
        const sql = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../infra/database/116-message-attachments.sql"), "utf8");
        const conn = await mysql.createConnection({ uri: URL_, multipleStatements: true });
        try {
            await att.holdStep({ workspaceId: F.WS, channel: "linkedin", campaignId: CAMP, leadId: randomUUID(), stepIndex: 0, code: "attachment_missing", detail: "x.pdf" });
            await conn.query(sql);
            await conn.query(sql);
        } finally {
            await conn.end();
        }
        expect((await query(`SELECT COUNT(*) AS n FROM message_attachment_holds WHERE workspace_id = ?`, [F.WS]))[0].n).toBe(1);
        for (const [t, c] of [["message_templates", "attachments_json"], ["email_outbox", "attachments_json"]]) {
            expect((await query(`SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`, [t, c]))[0].n).toBe(1);
        }
    });

    // ------------------------------------------------------------------------------------------------ LinkedIn
    describe("LinkedIn follow-up", () => {
        it("sends the file with the Unipile multipart message call (existing chat), marks the lead sent and clears a hold", async () => {
            const deck = await mkFile(F.WS, "Deck.pdf", pdf("deck"));
            const logo = await mkFile(F.WS, "logo.png", PNG);
            await setSteps(CAMP, [{ delay: 1, message: "Hi {{first_name}}, our deck", file_attachments: [ref(deck), ref(logo)] }]);
            const l = await lead(CAMP);
            await att.holdStep({ workspaceId: F.WS, channel: "linkedin", campaignId: CAMP, leadId: l, stepIndex: 0, code: "attachment_missing" });
            const out = await send(l);
            expect(out).toMatchObject({ success: true });
            const calls_ = unipileCalls();
            expect(calls_).toHaveLength(1);
            const [url, init] = calls_[0];
            expect(url).toBe("https://unipile.test:1/api/v1/chats/chat-1/messages");
            expect(init.method).toBe("POST");
            expect(init.headers["X-API-KEY"]).toBe("test-key");
            const form = init.body as FormData;
            expect(form.get("text")).toBe("Hi Jordan, our deck");
            expect(form.get("account_id")).toBe(`uni-${F.RUN}`);
            const parts = form.getAll("attachments") as File[];
            expect(parts.map((p) => [p.name, p.type, p.size])).toEqual([["Deck.pdf", "application/pdf", pdf("deck").length], ["logo.png", "image/png", PNG.length]]);
            expect(Buffer.compare(Buffer.from(await parts[0]!.arrayBuffer()), pdf("deck"))).toBe(0);
            expect(JSON.parse((await leadRow(l)).sent_follow_up_indexes)).toEqual([0]);
            expect(await hold(l)).toBeFalsy();
        });
        it("a step without attachments sends exactly as before (no attachments part)", async () => {
            await setSteps(CAMP, [{ delay: 1, message: "Hi there" }]);
            const l = await lead(CAMP);
            expect(await send(l)).toMatchObject({ success: true });
            expect((unipileCalls()[0][1].body as FormData).getAll("attachments")).toHaveLength(0);
        });
        it("the pitch deck resolves to the CURRENT deck at send time (after a replace, the new file goes)", async () => {
            const v1 = await mkFile(F.WS, "Deck v1.pdf", pdf("v1"));
            await execute(`INSERT INTO raise_decks (workspace_id, file_id, uploaded_by) VALUES (?, ?, ?)`, [F.WS, v1.id, F.users.admin]);
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [{ kind: "pitch_deck" }] }]);
            const l = await lead(CAMP);
            const v2 = await mkFile(F.WS, "Deck v2.pdf", pdf("v2"));
            await execute(`UPDATE raise_decks SET file_id = ? WHERE workspace_id = ?`, [v2.id, F.WS]);
            expect(await send(l)).toMatchObject({ success: true });
            const parts = (unipileCalls()[0][1].body as FormData).getAll("attachments") as File[];
            expect(parts.map((p) => p.name)).toEqual(["Deck v2.pdf"]);
        });

        const refuses = async (why: string, arrange: (l: string) => Promise<void>, code: string) => {
            const l = await lead(CAMP);
            await arrange(l);
            const out = await send(l);
            expect(out, why).toMatchObject({ success: false, skipped: true, attachment_held: true, reason: code });
            expect(unipileCalls(), why).toHaveLength(0); // never sent without the file
            expect(JSON.parse((await leadRow(l)).sent_follow_up_indexes || "[]"), why).toEqual([]); // the index is free again
            const row = await hold(l);
            expect(row, why).toMatchObject({ reason: code, step_index: 0, attempts: 1 });
            expect(new Date(row.held_until).getTime() - Date.now(), why).toBeGreaterThan(50 * 60_000);
            const n = await notices();
            expect(n, why).toHaveLength(1);
            return { l, n };
        };
        it("a file deleted from Files holds the message and tells the campaign owner once", async () => {
            const f = await mkFile(F.WS, "Gone.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [{ ...ref(f), name: "Gone.pdf" }] }]);
            const { l } = await refuses("deleted", async () => { await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id); }, "attachment_missing");
            // a second try inside the cool-off does not tell again
            await send(l);
            expect((await hold(l)).attempts).toBe(2);
            expect(await notices()).toHaveLength(1);
        });
        it("a file over the LinkedIn limit (16 MB) is held", async () => {
            const f = await mkFile(F.WS, "Big.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await refuses("too large", async () => { await execute(`UPDATE files SET size_bytes = ? WHERE id = ?`, [16 * MB, f.id]); }, "attachment_too_large");
        });
        it("a file of ANOTHER workspace written into a step directly is refused at send time", async () => {
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(foreign)] }]);
            await refuses("foreign", async () => undefined, "attachment_missing");
        });
        it("an object that is gone from R2 (row still live) is held, and a type outside the list is held", async () => {
            const f = await mkFile(F.WS, "Lost.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await refuses("object missing", async () => { h.store.delete(f.storage_key); }, "attachment_missing");
            const t = await mkFile(F.WS, "notes.txt", Buffer.from("plain notes"));
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(t)] }]);
            const l2 = await lead(CAMP);
            expect(await send(l2)).toMatchObject({ attachment_held: true, reason: "attachment_type_refused" });
        });
        it("a Unipile 415 on the media holds the message for 6 hours instead of retrying it every tick", async () => {
            const f = await mkFile(F.WS, "Odd.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            h.fetch.mockImplementation(async () => new Response(JSON.stringify({ detail: "media rejected" }), { status: 415 }));
            const l = await lead(CAMP);
            expect(await send(l)).toMatchObject({ success: false, attachment_held: true, reason: "attachment_provider_rejected" });
            expect(unipileCalls()).toHaveLength(1);
            expect(JSON.parse((await leadRow(l)).sent_follow_up_indexes || "[]")).toEqual([]);
            expect(new Date((await hold(l)).held_until).getTime() - Date.now()).toBeGreaterThan(5 * 3600_000);
            expect(await notices()).toHaveLength(1);
        });
        it("a Unipile 429 (rate limit) is NOT an attachment problem: existing behaviour, no hold", async () => {
            const f = await mkFile(F.WS, "Rate.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            h.fetch.mockImplementation(async () => new Response("slow down", { status: 429 }));
            const l = await lead(CAMP);
            expect(await send(l)).toMatchObject({ success: false, error: "Unipile error: 429" });
            expect(await hold(l)).toBeFalsy();
            expect(JSON.parse((await leadRow(l)).sent_follow_up_indexes || "[]")).toEqual([]);
        });
        it("without storage configured the follow-up is held, not sent bare", async () => {
            const f = await mkFile(F.WS, "NoStore.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            const l = await lead(CAMP);
            expect(await sendFollowUp(null, { lead_id: l, account_id: F.ACC, message: "Hi", message_index: 0, campaign_id: CAMP }, noopLog, undefined)).toMatchObject({ attachment_held: true, reason: "attachment_storage_unavailable" });
            expect(unipileCalls()).toHaveLength(0);
        });
        it("the cron leaves a held lead alone for the cool-off, offers the others, and offers the held one again once the file is back", async () => {
            const f = await mkFile(F.WS, "Cron.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await execute(`UPDATE linkedin_accounts SET daily_metrics = NULL WHERE id = ?`, [F.ACC]);
            const queue = () => ({ getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) });
            const l = await lead(CAMP, { accepted_date: new Date(Date.now() - 20 * 86400000) });
            // file deleted: the tick holds it, tells once, enqueues nothing
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            let q = queue();
            await runLinkedInCron(null, q, noopLog);
            expect(q.add).not.toHaveBeenCalled();
            expect(await hold(l)).toMatchObject({ reason: "attachment_missing", attempts: 1 });
            expect(await notices()).toHaveLength(1);
            // inside the cool-off a tick does not even look again
            q = queue();
            await runLinkedInCron(null, q, noopLog);
            expect(q.add).not.toHaveBeenCalled();
            expect((await hold(l)).attempts).toBe(1);
            // a second lead whose step has no files is not starved by the held one
            await setSteps(CAMP, [{ delay: 1, message: "Hi" }]);
            q = queue();
            await runLinkedInCron(null, q, noopLog);
            expect(q.add).toHaveBeenCalledTimes(1);
            // cool-off over and the file back: the step is offered with only references (the sender reads the bytes)
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [{ kind: "file", file_id: (await mkFile(F.WS, "Cron2.pdf")).id }] }]);
            await execute(`UPDATE message_attachment_holds SET held_until = ? WHERE lead_id = ?`, [new Date(Date.now() - 1000), l]);
            q = queue();
            await runLinkedInCron(null, q, noopLog);
            expect(q.add).toHaveBeenCalledTimes(1);
            expect(q.add.mock.calls[0]![1]).not.toHaveProperty("attachments");
        });
    });

    // ------------------------------------------------------------------------------------------------ email campaign
    describe("email campaign step", () => {
        const setupEmail = async (steps: unknown[]) => {
            await execute(`UPDATE campaigns SET enable_email = 1, email_account_id = ?, lead_sheet_id = ?, email_follow_up_messages = ? WHERE id = ?`, [EA, F.SHEET, JSON.stringify(steps), CAMP]);
            return F.lead(CAMP, { email: `lead-${randomUUID().slice(0, 6)}@example.test` });
        };
        const queue = () => ({ add: vi.fn(async (..._a: any[]) => ({})) });
        const emailHold = (l: string) => hold(l, "email");

        it("the cron puts references in the job (never bytes); the sender reads the file and the SMTP call carries it", async () => {
            const f = await mkFile(F.WS, "Proposal.pdf", pdf("prop"));
            const l = await setupEmail([{ delay: 1, subject: "Our proposal", message: "Hi {{first_name}}", file_attachments: [ref(f)] }]);
            const q = queue();
            await runEmailCron(null, null, noopLog, q);
            expect(q.add).toHaveBeenCalledTimes(1);
            const job = q.add.mock.calls[0]![1];
            expect(job).toMatchObject({ lead_id: l, campaign_id: CAMP, step_index: 0, file_attachments: [{ kind: "file", file_id: f.id }] });
            expect(JSON.stringify(job)).not.toContain("%PDF");
            const done = await runEmailJob(null, { data: job, attemptsMade: 0, opts: { attempts: 3 } }, noopLog, { r2: R2 });
            expect(done).toMatchObject({ success: true });
            const mail = h.sendMail.mock.calls[0]![0];
            expect(mail.subject).toBe("Our proposal");
            expect(mail.attachments).toHaveLength(1);
            expect(mail.attachments[0]).toMatchObject({ filename: "Proposal.pdf", contentType: "application/pdf" });
            expect(Buffer.compare(mail.attachments[0].content, pdf("prop"))).toBe(0);
        });
        it("a step without files sends exactly as before (no attachments option)", async () => {
            const l = await setupEmail([{ delay: 1, subject: "Plain", message: "Hi" }]);
            const q = queue();
            await runEmailCron(null, null, noopLog, q);
            const job = q.add.mock.calls[0]![1];
            expect(job).not.toHaveProperty("file_attachments");
            await runEmailJob(null, { data: job, attemptsMade: 0, opts: { attempts: 3 } }, noopLog, { r2: R2 });
            expect(h.sendMail.mock.calls[0]![0].attachments ?? []).toHaveLength(0);
            expect(l).toBeTruthy();
        });
        it("a deleted file: the cron holds the step, enqueues nothing and tells once", async () => {
            const f = await mkFile(F.WS, "Gone.pdf");
            const l = await setupEmail([{ delay: 1, subject: "S", message: "Hi", file_attachments: [ref(f)] }]);
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            const q = queue();
            await runEmailCron(null, null, noopLog, q);
            expect(q.add).not.toHaveBeenCalled();
            expect(await emailHold(l)).toMatchObject({ reason: "attachment_missing" });
            expect(await notices()).toHaveLength(1);
            expect(JSON.parse((await leadRow(l)).email_follow_up_indexes || "[]")).toEqual([]);
        });
        it("a file that disappears between the cron and the send: nothing is sent, the step is given back and held", async () => {
            const f = await mkFile(F.WS, "Late.pdf");
            const l = await setupEmail([{ delay: 1, subject: "S", message: "Hi", file_attachments: [ref(f)] }]);
            const q = queue();
            await runEmailCron(null, null, noopLog, q);
            expect(JSON.parse((await leadRow(l)).email_follow_up_indexes)).toEqual([0]); // the cron marked the step when it enqueued
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            const out = await runEmailJob(null, { data: q.add.mock.calls[0]![1], attemptsMade: 0, opts: { attempts: 3 } }, noopLog, { r2: R2 });
            expect(out).toMatchObject({ success: false, code: 422 });
            expect(h.sendMail).not.toHaveBeenCalled();
            expect(JSON.parse((await leadRow(l)).email_follow_up_indexes)).toEqual([]);
            expect(await emailHold(l)).toMatchObject({ reason: "attachment_missing" });
            expect(await notices()).toHaveLength(1);
        });
        it("sendEmail reads the files against the ACCOUNT's workspace: a reference to another workspace's file is refused", async () => {
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            const out = await sendEmailFn(null, { email_account_id: EA, to_address: "x@example.test", subject: "S", body: "B", file_attachments: [ref(foreign)] }, noopLog, { r2: R2 });
            expect(out).toMatchObject({ success: false, attachment_held: true, reason: "attachment_missing" });
            expect(h.sendMail).not.toHaveBeenCalled();
        });
    });

    // ------------------------------------------------------------------------------------------------ inbox composer
    describe("inbox composer", () => {
        const ctx = (ws = F.WS) => ({ workspaceId: ws, userId: F.users.admin, role: "owner", log: noopLog });
        const compose = (over: Record<string, any> = {}) => inboxSend.queueSend(ctx(), { kind: "compose", email_account_id: EA, to: [{ address: "pat@them.test" }], subject: "Hello", body: "See attached", ...over });
        const due = (id: string) => execute(`UPDATE email_outbox SET send_after = ? WHERE id = ?`, [new Date(Date.now() - 1000), id]);

        it("queues references, shows them, and the SMTP provider call carries the files with their bytes", async () => {
            const f = await mkFile(F.WS, "Pricing.pdf", pdf("price"));
            const out = await compose({ attachments: [{ ...ref(f), name: "spoofed.exe" }] });
            expect(out.attachments).toEqual([{ kind: "file", file_id: f.id, name: "Pricing.pdf", mime: "application/pdf", size_bytes: pdf("price").length }]);
            await due(out.id);
            expect(await inboxSend.dispatchOutbox(out.id, { r2: R2, log: noopLog })).toEqual({ status: "sent" });
            expect(calls.smtp).toHaveLength(1);
            expect(calls.smtp[0].attachments).toEqual([{ filename: "Pricing.pdf", contentType: "application/pdf", content: pdf("price") }]);
            // the sent message lists the file and points at the Files-service file (no second copy of the bytes)
            const rows = await query(`SELECT * FROM email_attachments WHERE workspace_id = ?`, [F.WS]);
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ name: "Pricing.pdf", file_id: f.id, status: "stored" });
        });
        it("a Unipile email account gets the same files in its provider call", async () => {
            const uni = randomUUID();
            await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, status, daily_limit, sent_today) VALUES (?, ?, ?, 'Uni', 'unipile', 'uni@example.test', 'active', 100, 0)`, [uni, F.WS, F.users.admin]);
            await execute(`INSERT INTO email_inbox_accounts (workspace_id, email_account_id, kind, shared, scope, external_account_id) VALUES (?, ?, 'unipile', 0, 'all', 'uni-ext-1')`, [F.WS, uni]);
            const f = await mkFile(F.WS, "Deck.pdf", pdf("udeck"));
            const out = await compose({ email_account_id: uni, attachments: [ref(f)] });
            await due(out.id);
            expect(await inboxSend.dispatchOutbox(out.id, { r2: R2, log: noopLog })).toEqual({ status: "sent" });
            expect(calls.unipile).toHaveLength(1);
            expect(calls.unipile[0].attachments).toEqual([{ filename: "Deck.pdf", contentType: "application/pdf", content: pdf("udeck") }]);
            expect(calls.smtp).toHaveLength(0);
        });
        it("a file of another workspace, a type outside the list, more than 3 files and a total over 15 MB are refused when queuing (400)", async () => {
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            await expect(compose({ attachments: [ref(foreign)] })).rejects.toMatchObject({ status: 400 });
            const txt = await mkFile(F.WS, "a.txt", Buffer.from("text"));
            await expect(compose({ attachments: [ref(txt)] })).rejects.toThrow(/not a type/);
            const ok = [await mkFile(F.WS, "1.pdf"), await mkFile(F.WS, "2.pdf"), await mkFile(F.WS, "3.pdf"), await mkFile(F.WS, "4.pdf")];
            await expect(compose({ attachments: ok.map(ref) })).rejects.toThrow(/At most 3/);
            await execute(`UPDATE files SET size_bytes = ? WHERE id IN (?, ?)`, [8 * MB, ok[0].id, ok[1].id]);
            await expect(compose({ attachments: [ref(ok[0]), ref(ok[1])] })).rejects.toThrow(/at most 15 MB/);
            expect(await query(`SELECT id FROM email_outbox WHERE workspace_id = ?`, [F.WS])).toHaveLength(0);
        });
        it("a file deleted inside the undo window blocks the send (status blocked, the sender is told), nothing leaves, no daily slot is used", async () => {
            const f = await mkFile(F.WS, "Soon gone.pdf");
            const out = await compose({ attachments: [ref(f)] });
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            await due(out.id);
            expect(await inboxSend.dispatchOutbox(out.id, { r2: R2, log: noopLog })).toEqual({ status: "blocked", reason: "attachment_missing" });
            expect(calls.smtp).toHaveLength(0);
            const row = await queryOne(`SELECT * FROM email_outbox WHERE id = ?`, [out.id]);
            expect(row).toMatchObject({ status: "blocked", reason: "attachment_missing" });
            expect((await queryOne(`SELECT sent_today FROM email_accounts WHERE id = ?`, [EA])).sent_today).toBe(0);
            const n = await query(`SELECT * FROM notifications WHERE user_id = ? AND type = 'email_send_failed'`, [F.users.admin]);
            expect(n).toHaveLength(1);
        });
        it("without storage (no R2) the send is blocked, never sent without the file", async () => {
            const f = await mkFile(F.WS, "NoStore.pdf");
            const out = await compose({ attachments: [ref(f)] });
            await due(out.id);
            expect(await inboxSend.dispatchOutbox(out.id, { log: noopLog })).toEqual({ status: "blocked", reason: "attachment_storage_unavailable" });
            expect(calls.smtp).toHaveLength(0);
        });
        it("a message without attachments is unchanged", async () => {
            const out = await compose();
            expect(out.attachments).toEqual([]);
            await due(out.id);
            expect(await inboxSend.dispatchOutbox(out.id, { r2: R2, log: noopLog })).toEqual({ status: "sent" });
            expect(calls.smtp[0].attachments).toEqual([]);
        });
    });

    // ------------------------------------------------------------------------------------------------ saves
    describe("campaign and template saves", () => {
        it("a campaign update stores the list rewritten from Files, and refuses a foreign file, a connection note file and a too large LinkedIn file", async () => {
            const own = await mkFile(F.WS, "Own.pdf");
            await campaignSvc.updateCampaign(F.WS, CAMP, { followUpMessages: [{ delay: 1, message: "Hi", file_attachments: [{ ...ref(own), name: "spoof.exe", size_bytes: 1 }] }] });
            const stored = JSON.parse((await queryOne(`SELECT follow_up_messages FROM campaigns WHERE id = ?`, [CAMP])).follow_up_messages);
            expect(stored[0].file_attachments).toEqual([{ kind: "file", file_id: own.id, name: "Own.pdf", mime: "application/pdf", size_bytes: pdf("Own.pdf").length }]);
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            await expect(campaignSvc.updateCampaign(F.WS, CAMP, { followUpMessages: [{ delay: 1, message: "Hi", file_attachments: [ref(foreign)] }] })).rejects.toMatchObject({ status: 400 });
            await expect(campaignSvc.updateCampaign(F.WS, CAMP, { connectionNoteAttachments: [ref(own)] })).rejects.toThrow(/connection note/);
            await execute(`UPDATE files SET size_bytes = ? WHERE id = ?`, [16 * MB, own.id]);
            await expect(campaignSvc.updateCampaign(F.WS, CAMP, { followUpMessages: [{ delay: 1, message: "Hi", file_attachments: [ref(own)] }] })).rejects.toThrow(/at most 15 MB/);
            await expect(campaignSvc.updateCampaign(F.WS, CAMP, { emailFollowUpMessages: [{ delay: 1, subject: "S", message: "Hi", file_attachments: [ref(own)] }] })).rejects.toThrow(/An email can carry at most 15 MB/);
            await execute(`UPDATE files SET size_bytes = ? WHERE id = ?`, [14 * MB, own.id]);
            await campaignSvc.updateCampaign(F.WS, CAMP, { emailFollowUpMessages: [{ delay: 1, subject: "S", message: "Hi", file_attachments: [ref(own)] }] }); // 14 MB fits an email
            // the failed saves changed nothing
            expect(JSON.parse((await queryOne(`SELECT follow_up_messages FROM campaigns WHERE id = ?`, [CAMP])).follow_up_messages)[0].file_attachments).toHaveLength(1);
        });
        it("a template keeps its attachments, refuses a foreign file and a connection note with files, and cannot become a connection note while it has files", async () => {
            const own = await mkFile(F.WS, "Tpl.pdf");
            const t = await templates.createMessageTemplate(F.WS, F.users.admin, { name: "With deck", type: "follow_up", message: "Hi", attachments: [ref(own)] }, noopLog);
            expect(JSON.parse(t.attachments_json)).toEqual([{ kind: "file", file_id: own.id, name: "Tpl.pdf", mime: "application/pdf", size_bytes: pdf("Tpl.pdf").length }]);
            const { formatMessageTemplateForLegacy } = await import("../lib/format-message-template.js");
            expect(formatMessageTemplateForLegacy(t).attachments).toHaveLength(1);
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            await expect(templates.createMessageTemplate(F.WS, F.users.admin, { name: "Bad", type: "follow_up", message: "Hi", attachments: [ref(foreign)] }, noopLog)).rejects.toMatchObject({ code: "attachment_missing" });
            await expect(templates.createMessageTemplate(F.WS, F.users.admin, { name: "Note", type: "connection_request", message: "Hi", attachments: [ref(own)] }, noopLog)).rejects.toMatchObject({ code: "attachment_connection_note" });
            await expect(templates.updateMessageTemplate(F.WS, F.users.admin, t.id, { type: "connection_request" }, noopLog)).rejects.toMatchObject({ code: "attachment_connection_note" });
            const cleared = await templates.updateMessageTemplate(F.WS, F.users.admin, t.id, { attachments: [] }, noopLog);
            expect(cleared.after.attachments_json).toBeNull();
            // another workspace cannot update it
            expect(await templates.updateMessageTemplate(F.WS2, F.users.other, t.id, { attachments: [] }, noopLog)).toBeNull();
        });
    });

    // ------------------------------------------------------------------------------------------------ routes
    describe("routes", () => {
        const as = (ws: string) => ({ "x-ws": ws });
        it("config lists the limits and the current deck of THIS workspace only", async () => {
            let r = await app.inject({ method: "GET", url: "/api/v1/message-attachments/config", headers: as(F.WS) });
            expect(r.json().data.pitch_deck).toEqual({ available: false });
            expect(r.json().data.limits).toMatchObject({ max_files: 3, email_total_mb: 15, linkedin_total_mb: 15 });
            const d = await mkFile(F.WS, "Deck.pdf");
            await execute(`INSERT INTO raise_decks (workspace_id, file_id, uploaded_by) VALUES (?, ?, ?)`, [F.WS, d.id, F.users.admin]);
            r = await app.inject({ method: "GET", url: "/api/v1/message-attachments/config", headers: as(F.WS) });
            expect(r.json().data.pitch_deck).toMatchObject({ available: true, name: "Deck.pdf" });
            r = await app.inject({ method: "GET", url: "/api/v1/message-attachments/config", headers: as(F.WS2) });
            expect(r.json().data.pitch_deck).toEqual({ available: false });
        });
        it("check returns the list as the server would store it, and 400s for a foreign file", async () => {
            const own = await mkFile(F.WS, "Own.pdf");
            let r = await app.inject({ method: "POST", url: "/api/v1/message-attachments/check", headers: as(F.WS), payload: { channel: "email", attachments: [ref(own)] } });
            expect(r.statusCode).toBe(200);
            expect(r.json().data.attachments[0]).toMatchObject({ file_id: own.id, name: "Own.pdf", mime: "application/pdf" });
            r = await app.inject({ method: "POST", url: "/api/v1/message-attachments/check", headers: as(F.WS2), payload: { channel: "email", attachments: [ref(own)] } });
            expect(r.statusCode).toBe(400);
            expect(r.json().error.code).toBe("attachment_missing");
            r = await app.inject({ method: "POST", url: "/api/v1/message-attachments/check", headers: as(F.WS), payload: { channel: "sms", attachments: [] } });
            expect(r.statusCode).toBe(400);
        });
    });

    // ------------------------------------------------------------------------------------------------ one summary notice
    describe("hold summary notice", () => {
        const queue = () => ({ getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) });
        const body = async () => (await notices()).map((n: any) => n.body);

        it("50 held leads create ONE notice that says how many are waiting and why", async () => {
            const f = await mkFile(F.WS, "Many.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await execute(`UPDATE linkedin_accounts SET daily_metrics = NULL WHERE id = ?`, [F.ACC]);
            for (let i = 0; i < 50; i++) await lead(CAMP, { accepted_date: new Date(Date.now() - 20 * 86400000) });
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            const q = queue();
            await runLinkedInCron(null, q, noopLog);
            expect(q.add).not.toHaveBeenCalled();
            expect((await query(`SELECT COUNT(*) AS n FROM message_attachment_holds WHERE campaign_id = ?`, [CAMP]))[0].n).toBe(50); // the holds stay per lead
            expect(await body()).toEqual(["50 leads are waiting on the attachment of LinkedIn follow-up 1. The file was deleted."]);
            // the next tick, still inside the cool-off: nothing new, no second notice
            await runLinkedInCron(null, queue(), noopLog);
            expect(await notices()).toHaveLength(1);
        });
        it("the example from the owner: an email follow-up 2 with 12 leads waiting", async () => {
            const f = await mkFile(F.WS, "Mail.pdf");
            await execute(`UPDATE campaigns SET enable_email = 1, email_account_id = ?, lead_sheet_id = ?, email_follow_up_messages = ? WHERE id = ?`, [EA, F.SHEET, JSON.stringify([{ delay: 1, subject: "One", message: "Plain" }, { delay: 1, subject: "Two", message: "Hi", file_attachments: [ref(f)] }]), CAMP]);
            for (let i = 0; i < 12; i++) await F.lead(CAMP, { email: `l${i}-${randomUUID().slice(0, 4)}@example.test`, email_follow_up_indexes: JSON.stringify([0]) });
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            await runEmailCron(null, null, noopLog, { add: vi.fn() });
            expect(await body()).toEqual(["12 leads are waiting on the attachment of email follow-up 2. The file was deleted."]);
        });
        it("one lead says 'lead is', another reason is its own notice, and after 24 hours the owner is told again with the current count", async () => {
            const f = await mkFile(F.WS, "Again.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            const l = await lead(CAMP);
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            await send(l);
            expect(await body()).toEqual(["1 lead is waiting on the attachment of LinkedIn follow-up 1. The file was deleted."]);
            // a different reason on the same campaign is a different notice
            const g = await mkFile(F.WS, "Big.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(g)] }]);
            await execute(`UPDATE files SET size_bytes = ? WHERE id = ?`, [16 * MB, g.id]);
            await send(await lead(CAMP));
            expect(await notices()).toHaveLength(2);
            // 25 hours later the same reason is told again
            await execute(`UPDATE message_attachment_notices SET notified_at = ? WHERE campaign_id = ? AND reason = 'attachment_missing'`, [new Date(Date.now() - 25 * 3600_000), CAMP]);
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await send(await lead(CAMP));
            const all = await body();
            expect(all).toHaveLength(3);
            expect(all.filter((b: string) => /file was deleted/.test(b))).toHaveLength(2);
            expect(all.some((b: string) => /attached files are too large/.test(b))).toBe(true);
        });
        it("the notice goes to the campaign's owner and points at the campaign", async () => {
            const f = await mkFile(F.WS, "Own.pdf");
            await setSteps(CAMP, [{ delay: 1, message: "Hi", file_attachments: [ref(f)] }]);
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", f.id);
            await send(await lead(CAMP));
            const [n] = await notices();
            expect(n).toMatchObject({ user_id: F.users.admin, workspace_id: F.WS, type: "attachment_held", title: "Messages are waiting on an attachment", action_url: `/campaigndetails?id=${CAMP}` });
        });
    });

    // ------------------------------------------------------------------------------------------------ where a file is used
    describe("where a file is used", () => {
        const usage = (ws: string, id: string) => app.inject({ method: "GET", url: `/api/v1/files/${id}/usage`, headers: { "x-ws": ws } });

        it("counts templates, campaign steps (both lists) and queued emails of THIS workspace, and the deck, read only", async () => {
            const f = await mkFile(F.WS, "Used.pdf");
            const other = await mkFile(F.WS, "Other.pdf");
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "T1", type: "follow_up", message: "a", attachments: [ref(f)] }, noopLog);
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "T2", type: "email", message: "b", attachments: [ref(f), ref(other)] }, noopLog);
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "T3", type: "email", message: "c", attachments: [ref(other)] }, noopLog);
            await setSteps(CAMP, [{ delay: 1, message: "x", file_attachments: [ref(f)] }, { delay: 1, message: "y" }]);
            await execute(`UPDATE campaigns SET email_follow_up_messages = ? WHERE id = ?`, [JSON.stringify([{ delay: 1, message: "z", file_attachments: [ref(f)] }]), CAMP]);
            const out = await inboxSendQueue(f);
            const r = await usage(F.WS, f.id);
            expect(r.statusCode).toBe(200);
            expect(r.json().usage).toEqual({ templates: 2, campaign_steps: 2, queued_emails: 1, is_pitch_deck: false, deck_messages: 0 });
            expect((await usage(F.WS, other.id)).json().usage).toMatchObject({ templates: 2, campaign_steps: 0, queued_emails: 0 });
            expect(out).toBeTruthy();
            // nothing was changed
            expect((await query(`SELECT COUNT(*) AS n FROM message_templates WHERE workspace_id = ?`, [F.WS]))[0].n).toBe(3);
        });
        it("another workspace gets a 404 for the file, and its own usage never counts this workspace's references", async () => {
            const f = await mkFile(F.WS, "Mine.pdf");
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "T1", type: "follow_up", message: "a", attachments: [ref(f)] }, noopLog);
            expect((await usage(F.WS2, f.id)).statusCode).toBe(404);
            // a reference to the same id written into the other workspace's own template is not counted for this one either
            await execute(`INSERT INTO message_templates (id, workspace_id, name, type, message, attachments_json, created_at, updated_at) VALUES (?, ?, 'Forged', 'follow_up', 'x', ?, NOW(3), NOW(3))`, [randomUUID(), F.WS2, JSON.stringify([ref(f)])]);
            expect((await usage(F.WS, f.id)).json().usage.templates).toBe(1);
        });
        it("the current pitch deck: it says so, and counts the messages that attach 'the current deck'", async () => {
            const d = await mkFile(F.WS, "Deck.pdf");
            await execute(`INSERT INTO raise_decks (workspace_id, file_id, uploaded_by) VALUES (?, ?, ?)`, [F.WS, d.id, F.users.admin]);
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "Deck tpl", type: "email", message: "a", attachments: [{ kind: "pitch_deck" }] }, noopLog);
            await setSteps(CAMP, [{ delay: 1, message: "x", file_attachments: [{ kind: "pitch_deck" }] }]);
            expect((await usage(F.WS, d.id)).json().usage).toEqual({ templates: 1, campaign_steps: 1, queued_emails: 0, is_pitch_deck: true, deck_messages: 2 });
        });
        it("a file nothing uses reports zeros, and deleting a used file is NOT blocked (the messages are held later)", async () => {
            const free = await mkFile(F.WS, "Free.pdf");
            expect((await usage(F.WS, free.id)).json().usage).toEqual({ templates: 0, campaign_steps: 0, queued_emails: 0, is_pitch_deck: false, deck_messages: 0 });
            const used = await mkFile(F.WS, "Used2.pdf");
            await templates.createMessageTemplate(F.WS, F.users.admin, { name: "T", type: "follow_up", message: "a", attachments: [ref(used)] }, noopLog);
            const del = await app.inject({ method: "DELETE", url: `/api/v1/files/${used.id}`, headers: { "x-ws": F.WS } });
            expect(del.statusCode).toBeLessThan(300);
        });
        // a queued inbox email that attaches the file
        async function inboxSendQueue(f: any) {
            const ctx = { workspaceId: F.WS, userId: F.users.admin, role: "owner", log: noopLog };
            return inboxSend.queueSend(ctx, { kind: "compose", email_account_id: EA, to: [{ address: "pat@them.test" }], subject: "Hi", body: "See attached", attachments: [ref(f)] });
        }
    });

    // ------------------------------------------------------------------------------------------------ LinkedIn inbox reply
    describe("LinkedIn inbox reply with files", () => {
        const reply = (payload: any, ws = F.WS) => app.inject({ method: "POST", url: "/api/v1/chats/message", payload, headers: { "x-ws": ws } });
        const base = async (over: Record<string, any> = {}) => ({ chat_id: "chat-1", account_id: F.ACC, text: "Here is the deck", lead_id: await lead(CAMP), ...over });

        it("sends the text and the files to the existing chat with the Unipile multipart call (name, type, exact bytes)", async () => {
            const a = await mkFile(F.WS, "Deck.pdf", pdf("inbox-deck"));
            const b = await mkFile(F.WS, "logo.png", PNG);
            const r = await reply(await base({ attachments: [ref(a), ref(b)] }));
            expect(r.statusCode).toBe(200);
            expect(r.json()).toMatchObject({ success: true, sent: true });
            const [url, init] = unipileCalls()[0];
            expect(url).toBe("https://unipile.test:1/api/v1/chats/chat-1/messages");
            const form = init.body as FormData;
            expect(form.get("text")).toBe("Here is the deck");
            expect(form.get("account_id")).toBe(`uni-${F.RUN}`);
            const parts = form.getAll("attachments") as File[];
            expect(parts.map((p) => [p.name, p.type, p.size])).toEqual([["Deck.pdf", "application/pdf", pdf("inbox-deck").length], ["logo.png", "image/png", PNG.length]]);
            expect(Buffer.compare(Buffer.from(await parts[0]!.arrayBuffer()), pdf("inbox-deck"))).toBe(0);
        });
        it("a reply without files is exactly as before (no attachments part)", async () => {
            const r = await reply(await base());
            expect(r.statusCode).toBe(200);
            expect((unipileCalls()[0][1].body as FormData).getAll("attachments")).toHaveLength(0);
        });
        it("the pitch deck resolves to the current deck", async () => {
            const d = await mkFile(F.WS, "Series A.pdf", pdf("series-a"));
            await execute(`INSERT INTO raise_decks (workspace_id, file_id, uploaded_by) VALUES (?, ?, ?)`, [F.WS, d.id, F.users.admin]);
            const r = await reply(await base({ attachments: [{ kind: "pitch_deck" }] }));
            expect(r.statusCode).toBe(200);
            expect(((unipileCalls()[0][1].body as FormData).getAll("attachments") as File[]).map((p) => p.name)).toEqual(["Series A.pdf"]);
        });
        const refused = async (why: string, attachments: any[], status: number, code: string) => {
            const r = await reply(await base({ attachments }));
            expect(r.statusCode, why).toBe(status);
            expect(r.json().error.code, why).toBe(code);
            expect(typeof r.json().error.message, why).toBe("string");
            expect(unipileCalls(), why).toHaveLength(0); // not sent
        };
        it("a file of ANOTHER workspace, more than 3 files, a wrong type and a total over 15 MB are refused and nothing is sent", async () => {
            const foreign = await mkFile(F.WS2, "Theirs.pdf");
            await refused("foreign", [ref(foreign)], 400, "attachment_missing");
            const four = [await mkFile(F.WS, "1.pdf"), await mkFile(F.WS, "2.pdf"), await mkFile(F.WS, "3.pdf"), await mkFile(F.WS, "4.pdf")];
            const r4 = await reply(await base({ attachments: four.map(ref) }));
            expect(r4.statusCode).toBe(400);
            expect(unipileCalls()).toHaveLength(0);
            const txt = await mkFile(F.WS, "a.txt", Buffer.from("text"));
            await refused("type", [ref(txt)], 400, "attachment_type_refused");
            const big = await mkFile(F.WS, "big.pdf");
            await execute(`UPDATE files SET size_bytes = ? WHERE id = ?`, [16 * MB, big.id]);
            await refused("too large", [ref(big)], 400, "attachment_too_large");
        });
        it("a file deleted after it was picked, an object gone from storage: refused with the reason, nothing sent", async () => {
            const gone = await mkFile(F.WS, "Gone.pdf");
            const lost = await mkFile(F.WS, "Lost.pdf");
            const ok = await mkFile(F.WS, "Ok.pdf");
            // picked while live, then deleted before Send: the check at send time is the same one
            await files.deleteFile(fctx(), F.WS, F.users.admin, "owner", gone.id);
            await refused("deleted", [ref(gone)], 400, "attachment_missing");
            h.store.delete(lost.storage_key);
            await refused("object missing", [ref(lost), ref(ok)], 422, "attachment_missing");
        });
        it("a Unipile 415 on the media: not sent, 422 with a plain reason, and no hold or campaign notice (a person is looking at it)", async () => {
            const f = await mkFile(F.WS, "Odd.pdf");
            h.fetch.mockImplementation(async () => new Response(JSON.stringify({ detail: "media rejected" }), { status: 415 }));
            const r = await reply(await base({ attachments: [ref(f)] }));
            expect(r.statusCode).toBe(422);
            expect(r.json().error).toMatchObject({ code: "attachment_provider_rejected" });
            expect(unipileCalls()).toHaveLength(1);
            expect(await query(`SELECT id FROM message_attachment_holds WHERE workspace_id = ?`, [F.WS])).toHaveLength(0);
            expect(await notices()).toHaveLength(0);
        });
        it("a 429 with files keeps the existing 503 answer", async () => {
            const f = await mkFile(F.WS, "Rate.pdf");
            h.fetch.mockImplementation(async () => new Response("slow down", { status: 429 }));
            const r = await reply(await base({ attachments: [ref(f)] }));
            expect(r.statusCode).toBe(503);
        });
        it("another workspace cannot reply through this workspace's account or lead (404), files or not", async () => {
            const f = await mkFile(F.WS2, "Theirs.pdf");
            const r = await reply(await base({ attachments: [ref(f)] }), F.WS2);
            expect(r.statusCode).toBe(404);
            expect(unipileCalls()).toHaveLength(0);
        });
    });
});
