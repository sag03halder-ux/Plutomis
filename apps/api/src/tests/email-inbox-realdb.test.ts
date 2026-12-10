/**
 * Unified email inbox against a REAL MariaDB.
 *
 * Skipped unless EMAIL_INBOX_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema, runner baseline 28 and migrations 29..60 applied.
 * Real services and routes run; only the outside world is faked through setEmailProviders (IMAP fetch, SMTP send, Unipile): nothing leaves the machine.
 * Never point it at a real database.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Fastify from "fastify";

const URL_ = process.env.EMAIL_INBOX_TEST_DATABASE_URL;
const noopLog: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return noopLog; } };

describe.skipIf(!URL_)("unified email inbox on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let ingest: any, send: any, threads: any, sync: any, providers: any, suppression: any, convState: any, searchSvc: any, cronJob: any;
    let app: any;

    const WS1 = "ws-mail-1", WS2 = "ws-mail-2";
    const OWNER = "u-mail-owner", ADMIN = "u-mail-admin", MEMBER = "u-mail-member", MEMBER2 = "u-mail-member2", VIEWER = "u-mail-viewer", OWNER2 = "u-mail-owner2";
    const WORKSPACES = [WS1, WS2];
    const USERS = [OWNER, ADMIN, MEMBER, MEMBER2, VIEWER, OWNER2];
    let n = 0;
    const uid = () => randomUUID();
    const calls = { smtp: [] as any[], unipile: [] as any[], smtpFail: null as string | null, smtpDelayMs: 0 };

    const ctxOf = (userId: string, role: string, ws = WS1) => ({ workspaceId: ws, userId, role, log: noopLog });

    async function wipe() {
        const mark = WORKSPACES.map(() => "?").join(",");
        for (const t of ["email_outbox", "email_drafts", "email_thread_user_state", "email_attachments", "email_participants", "email_message_refs", "email_messages", "email_threads", "email_inbox_accounts", "email_blacklist", "email_accounts", "contact_suppressions", "bot_conversation_state", "outbound_message_log", "pending_ai_replies", "search_index", "activity_event_entities", "activity_events", "person_identifiers", "people", "leads", "workspace_members"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, WORKSPACES).catch(() => undefined);
        }
        await execute(`DELETE FROM notifications WHERE user_id IN (${USERS.map(() => "?").join(",")})`, USERS).catch(() => undefined);
        await execute(`DELETE FROM workspaces WHERE id IN (${mark})`, WORKSPACES);
    }

    async function seed() {
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'WS1', ?), (?, 'WS2', ?)`, [WS1, OWNER, WS2, OWNER2]);
        await execute(
            `INSERT INTO workspace_members (workspace_id, user_id, role, source) VALUES (?, ?, 'admin', 'api'), (?, ?, 'member', 'api'), (?, ?, 'member', 'api'), (?, ?, 'viewer', 'api')`,
            [WS1, ADMIN, WS1, MEMBER, WS1, MEMBER2, WS1, VIEWER],
        );
    }

    async function account(ws: string, owner: string, over: Record<string, any> = {}) {
        const id = uid();
        const address = over.address ?? `box${++n}@mine.test`;
        await execute(
            `INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_user, status, daily_limit, sent_today, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 587, ?, ?, ?, 0, NOW(3), NOW(3))`,
            [id, ws, owner, over.name ?? `Box ${n}`, over.provider ?? "smtp", address, over.provider === "unipile" ? null : "smtp.mine.test", address, over.status ?? "active", over.limit ?? 50],
        );
        if (over.shared || over.provider === "unipile" || over.scope) {
            await execute(`INSERT INTO email_inbox_accounts (workspace_id, email_account_id, kind, shared, scope, external_account_id) VALUES (?, ?, ?, ?, ?, ?)`, [ws, id, over.provider === "unipile" ? "unipile" : "imap", over.shared ? 1 : 0, over.scope ?? "all", over.provider === "unipile" ? `uni-${id.slice(0, 8)}` : null]);
        }
        return (await queryOne(`SELECT * FROM email_accounts WHERE id = ?`, [id])) as any;
    }
    async function lead(ws: string, over: Record<string, any> = {}) {
        const id = over.id ?? uid();
        await execute(
            `INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, email, status, person_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))`,
            [id, ws, `sheet-${ws}`, over.profile ?? `prof-${++n}`, over.name ?? "Pat Prospect", "Pat", over.email ?? null, over.status ?? "messaged", over.person ?? null],
        );
        return id;
    }
    async function person(ws: string, name: string, emails: string[]) {
        const id = uid();
        await execute(`INSERT INTO people (id, workspace_id, full_name, source) VALUES (?, ?, ?, 'test')`, [id, ws, name]);
        for (const e of emails) await execute(`INSERT INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, 'email', ?)`, [uid(), ws, id, e]);
        return id;
    }

    const mail = (over: Record<string, any> = {}) => ({
        source: "imap" as const, messageId: `<${uid()}@them.test>`, from: { address: "pat@them.test", name: "Pat" }, to: [{ address: "box@mine.test" }], cc: [], bcc: [],
        subject: "Hello", text: "Hi there", html: null, date: new Date(), attachments: [], ...over,
    });
    const thread = (id: string) => queryOne(`SELECT * FROM email_threads WHERE id = ?`, [id]) as Promise<any>;
    const count = async (sql: string, p: any[] = []) => Number(((await queryOne(sql, p)) as any).n);

    const headers = (u: string, ws = WS1) => ({ "x-test-user": u, "x-workspace-id": ws });
    const api = (u: string, method: string, url: string, body?: any, ws = WS1) => app.inject({ method, url, headers: headers(u, ws), ...(body !== undefined ? { payload: body } : {}) });
    const dueNow = (id: string) => execute(`UPDATE email_outbox SET send_after = ? WHERE id = ?`, [new Date(Date.now() - 1000), id]);

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        ingest = await import("../services/inbox/email/ingest.service.js");
        send = await import("../services/inbox/email/send.service.js");
        threads = await import("../services/inbox/email/threads.service.js");
        sync = await import("../services/inbox/email/sync.service.js");
        providers = await import("../services/inbox/email/providers/index.js");
        suppression = await import("../services/bot/suppression.service.js");
        convState = await import("../services/bot/conversation-state.service.js");
        searchSvc = await import("../services/search-index.service.js");
        cronJob = await import("../queues/cron-email-inbox.job.js");
        await wipe();
        await seed();
        app = Fastify();
        app.decorate("authenticate", async (request: any, reply: any) => {
            const u = request.headers["x-test-user"];
            if (!u) return reply.code(401).send({ error: "unauthenticated" });
            request.auth = { userId: String(u) };
        });
        app.decorate("db", null);
        await app.register((await import("../routes/inbox-email/index.js")).default);
        await app.ready();
    }, 120_000);

    afterAll(async () => {
        providers?.resetEmailProviders();
        if (app) await app.close();
        if (execute) await wipe();
        await closePool?.();
    });

    beforeEach(async () => {
        calls.smtp = [];
        calls.unipile = [];
        calls.smtpFail = null;
        calls.smtpDelayMs = 0;
        send.installEmailSendScheduler(null);
        providers.setEmailProviders({
            smtpSend: async (_account: any, m: any) => {
                if (calls.smtpDelayMs) await new Promise((r) => setTimeout(r, calls.smtpDelayMs));
                if (calls.smtpFail) throw new Error(calls.smtpFail);
                calls.smtp.push(m);
                return { messageId: m.messageId };
            },
            imapFetch: async () => [],
            unipile: {
                list: async () => ({ items: [], cursor: null }),
                get: async () => null,
                send: async (_id: string, m: any) => {
                    calls.unipile.push(m);
                    return { providerId: `prov-${calls.unipile.length}`, messageId: null };
                },
                attachment: async () => ({ bytes: Buffer.from("pdf-bytes"), mime: "application/pdf", name: null }),
            },
        });
        for (const t of ["email_outbox", "email_drafts", "email_thread_user_state", "email_attachments", "email_participants", "email_message_refs", "email_messages", "email_threads", "email_inbox_accounts", "email_blacklist", "email_accounts", "contact_suppressions", "bot_conversation_state", "outbound_message_log", "pending_ai_replies", "search_index", "activity_event_entities", "activity_events", "person_identifiers", "people", "leads"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (?, ?)`, WORKSPACES).catch(() => undefined);
        }
        await execute(`DELETE FROM notifications WHERE user_id IN (${USERS.map(() => "?").join(",")})`, USERS);
    });

    // ------------------------------------------------------------------------------------------------ ingest
    describe("ingest", () => {
        it("stores a message once however often it arrives, from one source or two", async () => {
            const acc = await account(WS1, MEMBER);
            const m = mail({ messageId: "<same@them.test>" });
            const a = await ingest.ingestEmail(acc, m);
            const b = await ingest.ingestEmail(acc, m);
            const c = await ingest.ingestEmail(acc, { ...m, source: "unipile", providerId: "e-1", messageId: "<SAME@them.test>" });
            expect(a.inserted).toBe(true);
            expect(b).toMatchObject({ inserted: false, reason: "duplicate" });
            expect(c).toMatchObject({ inserted: false, reason: "duplicate" });
            expect(await count(`SELECT COUNT(*) AS n FROM email_messages WHERE email_account_id = ?`, [acc.id])).toBe(1);
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
        });

        it("ingests the same message in parallel exactly once", async () => {
            const acc = await account(WS1, MEMBER);
            const m = mail({ messageId: "<par@them.test>" });
            const results = await Promise.all(Array.from({ length: 12 }, () => ingest.ingestEmail(acc, m)));
            expect(results.filter((r: any) => r.inserted)).toHaveLength(1);
            expect(await count(`SELECT COUNT(*) AS n FROM email_messages WHERE email_account_id = ?`, [acc.id])).toBe(1);
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
        });

        it("a reply that arrives before its parent joins the same thread, with aggregates in order", async () => {
            const acc = await account(WS1, MEMBER);
            const t0 = Date.now() - 3600_000;
            const parent = mail({ messageId: "<p1@them.test>", subject: "Pricing", text: "first", date: new Date(t0) });
            const reply = mail({ messageId: "<p2@mine.test>", inReplyTo: "<p1@them.test>", references: ["<p1@them.test>"], from: { address: acc.email_address }, to: [{ address: "pat@them.test" }], subject: "Re: Pricing", text: "second", date: new Date(t0 + 60_000) });
            const third = mail({ messageId: "<p3@them.test>", inReplyTo: "<p2@mine.test>", references: ["<p1@them.test>", "<p2@mine.test>"], subject: "Re: Pricing", text: "third", date: new Date(t0 + 120_000) });
            const r3 = await ingest.ingestEmail(acc, third); // newest first
            const r2 = await ingest.ingestEmail(acc, reply);
            const r1 = await ingest.ingestEmail(acc, parent); // parent last
            void [r1, r2, r3];
            const rows = (await query(`SELECT DISTINCT thread_id FROM email_messages WHERE email_account_id = ?`, [acc.id])) as any[];
            expect(rows).toHaveLength(1); // however they arrived, they end as one
            const t = await thread(rows[0].thread_id);
            expect(Number(t.message_count)).toBe(3);
            expect(t.subject).toBe("Pricing");
            expect(t.snippet).toBe("third");
            expect(new Date(t.last_inbound_at).getTime()).toBe(t0 + 120_000);
            expect(new Date(t.last_outbound_at).getTime()).toBe(t0 + 60_000);
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
        });

        it("parent and child ingested at the same moment end in one thread", async () => {
            for (let round = 0; round < 5; round++) {
                const acc = await account(WS1, MEMBER);
                const parent = mail({ messageId: `<rp${round}@them.test>`, text: "parent", date: new Date(Date.now() - 60_000) });
                const child = mail({ messageId: `<rc${round}@them.test>`, inReplyTo: `<rp${round}@them.test>`, references: [`<rp${round}@them.test>`], text: "child" });
                await Promise.all([ingest.ingestEmail(acc, parent), ingest.ingestEmail(acc, child)]);
                const rows = (await query(`SELECT DISTINCT thread_id FROM email_messages WHERE email_account_id = ?`, [acc.id])) as any[];
                expect(rows).toHaveLength(1);
                expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
            }
        });

        it("merging keeps the per-user marks, drafts and assignment of the thread that disappears", async () => {
            const acc = await account(WS1, MEMBER, { shared: true });
            const child = mail({ messageId: "<mc@them.test>", inReplyTo: "<mp@them.test>", references: ["<mp@them.test>"], text: "child", date: new Date(Date.now() - 1000) });
            const r = await ingest.ingestEmail(acc, child);
            await threads.markThreads(ctxOf(MEMBER, "member"), [r.threadId], "star");
            await threads.assignThread(ctxOf(MEMBER, "member"), r.threadId, MEMBER);
            await ingest.ingestEmail(acc, mail({ messageId: "<mp@them.test>", text: "parent", date: new Date(Date.now() - 5000) }));
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
            const t = (await queryOne(`SELECT * FROM email_threads WHERE email_account_id = ?`, [acc.id])) as any;
            expect(t.assignee_user_id).toBe(MEMBER);
            const st = (await queryOne(`SELECT starred FROM email_thread_user_state WHERE thread_id = ? AND user_id = ?`, [t.id, MEMBER])) as any;
            expect(Number(st.starred)).toBe(1);
        });

        it("stores sanitised HTML only, blocks remote images, and records attachments", async () => {
            const acc = await account(WS1, MEMBER);
            const r = await ingest.ingestEmail(acc, mail({
                html: `<p onclick="x()">Hello</p><script>alert(1)</script><img src="https://cdn.test/a.png"><img src="https://t.test/p.gif" width="1" height="1">`, text: null,
                attachments: [{ name: "offer.pdf", mime: "application/pdf", size: 1234, content: Buffer.from("%PDF-1.4") }, { name: "x.bin", mime: "application/octet-stream", size: 99, providerRef: "att-9" }],
            }));
            const m = (await queryOne(`SELECT * FROM email_messages WHERE id = ?`, [r.messageId])) as any;
            expect(m.body_html).not.toMatch(/script|onclick|\ssrc=/);
            expect(m.body_html).toContain("data-blocked-src");
            expect(Number(m.remote_images)).toBe(1);
            expect(Number(m.trackers_removed)).toBe(1);
            expect(m.body_text).toContain("Hello");
            const atts = (await query(`SELECT name, status, blocked_reason, size_bytes FROM email_attachments WHERE message_id = ? ORDER BY name`, [r.messageId])) as any[];
            expect(atts.map((a) => [a.name, a.status])).toEqual([["offer.pdf", "blocked"], ["x.bin", "provider"]]); // no object storage in this run
            expect(atts[0].blocked_reason).toBe("storage_unavailable");
            expect(Number((await thread(r.threadId)).has_attachments)).toBe(1);
        });

        it("respects the account switch and the leads-only scope", async () => {
            const off = await account(WS1, MEMBER);
            await ingest.ingestEmail(off, mail());
            await threads.updateInboxAccount(ctxOf(MEMBER, "member"), off.id, { enabled: false });
            expect(await ingest.ingestEmail(off, mail())).toMatchObject({ inserted: false, reason: "disabled" });

            const scoped = await account(WS1, MEMBER, { scope: "leads_only" });
            await lead(WS1, { email: "known@them.test" });
            expect(await ingest.ingestEmail(scoped, mail({ from: { address: "news@spam.test" } }))).toMatchObject({ inserted: false, reason: "out_of_scope" });
            expect((await ingest.ingestEmail(scoped, mail({ from: { address: "KNOWN@them.test" } }))).inserted).toBe(true);
        });
    });

    // ------------------------------------------------------------------------------------------------ linking
    describe("linking to leads and people", () => {
        it("links on a confirmed email match, to the person and the latest lead", async () => {
            const acc = await account(WS1, MEMBER);
            const p = await person(WS1, "Pat Prospect", ["pat@them.test"]);
            const older = await lead(WS1, { person: p, email: "pat@them.test", name: "Pat (old)" });
            await execute(`UPDATE leads SET updated_at = DATE_SUB(NOW(3), INTERVAL 5 DAY) WHERE id = ?`, [older]);
            const newer = await lead(WS1, { person: p, email: "pat@them.test", name: "Pat" });
            const r = await ingest.ingestEmail(acc, mail({ from: { address: "Pat@Them.Test" } }));
            const t = await thread(r.threadId);
            expect(t.person_id).toBe(p);
            expect(t.lead_id).toBe(newer);
            expect(t.link_source).toBe("email_match");
        });

        it("links a lead without a person by its email, and never by name", async () => {
            const acc = await account(WS1, MEMBER);
            const l = await lead(WS1, { email: "solo@them.test", name: "Solo Person" });
            const a = await ingest.ingestEmail(acc, mail({ from: { address: "solo@them.test", name: "Someone Else" } }));
            expect((await thread(a.threadId)).lead_id).toBe(l);
            const b = await ingest.ingestEmail(acc, mail({ from: { address: "other@elsewhere.test", name: "Solo Person" } }));
            const tb = await thread(b.threadId);
            expect(tb.lead_id).toBeNull();
            expect(tb.person_id).toBeNull();
        });

        it("does not guess when two different people match", async () => {
            const acc = await account(WS1, MEMBER);
            const p1 = await person(WS1, "A", ["a@them.test"]);
            const p2 = await person(WS1, "B", ["b@them.test"]);
            const r = await ingest.ingestEmail(acc, mail({ from: { address: "a@them.test" }, to: [{ address: "b@them.test" }, { address: acc.email_address }] }));
            const t = await thread(r.threadId);
            expect(t.person_id).toBeNull();
            expect(t.lead_id).toBeNull();
            void p1;
            void p2;
        });

        it("a manual link wins over the match and an unlink stops automatic linking; foreign ids are 404", async () => {
            const acc = await account(WS1, MEMBER);
            const auto = await lead(WS1, { email: "pat@them.test" });
            const other = await lead(WS1, { email: "someone@else.test", name: "Manual" });
            const foreign = await lead(WS2, { email: "pat@them.test" });
            const r = await ingest.ingestEmail(acc, mail());
            expect((await thread(r.threadId)).lead_id).toBe(auto);
            await threads.linkThread(ctxOf(MEMBER, "member"), r.threadId, { lead_id: other });
            let t = await thread(r.threadId);
            expect([t.lead_id, t.link_source]).toEqual([other, "manual"]);
            await ingest.ingestEmail(acc, mail({ inReplyTo: undefined, references: [], messageId: "<x2@them.test>", subject: "again" }));
            await expect(threads.linkThread(ctxOf(MEMBER, "member"), r.threadId, { lead_id: foreign })).rejects.toMatchObject({ status: 404 });
            await threads.linkThread(ctxOf(MEMBER, "member"), r.threadId, { unlink: true });
            const r2 = await ingest.ingestEmail(acc, mail({ messageId: "<x3@them.test>", inReplyTo: (await queryOne(`SELECT message_header AS h FROM email_messages WHERE thread_id = ? LIMIT 1`, [r.threadId]) as any).h }));
            expect(r2.threadId).toBe(r.threadId);
            t = await thread(r.threadId);
            expect([t.lead_id, t.person_id, t.link_source]).toEqual([null, null, "unlinked"]);
        });

        it("returns the Outreach row the lead modal opens", async () => {
            const acc = await account(WS1, MEMBER);
            const l = await lead(WS1, { email: "pat@them.test" });
            const r = await ingest.ingestEmail(acc, mail());
            const row = await threads.outreachRowForThread(ctxOf(MEMBER, "member"), r.threadId);
            expect(row).toMatchObject({ unlinked: true, lead_id: l });
            expect(row.outreach.leads).toHaveLength(1);
        });
    });

    // ------------------------------------------------------------------------------------------------ permissions
    describe("permission matrix and tenancy", () => {
        async function world() {
            const mine = await account(WS1, MEMBER, { name: "Member box" }); // private to MEMBER
            const shared = await account(WS1, OWNER, { name: "Shared box", shared: true });
            const ownerPrivate = await account(WS1, OWNER, { name: "Owner private" });
            const t = async (acc: any) => (await ingest.ingestEmail(acc, mail({ subject: `Thread of ${acc.name}` }))).threadId as string;
            return { mine, shared, ownerPrivate, tMine: await t(mine), tShared: await t(shared), tOwnerPrivate: await t(ownerPrivate) };
        }
        const ids = async (u: string) => ((await api(u, "GET", "/api/v1/inbox/email/threads?folder=all")).json().threads as any[]).map((x) => x.subject).sort();

        it("lists by role: owner and admin see all, a member own plus shared, a viewer shared only", async () => {
            await world();
            expect(await ids(OWNER)).toEqual(["Thread of Member box", "Thread of Owner private", "Thread of Shared box"]);
            expect(await ids(ADMIN)).toEqual(["Thread of Member box", "Thread of Owner private", "Thread of Shared box"]);
            expect(await ids(MEMBER)).toEqual(["Thread of Member box", "Thread of Shared box"]);
            expect(await ids(MEMBER2)).toEqual(["Thread of Shared box"]);
            expect(await ids(VIEWER)).toEqual(["Thread of Shared box"]);
            const accountsOf = async (u: string) => ((await api(u, "GET", "/api/v1/inbox/email/accounts")).json().accounts as any[]).map((a) => a.name).sort();
            expect(await accountsOf(MEMBER2)).toEqual(["Shared box"]);
            expect(await accountsOf(MEMBER)).toEqual(["Member box", "Shared box"]);
        });

        it("a thread of an account the caller cannot open answers like a missing one, on every route", async () => {
            const w = await world();
            const missing = uid();
            for (const [method, path, body] of [
                ["GET", `/threads/${w.tMine}`], ["GET", `/threads/${w.tMine}/person-row`], ["POST", `/threads/${w.tMine}/read`, { read: true }], ["POST", `/threads/${w.tMine}/archive`, { archived: true }],
                ["POST", `/threads/${w.tMine}/star`, { starred: true }], ["POST", `/threads/${w.tMine}/assign`, { user_id: MEMBER }], ["POST", `/threads/${w.tMine}/reply`, { body: "x" }],
                ["POST", `/threads/${w.tMine}/forward`, { to: "a@b.co" }], ["POST", `/threads/${w.tMine}/link`, { unlink: true }],
            ] as any[]) {
                const hidden = await api(MEMBER2, method, `/api/v1/inbox/email${path}`, body);
                const gone = await api(MEMBER2, method, `/api/v1/inbox/email${path.replace(w.tMine, missing)}`, body);
                expect([method + path, hidden.statusCode]).toEqual([method + path, 404]);
                expect(hidden.json()).toEqual(gone.json());
            }
            expect((await api(MEMBER2, "POST", "/api/v1/inbox/email/threads/bulk", { ids: [w.tShared, w.tMine], action: "star" })).statusCode).toBe(404);
            expect(await count(`SELECT COUNT(*) AS n FROM email_thread_user_state WHERE user_id = ?`, [MEMBER2])).toBe(0); // nothing changed
            expect((await api(MEMBER2, "POST", "/api/v1/inbox/email/compose", { email_account_id: w.mine.id, to: "a@b.co", body: "x" })).statusCode).toBe(404);
            expect((await api(MEMBER2, "PATCH", `/api/v1/inbox/email/accounts/${w.mine.id}`, { shared: true })).statusCode).toBe(404);
        });

        it("a foreign workspace's ids are 404 and the header cannot be paired with them", async () => {
            const w = await world();
            const acc2 = await account(WS2, OWNER2);
            const t2 = (await ingest.ingestEmail(acc2, mail())).threadId;
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads/${t2}`)).statusCode).toBe(404);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc2.id, to: "a@b.co", body: "x" })).statusCode).toBe(404);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads/${w.tShared}`, undefined, WS2)).statusCode).toBe(403); // not a member of WS2
            expect((await api(OWNER2, "GET", `/api/v1/inbox/email/threads/${w.tShared}`, undefined, WS2)).statusCode).toBe(404);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/${w.tShared}/link`, { lead_id: await lead(WS2) })).statusCode).toBe(404);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?workspace_id=${WS2}`)).statusCode).toBe(403);
            expect((await api(OWNER, "PUT", `/api/v1/inbox/email/drafts/${uid()}`, { email_account_id: acc2.id, body: "x" })).statusCode).toBe(404);
        });

        it("viewers read shared mail and may mark their own state, nothing else", async () => {
            const w = await world();
            expect((await api(VIEWER, "GET", `/api/v1/inbox/email/threads/${w.tShared}`)).statusCode).toBe(200);
            expect((await api(VIEWER, "POST", `/api/v1/inbox/email/threads/${w.tShared}/read`, { read: true })).statusCode).toBe(200);
            expect((await api(VIEWER, "POST", `/api/v1/inbox/email/threads/${w.tShared}/star`, { starred: true })).statusCode).toBe(200);
            for (const [method, path, body] of [
                ["POST", `/threads/${w.tShared}/assign`, { user_id: VIEWER }], ["POST", `/threads/${w.tShared}/link`, { unlink: true }], ["POST", `/threads/${w.tShared}/reply`, { body: "x" }],
                ["POST", `/threads/${w.tShared}/forward`, { to: "a@b.co" }], ["POST", `/compose`, { email_account_id: w.shared.id, to: "a@b.co", body: "x" }],
                ["PUT", `/drafts/${uid()}`, { email_account_id: w.shared.id, body: "x" }], ["PATCH", `/accounts/${w.shared.id}`, { enabled: false }], ["POST", `/accounts/${w.shared.id}/sync`, {}],
            ] as any[]) {
                expect([path, (await api(VIEWER, method, `/api/v1/inbox/email${path}`, body)).statusCode]).toEqual([path, 403]);
            }
        });

        it("only the account owner, an admin or the workspace owner changes sharing; sharing changes who sees and searches it", async () => {
            const w = await world();
            expect((await api(MEMBER2, "PATCH", `/api/v1/inbox/email/accounts/${w.shared.id}`, { shared: false })).statusCode).toBe(403);
            expect((await api(MEMBER, "PATCH", `/api/v1/inbox/email/accounts/${w.mine.id}`, { shared: true })).statusCode).toBe(200);
            expect(await ids(MEMBER2)).toContain("Thread of Member box");
            expect((await api(ADMIN, "PATCH", `/api/v1/inbox/email/accounts/${w.shared.id}`, { shared: false })).statusCode).toBe(200);
            expect(await ids(MEMBER2)).not.toContain("Thread of Shared box");
            const hit = async (u: string) => (await searchSvc.searchWorkspace({ workspaceId: WS1, userId: u, q: "Thread of Member", types: ["email_thread"], mode: "auto" })).hits.length;
            expect(await hit(MEMBER2)).toBe(1); // shared now: the workspace search finds it
            await api(MEMBER, "PATCH", `/api/v1/inbox/email/accounts/${w.mine.id}`, { shared: false });
            expect(await hit(MEMBER2)).toBe(0);
            expect(await hit(MEMBER)).toBe(1);
        });

        it("assignment targets must be members who can open the mailbox", async () => {
            const w = await world();
            expect((await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${w.tMine}/assign`, { user_id: MEMBER2 })).statusCode).toBe(400); // private account
            expect((await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${w.tMine}/assign`, { user_id: "u-nobody" })).statusCode).toBe(400);
            expect((await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${w.tMine}/assign`, { user_id: ADMIN })).statusCode).toBe(200);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/${w.tShared}/assign`, { user_id: MEMBER2 })).statusCode).toBe(200);
            const notes = (await query(`SELECT type, user_id FROM notifications WHERE type = 'email_assigned' AND user_id IN (${USERS.map(() => "?").join(",")}) ORDER BY user_id`, USERS)) as any[];
            expect(notes.map((x) => x.user_id).sort()).toEqual([ADMIN, MEMBER2].sort());
        });
    });

    // ------------------------------------------------------------------------------------------------ list and marks
    describe("list, marks, snooze, search", () => {
        it("unread, archive, star and snooze are per user and come back as the model says", async () => {
            const acc = await account(WS1, OWNER, { shared: true });
            const r = await ingest.ingestEmail(acc, mail({ date: new Date(Date.now() - 60_000) }));
            const list = async (u: string, role: string, folder = "inbox", extra = "") => ((await api(u, "GET", `/api/v1/inbox/email/threads?folder=${folder}${extra}`)).json().threads as any[]);
            expect((await list(OWNER, "owner"))[0].unread).toBe(true);
            await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/read`, { read: true });
            expect((await list(OWNER, "owner"))[0].unread).toBe(false);
            expect((await list(MEMBER, "member"))[0].unread).toBe(true); // someone else's read does not count
            await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/read`, { read: false });
            expect((await list(OWNER, "owner"))[0].unread).toBe(true);

            await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/archive`, { archived: true });
            expect(await list(OWNER, "owner")).toHaveLength(0);
            expect(await list(OWNER, "owner", "archived")).toHaveLength(1);
            expect(await list(MEMBER, "member")).toHaveLength(1);
            await ingest.ingestEmail(acc, mail({ messageId: "<new@them.test>", inReplyTo: (await queryOne(`SELECT message_header AS h FROM email_messages WHERE thread_id = ? LIMIT 1`, [r.threadId]) as any).h }));
            expect(await list(OWNER, "owner")).toHaveLength(1); // a new inbound message brings it back
            expect((await list(OWNER, "owner"))[0].archived).toBe(false);

            const until = new Date(Date.now() + 3600_000).toISOString();
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/snooze`, { until })).statusCode).toBe(200);
            expect(await list(OWNER, "owner")).toHaveLength(0);
            expect(await list(OWNER, "owner", "snoozed")).toHaveLength(1);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/snooze`, { until: new Date(Date.now() - 1000).toISOString() })).statusCode).toBe(400);
            await execute(`UPDATE email_thread_user_state SET snoozed_until = ? WHERE thread_id = ?`, [new Date(Date.now() - 60_000), r.threadId]);
            expect(await list(OWNER, "owner")).toHaveLength(1); // the snooze simply ended

            await api(OWNER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/star`, { starred: true });
            expect(await list(OWNER, "owner", "starred")).toHaveLength(1);
            expect(await list(MEMBER, "member", "starred")).toHaveLength(0);
            const counts = (await api(OWNER, "GET", `/api/v1/inbox/email/counts`)).json().counts;
            expect(counts).toMatchObject({ starred: 1, snoozed: 0 });
        });

        it("bulk marks up to 100 and filters by account, assignee, unread, linked and text; pages with a cursor", async () => {
            const acc = await account(WS1, OWNER, { shared: true });
            for (let i = 0; i < 5; i++) await ingest.ingestEmail(acc, mail({ subject: `Topic ${i} quote`, from: { address: `p${i}@them.test`, name: `Person ${i}` }, date: new Date(Date.now() - i * 60_000) }));
            const page1 = (await api(OWNER, "GET", `/api/v1/inbox/email/threads?limit=2`)).json();
            expect(page1.threads).toHaveLength(2);
            const page2 = (await api(OWNER, "GET", `/api/v1/inbox/email/threads?limit=2&cursor=${page1.next_cursor}`)).json();
            expect(page2.threads.map((t: any) => t.id)).not.toContain(page1.threads[0].id);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?cursor=garbage`)).statusCode).toBe(400);
            const all = (await api(OWNER, "GET", `/api/v1/inbox/email/threads?limit=100`)).json().threads.map((t: any) => t.id);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/bulk`, { ids: all, action: "read" })).json().updated).toBe(5);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?unread=1`)).json().threads).toHaveLength(0);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?q=${encodeURIComponent("Person 3")}`)).json().threads).toHaveLength(1);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?q=quote`)).json().threads).toHaveLength(5);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?q=${encodeURIComponent("50%_")}`)).json().threads).toHaveLength(0); // LIKE wildcards are escaped
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?assignee=unassigned`)).json().threads).toHaveLength(5);
            expect((await api(OWNER, "GET", `/api/v1/inbox/email/threads?linked=1`)).json().threads).toHaveLength(0);
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/threads/bulk`, { ids: Array.from({ length: 101 }, () => uid()), action: "read" })).statusCode).toBe(400);
        });

        it("indexes a thread for the unified search with the subject and a snippet, tenant scoped", async () => {
            const acc = await account(WS1, OWNER, { shared: true });
            await ingest.ingestEmail(acc, mail({ subject: "Zebra contract renewal", text: "Please see the attached terms" }));
            const hits = (await searchSvc.searchWorkspace({ workspaceId: WS1, userId: MEMBER, q: "zebra", types: ["email_thread"], mode: "auto" })).hits;
            expect(hits).toHaveLength(1);
            expect(hits[0].title).toBe("Zebra contract renewal");
            expect(hits[0].href).toMatch(/^\/inbox\?channel=email&thread=/);
            expect((await searchSvc.searchWorkspace({ workspaceId: WS2, userId: OWNER2, q: "zebra", types: ["email_thread"], mode: "auto" })).hits).toHaveLength(0);
            const row = (await queryOne(`SELECT body FROM search_index WHERE entity_type = 'email_thread' AND workspace_id = ?`, [WS1])) as any;
            expect(String(row.body).length).toBeLessThan(400); // the snippet, never the whole body
        });
    });

    // ------------------------------------------------------------------------------------------------ notifications
    describe("notifications and activity", () => {
        it("a reply from a lead notifies the assignee, else the account owner, once", async () => {
            const acc = await account(WS1, MEMBER);
            const l = await lead(WS1, { email: "pat@them.test", name: "Pat Prospect" });
            const first = await ingest.ingestEmail(acc, mail({ messageId: "<n1@them.test>" }));
            const notes = async (u: string) => (await query(`SELECT * FROM notifications WHERE user_id = ? AND type = 'lead_replied'`, [u])) as any[];
            expect(await notes(MEMBER)).toHaveLength(1);
            await ingest.ingestEmail(acc, mail({ messageId: "<n1@them.test>" })); // duplicate: no second notice
            expect(await notes(MEMBER)).toHaveLength(1);
            await threads.assignThread(ctxOf(MEMBER, "member"), first.threadId, ADMIN);
            await ingest.ingestEmail(acc, mail({ messageId: "<n2@them.test>", inReplyTo: "<n1@them.test>" }));
            expect(await notes(ADMIN)).toHaveLength(1);
            expect(await notes(MEMBER)).toHaveLength(1);
            expect(await count(`SELECT COUNT(*) AS n FROM activity_events WHERE workspace_id = ? AND entity_id = ? AND action = 'email_received'`, [WS1, l])).toBe(2);
        });

        it("an old message (a backfill) is stored quietly", async () => {
            const acc = await account(WS1, MEMBER);
            await lead(WS1, { email: "pat@them.test" });
            await ingest.ingestEmail(acc, mail({ date: new Date(Date.now() - 30 * 86400_000) }));
            expect(await count(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?`, [MEMBER])).toBe(0);
        });
    });

    // ------------------------------------------------------------------------------------------------ sending
    describe("compose, reply, forward through the B0 rails", () => {
        async function replyFixture(over: Record<string, any> = {}) {
            const acc = await account(WS1, MEMBER, over);
            const l = await lead(WS1, { email: "pat@them.test", profile: `prof-${uid().slice(0, 6)}` });
            const r = await ingest.ingestEmail(acc, mail({ messageId: "<orig@them.test>", subject: "Pricing question", text: "How much?" }));
            return { acc, l, r };
        }

        it("queues for the undo window, then sends once after it, threaded, with the ledger entry, the stored message and the bot frozen", async () => {
            const { acc, l, r } = await replyFixture();
            const res = await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "It is 20 per seat." });
            expect(res.statusCode).toBe(202);
            const out = res.json().outbox;
            expect(out).toMatchObject({ status: "queued", can_undo: true, subject: "Re: Pricing question" });
            expect(out.to).toEqual([{ address: "pat@them.test", name: "Pat" }]);
            expect(new Date(out.send_at).getTime() - Date.now()).toBeGreaterThan(8000);
            expect(await send.dispatchOutbox(out.id)).toEqual({ status: "skipped" }); // still inside the window
            expect(calls.smtp).toHaveLength(0);

            await dueNow(out.id);
            expect(await send.dispatchOutbox(out.id)).toEqual({ status: "sent" });
            expect(await send.dispatchOutbox(out.id)).toEqual({ status: "skipped" }); // never twice
            expect(calls.smtp).toHaveLength(1);
            expect(calls.smtp[0]).toMatchObject({ inReplyTo: "<orig@them.test>", subject: "Re: Pricing question", text: "It is 20 per seat." });
            expect(calls.smtp[0].references).toContain("<orig@them.test>");
            expect(calls.smtp[0].html).toBe("<p>It is 20 per seat.</p>");

            const stored = (await query(`SELECT * FROM email_messages WHERE thread_id = ? AND direction = 'out'`, [r.threadId])) as any[];
            expect(stored).toHaveLength(1);
            expect(stored[0].sent_by_user_id).toBe(MEMBER);
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1); // same thread
            expect(await count(`SELECT COUNT(*) AS n FROM outbound_message_log WHERE workspace_id = ? AND origin = 'email' AND provider_message_id = ?`, [WS1, calls.smtp[0].messageId])).toBe(1);
            const state = await convState.getConversationState(WS1, l);
            expect(state?.frozen).toBe(true);
            expect(state?.freeze_reason).toBe("human_reply");
            expect(Number(((await queryOne(`SELECT sent_today AS n FROM email_accounts WHERE id = ?`, [acc.id])) as any).n)).toBe(1);
            expect((await queryOne(`SELECT inbox_type FROM leads WHERE id = ?`, [l])) as any).toMatchObject({ inbox_type: "email" });
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/outbox/${out.id}`)).json().outbox).toMatchObject({ status: "sent" });
        });

        it("a bot reply queued for the lead is cancelled when a person answers by email", async () => {
            const { l, r } = await replyFixture();
            await execute(
                `INSERT INTO pending_ai_replies (id, workspace_id, lead_id, campaign_id, chat_id, message_id, status, run_after, created_at) VALUES (?, ?, ?, 'c', 'chat-1', 'm-1', 'pending', DATE_ADD(NOW(3), INTERVAL 5 MINUTE), NOW(3))`,
                [uid(), WS1, l],
            ).catch(() => undefined);
            const res = await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "Hi" });
            await dueNow(res.json().outbox.id);
            await send.dispatchOutbox(res.json().outbox.id);
            const pending = (await query(`SELECT status FROM pending_ai_replies WHERE lead_id = ?`, [l])) as any[];
            for (const p of pending) expect(p.status).not.toBe("pending");
        });

        it("undo cancels while queued, restores nothing sent, and answers too_late once claimed", async () => {
            const { r } = await replyFixture();
            const a = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "Oops" })).json().outbox;
            const undone = await api(MEMBER, "POST", `/api/v1/inbox/email/outbox/${a.id}/undo`);
            expect(undone.statusCode).toBe(200);
            expect(undone.json().outbox).toMatchObject({ status: "canceled", body: "Oops" });
            await dueNow(a.id);
            expect(await send.dispatchOutbox(a.id)).toEqual({ status: "skipped" }); // a canceled row is never sent
            expect(calls.smtp).toHaveLength(0);
            expect((await api(MEMBER, "POST", `/api/v1/inbox/email/outbox/${a.id}/undo`)).statusCode).toBe(200); // undoing twice is harmless

            const b = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "Go" })).json().outbox;
            await dueNow(b.id);
            await send.dispatchOutbox(b.id);
            const late = await api(MEMBER, "POST", `/api/v1/inbox/email/outbox/${b.id}/undo`);
            expect(late.statusCode).toBe(409);
            expect(late.json().error.code).toBe("too_late");
            expect(calls.smtp).toHaveLength(1);
            expect((await api(MEMBER2, "POST", `/api/v1/inbox/email/outbox/${b.id}/undo`)).statusCode).toBe(404); // someone else's queued send
        });

        it("undo racing the worker: exactly one side wins and the message is sent at most once", async () => {
            const { r } = await replyFixture();
            for (let i = 0; i < 8; i++) {
                const o = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: `race ${i}` })).json().outbox;
                await dueNow(o.id);
                const [d, u] = await Promise.all([send.dispatchOutbox(o.id), api(MEMBER, "POST", `/api/v1/inbox/email/outbox/${o.id}/undo`)]);
                const status = (await queryOne(`SELECT status FROM email_outbox WHERE id = ?`, [o.id])) as any;
                if (status.status === "canceled") expect(d.status).toBe("skipped");
                else {
                    expect(status.status).toBe("sent");
                    expect(u.statusCode).toBe(409);
                }
            }
            const sent = await count(`SELECT COUNT(*) AS n FROM email_outbox WHERE status = 'sent'`);
            expect(calls.smtp).toHaveLength(sent);
        });

        it("refuses a suppressed person at queue time and again at claim time, and the person cannot override", async () => {
            const { l, r } = await replyFixture();
            const queued = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "Before the stop" })).json().outbox;
            await suppression.suppressContact({ workspaceId: WS1, leadIds: [l], providerId: (await queryOne(`SELECT profile_id FROM leads WHERE id = ?`, [l]) as any).profile_id, reason: "stop_request" });
            const res = await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "After the stop" });
            expect(res.statusCode).toBe(409);
            expect(res.json().error).toMatchObject({ code: "recipient_suppressed", recipients: ["pat@them.test"] });
            expect((await api(OWNER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: (await queryOne(`SELECT email_account_id AS a FROM email_threads WHERE id = ?`, [r.threadId]) as any).a, to: "PAT@them.test", body: "x" })).statusCode).toBe(409);
            await dueNow(queued.id);
            expect(await send.dispatchOutbox(queued.id)).toEqual({ status: "blocked", reason: "suppressed" });
            expect(calls.smtp).toHaveLength(0);
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/outbox/${queued.id}`)).json().outbox).toMatchObject({ status: "blocked", reason: "suppressed" });
            expect(await count(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = 'email_send_failed'`, [MEMBER])).toBe(1);
            // a person with the same address on another lead of the same person is covered as well
            const sibling = await lead(WS1, { email: "pat@them.test", profile: "sibling-prof" });
            const comp = await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: (await queryOne(`SELECT email_account_id AS a FROM email_threads WHERE id = ?`, [r.threadId]) as any).a, to: "pat@them.test", body: "x" });
            expect(comp.statusCode).toBe(409);
            void sibling;
        });

        it("refuses a blacklisted address", async () => {
            const { acc } = await replyFixture();
            await execute(`INSERT INTO email_blacklist (id, workspace_id, email_address, created_at, updated_at) VALUES (?, ?, 'blocked@them.test', NOW(3), NOW(3))`, [uid(), WS1]);
            const res = await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "Blocked@Them.test", body: "x" });
            expect(res.statusCode).toBe(409);
            expect(res.json().error.code).toBe("recipient_blacklisted");
        });

        it("the daily cap holds under parallel sends: exactly the cap goes out, the rest are blocked with the slot returned", async () => {
            const acc = await account(WS1, MEMBER, { limit: 3 });
            const outs: string[] = [];
            for (let i = 0; i < 9; i++) {
                const res = await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: `new${i}@somewhere.test`, subject: `S${i}`, body: `Body ${i}` });
                expect(res.statusCode).toBe(202);
                outs.push(res.json().outbox.id);
            }
            await execute(`UPDATE email_outbox SET send_after = ?`, [new Date(Date.now() - 1000)]);
            calls.smtpDelayMs = 20;
            const results = await Promise.all(outs.map((id) => send.dispatchOutbox(id)));
            expect(results.filter((r: any) => r.status === "sent")).toHaveLength(3);
            expect(results.filter((r: any) => r.reason === "daily_limit")).toHaveLength(6);
            expect(calls.smtp).toHaveLength(3);
            expect(Number(((await queryOne(`SELECT sent_today AS n FROM email_accounts WHERE id = ?`, [acc.id])) as any).n)).toBe(3);
            // the next compose is refused up front
            const more = await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "late@somewhere.test", body: "x" });
            expect(more.statusCode).toBe(429);
            expect(more.json().error.code).toBe("daily_limit");
        });

        it("a failed send gives the slot back, retries with a delay, and ends failed with a notice", async () => {
            const acc = await account(WS1, MEMBER, { limit: 5 });
            const o = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "x@somewhere.test", body: "Hi" })).json().outbox;
            calls.smtpFail = "550 mailbox unavailable";
            for (let attempt = 1; attempt <= 3; attempt++) {
                await dueNow(o.id);
                const r = await send.dispatchOutbox(o.id);
                expect(r.status).toBe(attempt < 3 ? "requeued" : "failed");
                expect(Number(((await queryOne(`SELECT sent_today AS n FROM email_accounts WHERE id = ?`, [acc.id])) as any).n)).toBe(0);
            }
            expect((await queryOne(`SELECT status, reason FROM email_outbox WHERE id = ?`, [o.id])) as any).toMatchObject({ status: "failed", reason: "send_failed" });
            expect(await count(`SELECT COUNT(*) AS n FROM outbound_message_log WHERE workspace_id = ? AND origin = 'email'`, [WS1])).toBe(0);
            expect(await count(`SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND type = 'email_send_failed'`, [MEMBER])).toBe(1);
        });

        it("the sweeper sends due rows, marks stuck sends failed (never resends) and purges nothing recent", async () => {
            const acc = await account(WS1, MEMBER);
            const a = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "due@somewhere.test", body: "Hi" })).json().outbox;
            const b = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "stuck@somewhere.test", body: "Hi" })).json().outbox;
            await dueNow(a.id);
            await execute(`UPDATE email_outbox SET status = 'sending', claimed_at = ? WHERE id = ?`, [new Date(Date.now() - 30 * 60_000), b.id]);
            const r = await cronJob.runCronEmailInboxJob(noopLog);
            expect(r.outbox).toMatchObject({ sent: 1, stuck: 1 });
            expect(calls.smtp).toHaveLength(1);
            expect((await queryOne(`SELECT status, reason FROM email_outbox WHERE id = ?`, [b.id])) as any).toMatchObject({ status: "failed", reason: "unknown_outcome" });
        });

        it("forward carries the original text and starts a new thread; reply-all adds the other recipients without the mailbox itself", async () => {
            const acc = await account(WS1, MEMBER);
            const r = await ingest.ingestEmail(acc, mail({ messageId: "<f1@them.test>", subject: "Quote", text: "The numbers", to: [{ address: acc.email_address }, { address: "boss@them.test" }], cc: [{ address: "cc@them.test" }] }));
            const fwd = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/forward`, { to: "friend@else.test", body: "FYI" })).json().outbox;
            expect(fwd.subject).toBe("Fwd: Quote");
            expect(fwd.body).toContain("---------- Forwarded message ----------");
            expect(fwd.body).toContain("The numbers");
            await dueNow(fwd.id);
            await send.dispatchOutbox(fwd.id);
            expect(calls.smtp[0].inReplyTo).toBeNull();
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(2);
            const all = (await api(MEMBER, "POST", `/api/v1/inbox/email/threads/${r.threadId}/reply`, { body: "Thanks all", reply_all: true })).json().outbox;
            expect(all.to.map((a: any) => a.address)).toEqual(["pat@them.test"]);
            expect(all.cc.map((a: any) => a.address).sort()).toEqual(["boss@them.test", "cc@them.test"]);
        });

        it("rejects empty bodies, missing recipients, too many recipients and an inactive account", async () => {
            const acc = await account(WS1, MEMBER);
            const paused = await account(WS1, MEMBER, { status: "paused" });
            const post = (b: any) => api(MEMBER, "POST", "/api/v1/inbox/email/compose", b);
            expect((await post({ email_account_id: acc.id, to: "a@b.co", body: "" })).statusCode).toBe(400);
            expect((await post({ email_account_id: acc.id, to: "nobody", body: "x" })).statusCode).toBe(400);
            expect((await post({ email_account_id: acc.id, to: Array.from({ length: 26 }, (_, i) => `u${i}@x.test`), body: "x" })).statusCode).toBe(400);
            const res = await post({ email_account_id: paused.id, to: "a@b.co", body: "x" });
            expect(res.statusCode).toBe(409);
            expect(res.json().error.code).toBe("account_not_active");
        });

        it("sends through Unipile for a Unipile account and keeps the provider id so the sent copy does not duplicate", async () => {
            const acc = await account(WS1, MEMBER, { provider: "unipile" });
            const o = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "u@somewhere.test", subject: "Via Unipile", body: "Hi" })).json().outbox;
            await dueNow(o.id);
            expect(await send.dispatchOutbox(o.id)).toEqual({ status: "sent" });
            expect(calls.unipile).toHaveLength(1);
            expect(calls.smtp).toHaveLength(0);
            const stored = (await queryOne(`SELECT provider_id, thread_id FROM email_messages WHERE email_account_id = ?`, [acc.id])) as any;
            expect(stored.provider_id).toBe("prov-1");
            const again = await ingest.ingestEmail(acc, mail({ source: "unipile", providerId: "prov-1", messageId: "<assigned-by-provider@x>", folder: "sent", from: { address: acc.email_address }, to: [{ address: "u@somewhere.test" }], subject: "Via Unipile" }));
            expect(again).toMatchObject({ inserted: false, reason: "duplicate" });
        });

        it("a message typed in the person's own mail client freezes the bot; one the platform sent does not", async () => {
            const acc = await account(WS1, MEMBER);
            const l = await lead(WS1, { email: "pat@them.test" });
            await ingest.ingestEmail(acc, mail({ messageId: "<h1@mine.test>", folder: "sent", from: { address: acc.email_address }, to: [{ address: "pat@them.test" }], subject: "From my client" }));
            expect((await convState.getConversationState(WS1, l))?.frozen).toBe(true);
            await execute(`DELETE FROM bot_conversation_state WHERE workspace_id = ?`, [WS1]);
            await execute(`INSERT INTO email_replies (id, workspace_id, email_account_id, lead_id, message_id, from_address, to_address, is_outgoing, received_at) VALUES (?, ?, ?, ?, '<seq1@mine.test>', ?, 'pat@them.test', 1, NOW(3))`, [uid(), WS1, acc.id, l, acc.email_address]);
            await ingest.ingestEmail(acc, mail({ messageId: "<seq1@mine.test>", folder: "sent", from: { address: acc.email_address }, to: [{ address: "pat@them.test" }], subject: "Sequence step" }));
            expect((await convState.getConversationState(WS1, l))?.frozen ?? false).toBe(false);
        });
    });

    // ------------------------------------------------------------------------------------------------ drafts
    describe("drafts autosave", () => {
        it("saves, updates and replaces a reply draft per thread, and keeps drafts private to their user", async () => {
            const acc = await account(WS1, OWNER, { shared: true });
            const r = await ingest.ingestEmail(acc, mail());
            const id1 = uid();
            const put = (u: string, id: string, body: string, extra: any = {}) => api(u, "PUT", `/api/v1/inbox/email/drafts/${id}`, { email_account_id: acc.id, thread_id: r.threadId, kind: "reply", body, ...extra });
            const a = await put(MEMBER, id1, "first");
            expect(a.statusCode).toBe(200);
            expect(a.json().draft).toMatchObject({ id: id1, body: "first", version: 1 });
            const b = await put(MEMBER, id1, "second", { to: "a@b.co, c@d.co" });
            expect(b.json().draft).toMatchObject({ body: "second", version: 2 });
            expect(b.json().draft.to).toHaveLength(2);
            const c = await put(MEMBER, uid(), "third"); // another autosave of the same thread replaces the draft
            expect(c.json().draft.body).toBe("third");
            expect(await count(`SELECT COUNT(*) AS n FROM email_drafts WHERE user_id = ?`, [MEMBER])).toBe(1);
            expect((await api(MEMBER2, "GET", `/api/v1/inbox/email/drafts`)).json().drafts).toHaveLength(0);
            expect((await api(MEMBER2, "PUT", `/api/v1/inbox/email/drafts/${id1}`, { email_account_id: acc.id, body: "steal" })).statusCode).toBe(404);
            expect((await api(MEMBER2, "DELETE", `/api/v1/inbox/email/drafts/${id1}`)).statusCode).toBe(404);
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/threads/${r.threadId}`)).json().drafts).toHaveLength(1);
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/counts`)).json().counts.drafts).toBe(1);
            const draftId = c.json().draft.id;
            expect((await api(MEMBER, "DELETE", `/api/v1/inbox/email/drafts/${draftId}`)).statusCode).toBe(200);
        });

        it("sending removes the draft it came from, and undo keeps it", async () => {
            const acc = await account(WS1, OWNER, { shared: true });
            const draft = uid();
            await api(MEMBER, "PUT", `/api/v1/inbox/email/drafts/${draft}`, { email_account_id: acc.id, kind: "compose", body: "Hello", to: "x@y.co", subject: "S" });
            const o1 = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "x@y.co", subject: "S", body: "Hello", draft_id: draft })).json().outbox;
            await api(MEMBER, "POST", `/api/v1/inbox/email/outbox/${o1.id}/undo`);
            expect(await count(`SELECT COUNT(*) AS n FROM email_drafts WHERE id = ?`, [draft])).toBe(1);
            const o2 = (await api(MEMBER, "POST", `/api/v1/inbox/email/compose`, { email_account_id: acc.id, to: "x@y.co", subject: "S", body: "Hello", draft_id: draft })).json().outbox;
            await dueNow(o2.id);
            await send.dispatchOutbox(o2.id);
            expect(await count(`SELECT COUNT(*) AS n FROM email_drafts WHERE id = ?`, [draft])).toBe(0);
        });
    });

    // ------------------------------------------------------------------------------------------------ sync, webhook, attachments
    describe("sync, Unipile webhook and attachments", () => {
        it("syncs an account from its provider, skips what it already has, and reports a provider error on the account", async () => {
            const acc = await account(WS1, MEMBER);
            const items = [mail({ messageId: "<s1@x>" }), mail({ messageId: "<s2@x>", subject: "Two" })];
            providers.setEmailProviders({ imapFetch: async () => items });
            const r1 = await sync.syncAccount(ctxOf(MEMBER, "member"), acc.id, 7);
            expect(r1).toMatchObject({ fetched: 2, inserted: 2 });
            const r2 = await sync.syncAccount(ctxOf(MEMBER, "member"), acc.id, 7);
            expect(r2).toMatchObject({ fetched: 2, inserted: 0, skipped: 2 });
            providers.setEmailProviders({ imapFetch: async () => { throw new Error("IMAP login failed"); } });
            const r3 = await sync.syncAccount(ctxOf(MEMBER, "member"), acc.id, 7);
            expect(r3.error).toContain("IMAP login failed");
            expect(((await api(MEMBER, "GET", "/api/v1/inbox/email/accounts")).json().accounts as any[])[0].last_error).toContain("IMAP login failed");
            await expect(sync.syncAccount(ctxOf(MEMBER2, "member"), acc.id, 7)).rejects.toMatchObject({ status: 404 });
        });

        it("two syncs of the same account never overlap", async () => {
            const acc = await account(WS1, MEMBER);
            let running = 0, maxRunning = 0;
            providers.setEmailProviders({ imapFetch: async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 80)); running--; return [mail()]; } });
            const [a, b] = await Promise.all([sync.syncAccountRow(acc, new Date(Date.now() - 86400_000)), sync.syncAccountRow(acc, new Date(Date.now() - 86400_000))]);
            expect(maxRunning).toBe(1);
            expect([a.locked, b.locked].filter(Boolean)).toHaveLength(1);
        });

        it("pulls Unipile accounts on the minute job and fetches a webhook event's message by id", async () => {
            const acc = await account(WS1, MEMBER, { provider: "unipile" });
            const ext = ((await queryOne(`SELECT external_account_id AS e FROM email_inbox_accounts WHERE email_account_id = ?`, [acc.id])) as any).e;
            const e1 = mail({ source: "unipile", providerId: "ue1", messageId: "<u1@x>", threadId: "th-1", subject: "Hello via Unipile" });
            const e2 = mail({ source: "unipile", providerId: "ue2", messageId: "<u2@x>", threadId: "th-1", subject: "Re: Hello via Unipile" });
            providers.setEmailProviders({ unipile: { list: async () => ({ items: [e1], cursor: null }), get: async (_a: string, id: string) => (id === "ue2" ? e2 : null) } });
            const cron = await cronJob.runCronEmailInboxJob(noopLog);
            expect(cron.sync).toMatchObject({ accounts: 1, inserted: 1 });
            expect(await sync.handleUnipileEmailEvent({ account_id: ext, email_id: "ue2" })).toMatchObject({ handled: true, inserted: true });
            expect(await sync.handleUnipileEmailEvent({ account_id: ext, email_id: "ue2" })).toMatchObject({ handled: true, inserted: false });
            expect(await sync.handleUnipileEmailEvent({ account_id: "someone-elses", email_id: "ue2" })).toMatchObject({ handled: false, reason: "unknown_account" });
            expect(await count(`SELECT COUNT(*) AS n FROM email_threads WHERE email_account_id = ?`, [acc.id])).toBe(1);
        });

        it("lists attachment info and streams a provider-held attachment only to people who can open the thread", async () => {
            const acc = await account(WS1, MEMBER, { provider: "unipile" });
            const r = await ingest.ingestEmail(acc, mail({ source: "unipile", providerId: "ue9", messageId: "<a1@x>", attachments: [{ name: "terms.pdf", mime: "application/pdf", size: 9, providerRef: "att-1" }] }));
            const att = (await queryOne(`SELECT id FROM email_attachments WHERE message_id = ?`, [r.messageId])) as any;
            const info = await api(MEMBER, "GET", `/api/v1/inbox/email/attachments/${att.id}`);
            expect(info.json().attachment).toMatchObject({ name: "terms.pdf", size_bytes: 9, status: "provider", downloadable: true });
            const dl = await api(MEMBER, "GET", `/api/v1/inbox/email/attachments/${att.id}/download`);
            expect(dl.statusCode).toBe(200);
            expect(dl.body).toBe("pdf-bytes");
            expect(dl.headers["content-disposition"]).toContain("attachment");
            expect(dl.headers["x-content-type-options"]).toBe("nosniff");
            expect((await api(MEMBER2, "GET", `/api/v1/inbox/email/attachments/${att.id}`)).statusCode).toBe(404);
            expect((await api(MEMBER2, "GET", `/api/v1/inbox/email/attachments/${att.id}/download`)).statusCode).toBe(404);
            await execute(`UPDATE email_attachments SET size_bytes = ? WHERE id = ?`, [500 * 1024 * 1024, att.id]);
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/attachments/${att.id}/download`)).statusCode).toBe(413);
            await execute(`UPDATE email_attachments SET status = 'blocked', blocked_reason = 'type_not_allowed' WHERE id = ?`, [att.id]);
            expect((await api(MEMBER, "GET", `/api/v1/inbox/email/attachments/${att.id}/download`)).statusCode).toBe(409);
        });
    });
});
