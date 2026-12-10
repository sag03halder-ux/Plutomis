/**
 * The {{deck_link}} message variable on a real database (migration 115), through the REAL personaliser, resolver, follow-up cron, email cron and senders
 * (sendFollowUpMessage, sendEmail). Only Unipile, the SMTP transport, the model, the queue and R2 (an in-memory Map) are faked.
 *
 * Skipped unless CRM_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema and migrations applied (through 115). It writes rows for two test
 * workspaces (dlk-ws-a, dlk-ws-b) and deletes them again: never point it at a real database.
 *
 * Checks: one link per LEAD (made once, reused, a new one when it is revoked, expired or about to expire), 30 days, the full public URL, the view count of
 * the same link, tenant isolation (a lead of workspace A never gets workspace B's deck and the other way round), links die with the deck, the suite flag,
 * and for every failure (no deck, deck deleted, suite off, foreign lead) the message is HELD: not enqueued, not sent, the step stays due, and the raw
 * variable never leaves. A held connection note hands over to the account's next ready lead in the same tick. At the cap of 1000 active links the message
 * is NOT held: the workspace's one shared link is used (deck_link_shared).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sopFixture, type Fixture } from "./helpers/sop-fixture.js";

const URL_ = process.env.CRM_TEST_DATABASE_URL;

const mocks = vi.hoisted(() => ({ llm: vi.fn(), increment: vi.fn(), sendMail: vi.fn(), groq: vi.fn(), store: new Map<string, { bytes: Buffer; type: string }>() }));
vi.mock("@plutomis/db", async (importOriginal) => (await import("./helpers/sop-fixture.js")).claimStandIn(importOriginal as any));
vi.mock("../lib/r2-sign.js", async (orig) => ({
    ...(await orig<typeof import("../lib/r2-sign.js")>()),
    r2PutObject: async (_r2: any, key: string, bytes: Buffer, type: string) => { mocks.store.set(key, { bytes, type }); },
    r2DeleteObject: async (_r2: any, key: string) => mocks.store.delete(key),
}));
vi.mock("../services/bot/llm.js", async (importOriginal) => ({ ...((await importOriginal()) as any), groqLlm: (req: any) => mocks.llm(req) }));
vi.mock("../lib/unipile.js", () => ({ unipileFetch: vi.fn(), fetchLinkedInProfile: vi.fn(), getUnipileConfig: () => ({ apiKey: "k", apiUrl: "http://unipile.test" }) }));
vi.mock("../services/increment-campaign-metric.service.js", () => ({ incrementCampaignMetric: mocks.increment }));
vi.mock("../services/lib/unipile-account-resolver.js", () => ({ resolveUnipileAccountId: async () => ({ unipileAccountId: "uni-dlk", row: { id: "x" } }) }));
vi.mock("../lib/cron-delay.js", () => ({ applyCronDelay: async () => undefined }));
vi.mock("../services/generate-groq-response.service.js", () => ({ generateGroqResponse: (...a: any[]) => mocks.groq(...a) }));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: (...a: any[]) => mocks.sendMail(...a) }) } }));

const pdf = (tag: string) => Buffer.from(`%PDF-1.7\n% ${tag}\n1 0 obj\n<<>>\nendobj\n%%EOF`, "latin1");
const LINK_RE = /https:\/\/app\.plutomis\.com\/deck\/[A-Za-z0-9_-]{43}/;

describe.skipIf(!URL_)("{{deck_link}} on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any, runCron: any, runEmailCron: any, sendFollowUpMessage: any, sendEmail: any, deck: any, resolver: any;
    let F: Fixture;
    let CAMP: string, PLAIN: string, SOP: string, ECAMP: string, EA: string, CONN: string, CONN_PLAIN: string, runConnect: any;
    const SHEET_PLAIN = `sheet-dlk-plain-${randomUUID().slice(0, 6)}`;
    const SHEET_SOP = `sheet-dlk-sop-${randomUUID().slice(0, 6)}`;
    const SHEET_CONN = `sheet-dlk-conn-${randomUUID().slice(0, 6)}`;
    const SHEET_CONN_PLAIN = `sheet-dlk-connp-${randomUUID().slice(0, 6)}`;
    const SHEET_EMAIL = `sheet-dlk-email-${randomUUID().slice(0, 6)}`;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const sent: string[] = [];
    const TEXT = "Hi {{first_name}}, our deck is here: {{deck_link}}";
    const filesCtx = () => ({ r2: { accountId: "a", accessKeyId: "k", secretAccessKey: "s", bucketName: "b" }, queues: null, log });
    const ctx = (ws: string) => ({ workspaceId: ws, userId: "u-owner", role: "owner" });
    const upload = (ws: string, tag = "v1") => deck.putDeck(ctx(ws), filesCtx(), { name: "Deck.pdf", clientMime: "application/pdf", bytes: pdf(`${tag}-${ws}`) });
    const removeDeck = (ws: string) => deck.deleteDeck(ctx(ws), filesCtx()).catch(() => undefined);
    const queue = () => ({ getJobCounts: async () => ({ waiting: 0 }), add: vi.fn(async (..._a: any[]) => ({})) });
    const jobs = (q: any) => q.add.mock.calls.map((c: any[]) => c[1]);
    const tick = async (q: any) => runCron(null, q, log);
    const links = (leadId: string, ws = F.WS) => query(`SELECT * FROM raise_deck_links WHERE workspace_id = ? AND target_id = ? ORDER BY created_at, id`, [ws, leadId]);
    const allLinks = async (ws: string) => Number((await queryOne(`SELECT COUNT(*) n FROM raise_deck_links WHERE workspace_id = ?`, [ws])).n);
    const sentIdx = async (leadId: string) => (await queryOne(`SELECT sent_follow_up_indexes s FROM leads WHERE id = ?`, [leadId])).s ?? "[]";
    const linkLead = (over: Record<string, any> = {}) => F.lead(CAMP, { accepted_date: new Date(Date.now() - 20 * 86400000), ...over });
    const emailLead = (over: Record<string, any> = {}) => F.lead(ECAMP, { lead_sheet_id: SHEET_EMAIL, email: `lead-${randomUUID().slice(0, 6)}@example.test`, ...over });
    const sendFu = (leadId: string, message: string, over: Record<string, any> = {}) =>
        sendFollowUpMessage(null, { lead_id: leadId, account_id: F.ACC, message, message_index: 0, campaign_id: CAMP, ...over }, log);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        process.env.FUNDING_SUITE = "on";
        delete process.env.APP_URL;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ({ runCronHandleAcceptedJob: runCron } = await import("../queues/cron-handle-accepted.job.js"));
        ({ runCronSendConnectionsJob: runConnect } = await import("../queues/cron-send-connections.job.js"));
        ({ runCronHandleEmailLeadsJob: runEmailCron } = await import("../queues/cron-handle-email-leads.job.js"));
        ({ sendFollowUpMessage } = await import("../services/send-follow-up-message.service.js"));
        ({ sendEmail } = await import("../services/send-email.service.js"));
        deck = await import("../services/funding-raise/deck.service.js");
        resolver = await import("../services/funding-raise/deck-link.service.js");
        F = sopFixture("dlk", { execute, query, queryOne });
        await F.seed();
        // F.WS is "dlk-ws-a", F.WS2 is "dlk-ws-b"
        CAMP = await F.campaign({ name: "Deck follow-up", follow_up_messages: [{ message: TEXT, delay: 1 }] });
        PLAIN = await F.campaign({ name: "Plain follow-up", lead_sheet_id: SHEET_PLAIN, follow_up_messages: [{ message: "Hi {{first_name}}, a plain follow-up", delay: 1 }] });
        SOP = await F.campaign({ name: "SOP deck", lead_sheet_id: SHEET_SOP, follow_up_messages: [{ mode: "ai_sop", message: TEXT, delay: 1, ai_goal: "Ask if they saw my note" }] });
        CONN = await F.campaign({ name: "Deck note", lead_sheet_id: SHEET_CONN, message_template: "Hi {{first_name}}, deck: {{deck_link}}" });
        CONN_PLAIN = await F.campaign({ name: "Plain note", lead_sheet_id: SHEET_CONN_PLAIN, message_template: "Hi {{first_name}}, let us connect" });
        EA = randomUUID();
        await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, status, daily_limit) VALUES (?, ?, ?, 'Priya Mail', 'smtp', 'priya@example.test', 'active', 100)`, [EA, F.WS, F.users.admin]);
        ECAMP = await F.campaign({ name: "Deck email", lead_sheet_id: SHEET_EMAIL, enable_email: 1, email_account_id: EA, email_follow_up_messages: [{ subject: "Our deck, {{first_name}}", message: "Hi {{first_name}},\n\nThe deck: {{deck_link}}\n\nPriya", delay: 1 }] });
        mocks.increment.mockResolvedValue({ success: true });
        vi.stubGlobal("fetch", async (_url: string, init: any) => {
            sent.push(String(init?.body?.get?.("text") ?? ""));
            return { ok: true, status: 200, text: async () => JSON.stringify({ chat_id: "chat-dlk", id: `m-${sent.length}` }), json: async () => ({}) };
        });
    }, 120_000);
    afterAll(async () => {
        if (!execute) return;
        for (const t of ["raise_decks", "raise_deck_links", "files", "search_index", "file_chunks"]) await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]).catch(() => undefined);
        await F?.cleanup();
        vi.unstubAllGlobals();
        mocks.store.clear();
        await closePool?.();
    }, 60_000);
    beforeEach(async () => {
        sent.length = 0;
        process.env.FUNDING_SUITE = "on";
        mocks.llm.mockReset();
        mocks.groq.mockReset();
        mocks.sendMail.mockReset();
        mocks.sendMail.mockResolvedValue({ messageId: "<m1@test>" });
        for (const ws of [F.WS, F.WS2]) await removeDeck(ws);
        await execute(`DELETE FROM raise_deck_links WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]);
        await execute(`DELETE FROM leads WHERE workspace_id IN (?, ?)`, [F.WS, F.WS2]);
        await execute(`DELETE FROM follow_up_ai_messages WHERE workspace_id = ?`, [F.WS]).catch(() => undefined);
        await execute(`UPDATE email_accounts SET sent_today = 0, last_sent_at = NULL WHERE id = ?`, [EA]);
    });

    describe("no deck: every path holds", () => {
        it("the follow-up cron enqueues nothing, makes no link, leaves the step due, and says why", async () => {
            const lead = await linkLead();
            const q = queue();
            const out = await tick(q);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details).toEqual([expect.objectContaining({ lead_id: lead, action: "held_deck_link", reason: "no_deck" })]);
            expect(await allLinks(F.WS)).toBe(0);
            expect(await sentIdx(lead)).toBe("[]");
            // the next tick holds it again (it stays due); once a deck exists it goes out
            await upload(F.WS);
            const q2 = queue();
            await tick(q2);
            expect(jobs(q2)).toHaveLength(1);
        });

        it("a held lead does not block another lead of the same account whose message has no variable", async () => {
            const held = await linkLead();
            const plain = await F.lead(PLAIN, { lead_sheet_id: SHEET_PLAIN, accepted_date: new Date(Date.now() - 5 * 86400000) });
            const q = queue();
            await tick(q);
            expect(jobs(q)).toHaveLength(1);
            expect(jobs(q)[0]).toMatchObject({ lead_id: plain, message: "Hi Jordan, a plain follow-up" });
            expect(await sentIdx(held)).toBe("[]");
        });

        it("a connection note with the variable is held too: nothing is enqueued, the lead stays in the queue", async () => {
            const lead = await F.lead(CONN, { lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null });
            const q = queue();
            const out = await runConnect(null, q, log);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details).toEqual([expect.objectContaining({ lead_id: lead, action: "held_deck_link", reason: "no_deck" })]);
            expect(await queryOne(`SELECT status, process_step FROM leads WHERE id = ?`, [lead])).toMatchObject({ status: "profile_viewed", process_step: "connection_request" });
            await upload(F.WS);
            const q2 = queue();
            await runConnect(null, q2, log);
            expect(jobs(q2)).toHaveLength(1);
            expect(jobs(q2)[0].message).toMatch(new RegExp(`^Hi Jordan, deck: ${LINK_RE.source}$`));
        });

        it("a held connection note never starves the account: the next ready lead goes out in the same tick and the held one stays queued", async () => {
            const held = await F.lead(CONN, { lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null, updated_at: new Date(Date.now() - 3 * 86400000) });
            const plain = await F.lead(CONN_PLAIN, { lead_sheet_id: SHEET_CONN_PLAIN, status: "profile_viewed", process_step: "connection_request", accepted_date: null, updated_at: new Date(Date.now() - 2 * 86400000) });
            const q = queue();
            const out = await runConnect(null, q, log);
            expect(jobs(q)).toHaveLength(1);
            expect(jobs(q)[0]).toMatchObject({ lead_id: plain, message: "Hi Jordan, let us connect" });
            expect(out.details.filter((d: any) => d.action === "enqueued_send_connection")).toEqual([expect.objectContaining({ lead_id: plain })]);
            expect(out.total_sent).toBe(1);
            expect(await queryOne(`SELECT status, process_step FROM leads WHERE id = ?`, [held])).toMatchObject({ status: "profile_viewed", process_step: "connection_request" });
        });

        it("within one campaign a lead whose link cannot be made (not this workspace's lead) is held and the next lead of the same campaign goes out in that tick", async () => {
            await upload(F.WS);
            // a lead of ANOTHER workspace that sits on this account and campaign: its link cannot be made, so it is held, never sent and never given this workspace's deck
            const foreign = await F.lead(CONN, { workspace_id: F.WS2, lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null, updated_at: new Date(Date.now() - 3 * 86400000) });
            const mine = await F.lead(CONN, { lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null, updated_at: new Date(Date.now() - 2 * 86400000) });
            const q = queue();
            const out = await runConnect(null, q, log);
            expect(out.details).toEqual(expect.arrayContaining([expect.objectContaining({ lead_id: foreign, action: "held_deck_link", reason: "link_failed" })]));
            expect(jobs(q)).toHaveLength(1);
            expect(jobs(q)[0]).toMatchObject({ lead_id: mine });
            expect(jobs(q)[0].message).toMatch(LINK_RE);
            expect(await queryOne(`SELECT status, process_step FROM leads WHERE id = ?`, [foreign])).toMatchObject({ status: "profile_viewed", process_step: "connection_request" });
            expect(await allLinks(F.WS2)).toBe(0);
        });

        it("sendFollowUpMessage does not send, frees the claim (the step stays due) and says it is held", async () => {
            const lead = await linkLead();
            const r = await sendFu(lead, TEXT);
            expect(r).toMatchObject({ success: false, skipped: true, held: true });
            expect(r.error).toMatch(/no pitch deck/i);
            expect(sent).toEqual([]);
            expect(await sentIdx(lead)).toBe("[]");
        });

        it("an 'AI from my SOP' step whose own text has the variable is held before the model is asked", async () => {
            const lead = await F.lead(SOP, { lead_sheet_id: SHEET_SOP, accepted_date: new Date(Date.now() - 20 * 86400000) });
            const q = queue();
            const out = await tick(q);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details).toEqual([expect.objectContaining({ lead_id: lead, action: "held_deck_link" })]);
            expect(mocks.llm).not.toHaveBeenCalled();
        });

        it("the email cron enqueues nothing, and sendEmail on a raw body sends nothing (409), whatever queued it", async () => {
            const lead = await emailLead();
            const q = queue();
            const out = await runEmailCron(null, null, log, q);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details).toEqual([expect.objectContaining({ lead_id: lead, action: "held_deck_link", reason: "no_deck" })]);
            const r = await sendEmail(null, { email_account_id: EA, to_address: "x@example.test", subject: "Hi", body: "The deck: {{deck_link}}", lead_id: lead }, log);
            expect(r).toMatchObject({ success: false, held: true, code: 409 });
            expect(mocks.sendMail).not.toHaveBeenCalled();
            // and a text that never went through a lead (no lead_id) still cannot leave with the variable
            const r2 = await sendEmail(null, { email_account_id: EA, to_address: "x@example.test", subject: "Hi", body: "The deck: {deck_link}" }, log);
            expect(r2).toMatchObject({ success: false, held: true, code: 409 });
            expect(mocks.sendMail).not.toHaveBeenCalled();
        });

        it("the suite switched off for the workspace counts as no deck, even with a deck stored, and no link is made", async () => {
            await upload(F.WS);
            const lead = await linkLead();
            process.env.FUNDING_SUITE = "off";
            const q = queue();
            const out = await tick(q);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details[0]).toMatchObject({ action: "held_deck_link", reason: "no_deck" });
            expect(await allLinks(F.WS)).toBe(0);
            await expect(resolver.deckLinkResolver(F.WS, lead)()).rejects.toMatchObject({ reason: "no_deck" });
        });
    });

    describe("with a deck: one link per lead", () => {
        beforeEach(async () => { await upload(F.WS); });

        it("the cron puts the full public URL of a new link in the message: 30 days, named after the lead, no creator", async () => {
            const lead = await linkLead();
            const q = queue();
            await tick(q);
            const [job] = jobs(q);
            expect(job.message).toMatch(new RegExp(`^Hi Jordan, our deck is here: ${LINK_RE.source}$`));
            expect(job.message).not.toMatch(/\{/);
            const rows = await links(lead);
            expect(rows).toHaveLength(1);
            expect(job.message).toContain(`/deck/${rows[0].token}`);
            expect(rows[0]).toMatchObject({ workspace_id: F.WS, target_id: lead, label: "Jordan Lee", created_by: null, revoked_at: null, view_count: 0 });
            const days = Number((await queryOne(`SELECT TIMESTAMPDIFF(HOUR, NOW(3), expires_at) h FROM raise_deck_links WHERE id = ?`, [rows[0].id])).h) / 24;
            expect(days).toBeGreaterThan(29.9);
            expect(days).toBeLessThanOrEqual(30);
        });

        it("the same lead gets the same link again (no second row), another lead gets its own", async () => {
            const a = await linkLead();
            const b = await linkLead({ name: "Sam Rao", first_name: "Sam", last_name: "Rao" });
            const token = (job: any) => String(job.message).match(/deck\/([A-Za-z0-9_-]{43})/)![1];
            // the cron picks one lead per account per tick: take the two in turn (marking the first as sent, as the sender does)
            const q1 = queue();
            await tick(q1);
            const first = jobs(q1)[0];
            await execute(`UPDATE leads SET sent_follow_up_indexes = '[0]', last_follow_up_date = NOW() WHERE id = ?`, [first.lead_id]);
            const q2 = queue();
            await tick(q2);
            const second = jobs(q2)[0];
            expect(new Set([first.lead_id, second.lead_id])).toEqual(new Set([a, b]));
            expect(token(first)).not.toBe(token(second));
            // the first lead's step comes due again (a retry, a re-queued job): the SAME link, no new row
            await execute(`UPDATE leads SET sent_follow_up_indexes = NULL, last_follow_up_date = NULL WHERE id = ?`, [first.lead_id]);
            await execute(`UPDATE leads SET sent_follow_up_indexes = '[0]' WHERE id = ?`, [second.lead_id]);
            const q3 = queue();
            await tick(q3);
            expect(jobs(q3)[0].lead_id).toBe(first.lead_id);
            expect(token(jobs(q3)[0])).toBe(token(first));
            expect(await links(a)).toHaveLength(1);
            expect(await links(b)).toHaveLength(1);
        });

        it("a view is counted on that lead's link (the count and the last-viewed time of the Raise profile), and reuse keeps the same row", async () => {
            const lead = await linkLead();
            const url = await resolver.deckLinkResolver(F.WS, lead)();
            const token = url.split("/deck/")[1];
            const found = await deck.resolveToken(token);
            expect(found).toMatchObject({ workspace_id: F.WS });
            await deck.recordView(found.link_id);
            await deck.recordView(found.link_id);
            expect(await resolver.deckLinkResolver(F.WS, lead)()).toBe(url);
            const rows = await links(lead);
            expect(rows).toHaveLength(1);
            expect(Number(rows[0].view_count)).toBe(2);
            expect(rows[0].last_viewed_at).toBeTruthy();
            // the founder's own list shows it
            expect((await deck.listLinks(ctx(F.WS))).find((l: any) => l.token === token)).toMatchObject({ view_count: 2, target_id: lead, status: "active" });
        });

        it("an expired or revoked link is not reused: a new one is made; a link with under 14 days left is replaced but the old one still works until it ends", async () => {
            const lead = await linkLead();
            const url1 = await resolver.deckLinkResolver(F.WS, lead)();
            const [first] = await links(lead);
            await execute(`UPDATE raise_deck_links SET expires_at = NOW(3) + INTERVAL 5 DAY WHERE id = ?`, [first.id]);
            const url2 = await resolver.deckLinkResolver(F.WS, lead)();
            expect(url2).not.toBe(url1);
            expect(await deck.resolveToken(url1.split("/deck/")[1])).not.toBeNull();
            await execute(`UPDATE raise_deck_links SET expires_at = NOW(3) - INTERVAL 1 DAY WHERE id = ?`, [first.id]);
            expect(await deck.resolveToken(url1.split("/deck/")[1])).toBeNull();
            expect(await resolver.deckLinkResolver(F.WS, lead)()).toBe(url2);
            await execute(`UPDATE raise_deck_links SET revoked_at = NOW(3) WHERE token = ?`, [url2.split("/deck/")[1]]);
            const url3 = await resolver.deckLinkResolver(F.WS, lead)();
            expect(url3).not.toBe(url2);
            expect(await links(lead)).toHaveLength(3);
        });

        it("sendFollowUpMessage sends the text with the lead's link in it (the same link the cron would have used)", async () => {
            const lead = await linkLead();
            const r = await sendFu(lead, TEXT);
            expect(r).toMatchObject({ success: true });
            expect(sent).toHaveLength(1);
            expect(sent[0]).toMatch(new RegExp(`^Hi Jordan, our deck is here: ${LINK_RE.source}$`));
            expect(JSON.parse(await sentIdx(lead))).toEqual([0]);
            const rows = await links(lead);
            expect(rows).toHaveLength(1);
            expect(sent[0]).toContain(rows[0].token);
        });

        it("sendFollowUpMessage never sends a text that still has the variable even if it never went through the personaliser (no sender account)", async () => {
            const lead = await linkLead({ assigned_account_id: null });
            await execute(`UPDATE campaigns SET linkedin_account_id = NULL WHERE id = ?`, [CAMP]);
            try {
                const r = await sendFu(lead, TEXT);
                expect(r).toMatchObject({ success: false, skipped: true, held: true });
                expect(sent).toEqual([]);
                expect(await sentIdx(lead)).toBe("[]");
            } finally {
                await execute(`UPDATE campaigns SET linkedin_account_id = ? WHERE id = ?`, [F.ACC, CAMP]);
            }
        });

        it("the email cron hands over the subject and the body with the link, and sendEmail sends exactly that", async () => {
            const lead = await emailLead();
            const q = queue();
            await runEmailCron(null, null, log, q);
            const [job] = jobs(q);
            expect(job.subject).toBe("Our deck, Jordan");
            expect(job.body).toMatch(new RegExp(`^Hi Jordan,\\n\\nThe deck: ${LINK_RE.source}\\n\\nPriya$`));
            expect((await links(lead))).toHaveLength(1);
            const r = await sendEmail(null, { ...job }, log);
            expect(r).toMatchObject({ success: true });
            expect(mocks.sendMail).toHaveBeenCalledTimes(1);
            const mail = mocks.sendMail.mock.calls[0]![0];
            expect(mail.html).toContain(job.body.match(LINK_RE)[0]);
            expect(mail.html).not.toMatch(/deck_link/);
            expect(await links(lead)).toHaveLength(1);
        });

        it("sendEmail fills a raw body for a lead too (a path that never went through the cron)", async () => {
            const lead = await emailLead();
            const r = await sendEmail(null, { email_account_id: EA, to_address: "x@example.test", subject: "Deck for {{first_name}}", body: "See {{deck_link}}", lead_id: lead }, log);
            expect(r).toMatchObject({ success: true });
            const mail = mocks.sendMail.mock.calls[0]![0];
            expect(mail.subject).toBe("Deck for Jordan");
            expect(mail.html).toMatch(LINK_RE);
        });
    });

    describe("tenant isolation and the life of a link", () => {
        it("a lead of workspace A never gets workspace B's deck, and the other way round", async () => {
            await upload(F.WS, "A");
            const leadA = await linkLead();
            const leadB = await F.lead(await F.campaign({ workspace_id: F.WS2, name: "B campaign", linkedin_account_id: null, lead_sheet_id: `${F.SHEET}-b`, status: "draft" }), { workspace_id: F.WS2, lead_sheet_id: `${F.SHEET}-b`, assigned_account_id: null });
            // B has no deck of its own: its lead gets none, although A has one
            await expect(resolver.deckLinkResolver(F.WS2, leadB)()).rejects.toMatchObject({ reason: "no_deck" });
            // a lead id from the other workspace is "not found", from either side, and nothing is written
            await expect(resolver.deckLinkResolver(F.WS, leadB)()).rejects.toMatchObject({ reason: "link_failed" });
            await expect(resolver.deckLinkResolver(F.WS2, leadA)()).rejects.toMatchObject({ reason: "link_failed" });
            await expect(deck.linkForLead(F.WS2, leadA)).rejects.toMatchObject({ status: 404 });
            expect(await allLinks(F.WS2)).toBe(0);
            expect(await allLinks(F.WS)).toBe(0);
            // once B uploads its own, each lead's link serves its own workspace's file
            await upload(F.WS2, "B");
            const urlA = await resolver.deckLinkResolver(F.WS, leadA)();
            const urlB = await resolver.deckLinkResolver(F.WS2, leadB)();
            const a = await deck.resolveToken(urlA.split("/deck/")[1]);
            const b = await deck.resolveToken(urlB.split("/deck/")[1]);
            expect(a).toMatchObject({ workspace_id: F.WS });
            expect(b).toMatchObject({ workspace_id: F.WS2 });
            expect(a.file.workspace_id).toBe(F.WS);
            expect(b.file.workspace_id).toBe(F.WS2);
            expect(String(a.file.storage_key).startsWith(`ws/${F.WS}/`)).toBe(true);
            expect(String(b.file.storage_key).startsWith(`ws/${F.WS2}/`)).toBe(true);
            expect(a.file.id).not.toBe(b.file.id);
            expect(await links(leadA, F.WS2)).toEqual([]);
            expect(await links(leadB, F.WS)).toEqual([]);
        });

        it("deleting the deck kills the links, the next message is held, and a re-upload gets a fresh link", async () => {
            await upload(F.WS);
            const lead = await linkLead();
            const url = await resolver.deckLinkResolver(F.WS, lead)();
            expect(await deck.resolveToken(url.split("/deck/")[1])).not.toBeNull();
            const gone = await deck.deleteDeck(ctx(F.WS), filesCtx());
            expect(gone.links_revoked).toBeGreaterThanOrEqual(1);
            expect(await deck.resolveToken(url.split("/deck/")[1])).toBeNull();
            const q = queue();
            const out = await tick(q);
            expect(q.add).not.toHaveBeenCalled();
            expect(out.details[0]).toMatchObject({ action: "held_deck_link", reason: "no_deck" });
            expect(await sendFu(lead, TEXT)).toMatchObject({ held: true });
            await upload(F.WS, "again");
            const url2 = await resolver.deckLinkResolver(F.WS, lead)();
            expect(url2).not.toBe(url);
            expect(await deck.resolveToken(url2.split("/deck/")[1])).not.toBeNull();
        });

        it("a replaced deck is what the lead's existing link serves", async () => {
            await upload(F.WS, "one");
            const lead = await linkLead();
            const url = await resolver.deckLinkResolver(F.WS, lead)();
            const before = (await deck.resolveToken(url.split("/deck/")[1])).file.id;
            await upload(F.WS, "two");
            expect(await resolver.deckLinkResolver(F.WS, lead)()).toBe(url);
            expect((await deck.resolveToken(url.split("/deck/")[1])).file.id).not.toBe(before);
        });

        describe("at the cap of 1000 active links the shared workspace link is used (the cap itself is unchanged)", () => {
            const fillCap = async () => {
                const n = deck.MAX_LINKS as number;
                await execute(`INSERT INTO raise_deck_links (id, workspace_id, token, label) SELECT UUID(), ?, CONCAT('cap-', seq), 'cap' FROM seq_1_to_${n}`, [F.WS]);
            };
            beforeEach(async () => { await upload(F.WS); });
            const sharedRows = () => query(`SELECT * FROM raise_deck_links WHERE workspace_id = ? AND target_id = ? ORDER BY created_at, id`, [F.WS, deck.SHARED_LINK_TARGET]);

            it("under the cap every lead has its own link (the default); the shared link is never made", async () => {
                const a = await linkLead();
                await resolver.deckLinkResolver(F.WS, a)();
                expect(await links(a)).toHaveLength(1);
                expect(await sharedRows()).toEqual([]);
                const r = resolver.deckLinkResolver(F.WS, a);
                await r();
                expect(r.shared).toBe(false);
            });

            it("at the cap the message is not held: it carries ONE shared link (30 days, labelled), the same for every lead, with an aggregate view count", async () => {
                await fillCap();
                const a = await linkLead();
                const b = await linkLead({ name: "Sam Rao", first_name: "Sam", last_name: "Rao" });
                const log2 = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
                const ra = resolver.deckLinkResolver(F.WS, a, log2);
                const urlA = await ra();
                const urlB = await resolver.deckLinkResolver(F.WS, b)();
                expect(urlA).toMatch(LINK_RE);
                expect(urlB).toBe(urlA);
                expect(ra.shared).toBe(true);
                expect(log2.info).toHaveBeenCalledWith(expect.objectContaining({ workspace_id: F.WS, lead_id: a }), expect.stringContaining("shared workspace link"));
                const rows = await sharedRows();
                expect(rows).toHaveLength(1);
                expect(rows[0]).toMatchObject({ label: "Shared campaign link", created_by: null, revoked_at: null, view_count: 0 });
                const days = Number((await queryOne(`SELECT TIMESTAMPDIFF(HOUR, NOW(3), expires_at) h FROM raise_deck_links WHERE id = ?`, [rows[0].id])).h) / 24;
                expect(days).toBeGreaterThan(29.9);
                expect(days).toBeLessThanOrEqual(30);
                // no per-lead link was made, and the cap was not raised for anything else (1000 filler rows plus the one shared link)
                expect(await links(a)).toEqual([]);
                expect(await links(b)).toEqual([]);
                expect(await allLinks(F.WS)).toBe(deck.MAX_LINKS + 1);
                // views of the shared link add up across leads
                const found = await deck.resolveToken(urlA.split("/deck/")[1]);
                expect(found).toMatchObject({ workspace_id: F.WS });
                await deck.recordView(found.link_id);
                await deck.recordView(found.link_id);
                expect(Number((await sharedRows())[0].view_count)).toBe(2);
            });

            it("the founder's own link creation still stops at the cap (400), only the sender's fallback is exempt", async () => {
                await fillCap();
                await expect(deck.createLink(ctx(F.WS), { label: "mine" })).rejects.toMatchObject({ status: 400 });
                await expect(deck.linkForTarget(ctx(F.WS), randomUUID())).rejects.toBeTruthy();
                expect(await allLinks(F.WS)).toBe(deck.MAX_LINKS);
            });

            it("a lead that already has a link of its own keeps it at the cap; a link under 14 days left or revoked renews the shared one the same way", async () => {
                const a = await linkLead();
                const own = await resolver.deckLinkResolver(F.WS, a)();
                await fillCap();
                expect(await resolver.deckLinkResolver(F.WS, a)()).toBe(own);
                const b = await linkLead({ name: "Sam Rao", first_name: "Sam", last_name: "Rao" });
                const shared1 = await resolver.deckLinkResolver(F.WS, b)();
                expect(shared1).not.toBe(own);
                await execute(`UPDATE raise_deck_links SET expires_at = NOW(3) + INTERVAL 5 DAY WHERE token = ?`, [shared1.split("/deck/")[1]]);
                const shared2 = await resolver.deckLinkResolver(F.WS, b)();
                expect(shared2).not.toBe(shared1);
                expect(await deck.resolveToken(shared1.split("/deck/")[1])).not.toBeNull();
                await execute(`UPDATE raise_deck_links SET revoked_at = NOW(3) WHERE token = ?`, [shared2.split("/deck/")[1]]);
                expect(await resolver.deckLinkResolver(F.WS, b)()).not.toBe(shared2);
                expect(await sharedRows()).toHaveLength(3);
            });

            it("once the cap clears, new leads get a link of their own again", async () => {
                await fillCap();
                const b = await linkLead();
                const shared = await resolver.deckLinkResolver(F.WS, b)();
                await execute(`DELETE FROM raise_deck_links WHERE workspace_id = ? AND label = 'cap'`, [F.WS]);
                const c = await linkLead({ name: "Mia Das", first_name: "Mia", last_name: "Das" });
                const own = await resolver.deckLinkResolver(F.WS, c)();
                expect(own).not.toBe(shared);
                expect(await links(c)).toHaveLength(1);
            });

            it("another workspace's cap never gives its leads this workspace's shared link, and the shared link serves its own workspace's deck", async () => {
                await upload(F.WS2, "B");
                const campB = await F.campaign({ workspace_id: F.WS2, name: "B campaign", linkedin_account_id: null, lead_sheet_id: `${F.SHEET}-b`, status: "draft" });
                const leadB = await F.lead(campB, { workspace_id: F.WS2, lead_sheet_id: `${F.SHEET}-b`, assigned_account_id: null });
                await fillCap();
                const a = await linkLead();
                const sharedA = await resolver.deckLinkResolver(F.WS, a)();
                const urlB = await resolver.deckLinkResolver(F.WS2, leadB)();
                expect(urlB).not.toBe(sharedA);
                expect((await deck.resolveToken(sharedA.split("/deck/")[1])).workspace_id).toBe(F.WS);
                expect((await deck.resolveToken(urlB.split("/deck/")[1])).workspace_id).toBe(F.WS2);
                expect(await allLinks(F.WS2)).toBe(1);
            });

            it("the follow-up cron, the email cron and the connection cron all keep sending at the cap and list deck_link_shared", async () => {
                await fillCap();
                const lead = await linkLead();
                const q = queue();
                const out = await tick(q);
                expect(jobs(q)).toHaveLength(1);
                expect(jobs(q)[0].message).toMatch(new RegExp(`^Hi Jordan, our deck is here: ${LINK_RE.source}$`));
                expect(out.details).toEqual(expect.arrayContaining([expect.objectContaining({ lead_id: lead, action: "deck_link_shared" })]));
                expect(out.details.some((d: any) => d.action === "held_deck_link")).toBe(false);

                const el = await emailLead();
                const eq = queue();
                const eout = await runEmailCron(null, null, log, eq);
                expect(jobs(eq)).toHaveLength(1);
                expect(jobs(eq)[0].body).toMatch(LINK_RE);
                expect(eout.details).toEqual(expect.arrayContaining([expect.objectContaining({ lead_id: el, action: "deck_link_shared" })]));

                const cl = await F.lead(CONN, { lead_sheet_id: SHEET_CONN, status: "profile_viewed", process_step: "connection_request", accepted_date: null });
                const cq = queue();
                const cout = await runConnect(null, cq, log);
                expect(jobs(cq)).toHaveLength(1);
                expect(jobs(cq)[0].message).toMatch(LINK_RE);
                expect(cout.details).toEqual(expect.arrayContaining([expect.objectContaining({ lead_id: cl, action: "deck_link_shared" })]));
                // one shared link served all three
                expect(await sharedRows()).toHaveLength(1);
            });
        });
    });
});
