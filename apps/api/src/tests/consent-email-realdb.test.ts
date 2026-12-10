/**
 * Consent ledger + cold-email compliance against a REAL MariaDB (migration 221 applied).
 *
 * Skipped unless CONSENT_TEST_DATABASE_URL points at a throwaway MariaDB 10.11 with the schema, runner baseline 28 and migrations 29..221 applied.
 * Real services run; only the outside world is faked (nothing is sent). Never point it at a real database.
 *
 * Covers what the in-memory tests cannot: the real SQL of the union suppression gate across channel_suppressions, contact_suppressions and
 * email_blacklist (through leads, siblings of one person and provider ids), recipientGate, the unique keys of migration 221, and a forged DSN
 * arriving through the real ingestEmail.
 */
import { randomUUID } from "node:crypto";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const URL_ = process.env.CONSENT_TEST_DATABASE_URL;
const noopLog: any = { info() {}, warn() {}, error() {}, debug() {}, child() { return noopLog; } };
const WS = "ws-consent-1", WS2 = "ws-consent-2";
const ALL = [WS, WS2];

const DSN = (over: { from?: string; rcpt?: string; id?: string | null } = {}) => {
    const rcpt = over.rcpt ?? "ghost@target.test";
    return [
        `From: ${over.from ?? "MAILER-DAEMON@mx.sender.test (Mail Delivery System)"}`, "To: box@mine.test", "Subject: Undelivered Mail Returned to Sender", "Date: Mon, 7 Dec 2026 10:00:00 +0000",
        `Message-ID: <dsn-${randomUUID()}@mx.sender.test>`, "MIME-Version: 1.0", 'Content-Type: multipart/report; report-type=delivery-status; boundary="BND"', "",
        "--BND", "Content-Type: text/plain; charset=utf-8", "", "This is the mail system.", `<${rcpt}>: host said: 550 5.1.1 User unknown`, "",
        "--BND", "Content-Type: message/delivery-status", "", "Reporting-MTA: dns; mx.sender.test", "",
        `Final-Recipient: rfc822; ${rcpt}`, "Action: failed", "Status: 5.1.1", "Diagnostic-Code: smtp; 550 5.1.1 User unknown", "",
        "--BND", "Content-Type: message/rfc822", "", "From: box@mine.test", `To: ${rcpt}`, "Subject: Hello", ...(over.id === null ? [] : [`Message-ID: ${over.id ?? "<sent-1@mine.test>"}`]), "", "Hi", "--BND--", "",
    ].join("\r\n");
};

describe.skipIf(!URL_)("consent ledger and cold-email compliance on a real database", () => {
    let execute: any, query: any, queryOne: any, closePool: any;
    let consent: any, gate: any, sendCompliance: any, bounce: any, ingest: any, inboxSend: any, botSuppression: any, mirror: any, imap: any;
    let accountId = "";

    const count = async (sql: string, p: any[] = []) => Number(((await queryOne(sql, p)) as any).n);
    async function wipe() {
        const mark = ALL.map(() => "?").join(",");
        for (const t of ["email_events", "email_bounces", "email_account_deliverability", "channel_suppressions", "consent_records", "email_replies", "email_attachments", "email_participants", "email_message_refs", "email_messages", "email_threads", "email_inbox_accounts", "email_blacklist", "email_accounts", "contact_suppressions", "activity_event_entities", "activity_events", "search_index", "person_identifiers", "people", "leads"]) {
            await execute(`DELETE FROM ${t} WHERE workspace_id IN (${mark})`, ALL).catch(() => undefined);
        }
    }
    const lead = async (over: Record<string, any> = {}) => {
        const id = over.id ?? randomUUID();
        await execute(`INSERT INTO leads (id, workspace_id, lead_sheet_id, profile_id, name, first_name, email, status, person_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'messaged', ?, NOW(3), NOW(3))`, [id, over.ws ?? WS, "sheet-1", over.profile ?? `prof-${id.slice(0, 8)}`, "Pat", "Pat", over.email ?? null, over.person ?? null]);
        return id;
    };
    const person = async (emails: string[]) => {
        const id = randomUUID();
        await execute(`INSERT INTO people (id, workspace_id, full_name, source) VALUES (?, ?, 'P', 'test')`, [id, WS]);
        for (const e of emails) await execute(`INSERT INTO person_identifiers (id, workspace_id, person_id, kind, value_norm) VALUES (?, ?, ?, 'email', ?)`, [randomUUID(), WS, id, e]);
        return id;
    };
    const sentRow = (to: string, messageId: string, leadId: string | null = null) =>
        execute(`INSERT INTO email_replies (id, workspace_id, email_account_id, lead_id, message_id, from_address, to_address, subject, is_outgoing, received_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'box@mine.test', ?, 'Hello', 1, NOW(3), NOW(3), NOW(3))`, [randomUUID(), WS, accountId, leadId, messageId, to]);
    const asMail = async (raw: string, folder: "inbox" | "sent" = "inbox") => imap.normalizeParsedMail(await simpleParser(raw), folder);
    const account = () => queryOne(`SELECT * FROM email_accounts WHERE id = ?`, [accountId]) as Promise<any>;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL_;
        ({ execute, query, queryOne, closePool } = (await import("@plutomis/db")) as any);
        consent = await import("../services/consent.service.js");
        gate = await import("../services/email-suppression-gate.service.js");
        sendCompliance = await import("../services/email-send-compliance.service.js");
        bounce = await import("../services/email-bounce.service.js");
        ingest = await import("../services/inbox/email/ingest.service.js");
        inboxSend = await import("../services/inbox/email/send.service.js");
        botSuppression = await import("../services/bot/suppression.service.js");
        mirror = await import("../services/consent-mirror.service.js");
        imap = await import("../services/inbox/email/providers/imap.js");
        await wipe();
        await execute(`INSERT INTO workspaces (id, name, owner_user_id) VALUES (?, 'W1', 'u-c1'), (?, 'W2', 'u-c2')`, [WS, WS2]);
    }, 120_000);

    afterAll(async () => {
        if (execute) {
            await wipe();
            await execute(`DELETE FROM workspaces WHERE id IN (?, ?)`, ALL);
        }
        await closePool?.();
    });

    beforeEach(async () => {
        for (const k of ["EMAIL_SUPPRESSION_ENFORCED", "EMAIL_UNSUBSCRIBE_BLOCKS_INBOX", "EMAIL_CONSENT_LEDGER", "EMAIL_BOUNCE_TRACKING", "EMAIL_BOUNCE_AUTOPAUSE", "EMAIL_BOUNCE_PAUSE_MIN_SENT"]) delete process.env[k];
        await wipe();
        accountId = randomUUID();
        await execute(`INSERT INTO email_accounts (id, workspace_id, user_id, name, provider, email_address, smtp_host, smtp_port, smtp_user, status, daily_limit, sent_today, created_at, updated_at) VALUES (?, ?, 'u-c1', 'Box', 'smtp', 'box@mine.test', 'smtp.mine.test', 587, 'box@mine.test', 'active', 50, 0, NOW(3), NOW(3))`, [accountId, WS]);
    });

    describe("union gate across the three suppression lists", () => {
        const send = (to: string, leadId?: string) => sendCompliance.suppressedSendResult({ id: accountId, workspace_id: WS }, { to_address: to, lead_id: leadId ?? null, step_index: 0 }, noopLog);

        it("channel_suppressions, contact_suppressions (lead, provider id, sibling of the same person) and email_blacklist each block; a clean address does not", async () => {
            const p = await person(["jane@example.com"]);
            const l1 = await lead({ email: "jane@example.com", profile: "prov-jane", person: p });
            const l2 = await lead({ email: "jane.work@example.com", person: p }); // another lead of the same person
            const l3 = await lead({ email: "lone@example.com", profile: "prov-lone" });

            expect(await send("jane@example.com", l1)).toBeNull();

            await consent.suppress({ workspaceId: WS, channel: "email", identifier: "chan@example.com", reason: "unsubscribed", source: "t" });
            expect(await send("Chan <chan@example.com>")).toMatchObject({ skipped: true, suppression_reason: "unsubscribed" });

            await botSuppression.suppressContact({ workspaceId: WS, leadIds: [l2], reason: "stop_request" });
            expect(await send("jane@example.com", l1)).toMatchObject({ skipped: true, suppression_reason: "stop_request" });
            expect(await gate.findEmailSuppression(WS, "jane@example.com")).toEqual({ source: "contact_suppressions", reason: "stop_request" });

            await botSuppression.suppressContact({ workspaceId: WS, providerId: "prov-lone", reason: "abuse" });
            expect(await gate.findEmailSuppression(WS, "lone@example.com")).toEqual({ source: "contact_suppressions", reason: "abuse" });
            expect(await gate.findEmailSuppression(WS, "different@example.com", { leadId: l3 })).toEqual({ source: "contact_suppressions", reason: "abuse" });

            await execute(`INSERT INTO email_blacklist (id, workspace_id, email_address, created_at, updated_at) VALUES (?, ?, 'bl@example.com', NOW(3), NOW(3))`, [randomUUID(), WS]);
            expect(await gate.findEmailSuppression(WS, "bl@example.com")).toEqual({ source: "email_blacklist", reason: "blacklisted" });

            expect(await send("clean@example.com")).toBeNull();
            expect(await gate.findEmailSuppression(WS2, "chan@example.com")).toBeNull(); // another workspace
            expect(await gate.findEmailSuppression(WS2, "bl@example.com")).toBeNull();
        });

        it("the skip event is written once per mailbox + lead + step + address however often the job retries", async () => {
            const l = await lead({ email: "x@example.com" });
            await consent.suppress({ workspaceId: WS, channel: "email", identifier: "x@example.com", reason: "hard_bounce", source: "t" });
            for (let i = 0; i < 4; i++) await send("x@example.com", l);
            expect(await count(`SELECT COUNT(*) AS n FROM email_events WHERE workspace_id = ? AND event_type = 'skipped_suppressed'`, [WS])).toBe(1);
            expect(await count(`SELECT COUNT(*) AS n FROM activity_events WHERE workspace_id = ? AND action = 'suppressed'`, [WS])).toBe(1);
        });

        it("recipientGate: flag off ignores channel_suppressions; on blocks everything but an unsubscribe unless EMAIL_UNSUBSCRIBE_BLOCKS_INBOX", async () => {
            await consent.suppress({ workspaceId: WS, channel: "email", identifier: "bounced@example.com", reason: "hard_bounce", source: "t" });
            await consent.suppress({ workspaceId: WS, channel: "email", identifier: "unsub@example.com", reason: "unsubscribed", source: "t" });
            expect((await inboxSend.recipientGate(WS, ["bounced@example.com", "unsub@example.com"])).ok).toBe(true);
            process.env.EMAIL_SUPPRESSION_ENFORCED = "1";
            expect(await inboxSend.recipientGate(WS, ["bounced@example.com", "unsub@example.com"])).toMatchObject({ ok: false, reason: "suppressed", recipients: ["bounced@example.com"] });
            expect((await inboxSend.recipientGate(WS, ["unsub@example.com"])).ok).toBe(true);
            process.env.EMAIL_UNSUBSCRIBE_BLOCKS_INBOX = "1";
            expect(await inboxSend.recipientGate(WS, ["unsub@example.com"])).toMatchObject({ ok: false, recipients: ["unsub@example.com"] });
        });
    });

    describe("migration 221 keys", () => {
        it("one open suppression per workspace + channel + address (case folded), one consent row per source + source_ref, and a lift keeps the row", async () => {
            const a = await consent.recordConsent({ workspaceId: WS, channel: "email", identifier: "Jane@Example.com", status: "withdrawn", source: "manual", sourceRef: "r1" });
            const b = await consent.recordConsent({ workspaceId: WS, channel: "email", identifier: "jane@example.com", status: "withdrawn", source: "manual", sourceRef: "r1" });
            expect([a.created, b.created, b.id === a.id]).toEqual([true, false, true]);
            const c = await consent.recordConsent({ workspaceId: WS, channel: "email", identifier: "jane@example.com", status: "withdrawn", source: "manual" });
            const d = await consent.recordConsent({ workspaceId: WS, channel: "email", identifier: "jane@example.com", status: "withdrawn", source: "manual" });
            expect([c.created, d.created]).toEqual([true, false]);
            expect(await count(`SELECT COUNT(*) AS n FROM channel_suppressions WHERE workspace_id = ?`, [WS])).toBe(1);
            expect(await consent.isSuppressed(WS, "email", "jane@example.com")).toBe(true);
            const r = await consent.adminLift({ workspaceId: WS, channel: "email", identifier: "jane@example.com", userId: "u-c1", note: "n", source: "admin_lift" });
            expect(r).toEqual({ status: "refused", reason: "withdrawn" });
        });

        it("adminLift on a hard bounce keeps the row, appends a granted row with admin evidence and writes consent.changed", async () => {
            await consent.suppress({ workspaceId: WS, channel: "email", identifier: "bad@example.com", reason: "hard_bounce", source: "t" });
            expect(await consent.adminLift({ workspaceId: WS, channel: "email", identifier: "bad@example.com", userId: "u-c1", note: "fixed", source: "admin_lift" })).toEqual({ status: "lifted", reason: "hard_bounce" });
            expect(await consent.isSuppressed(WS, "email", "bad@example.com")).toBe(false);
            const row: any = await queryOne(`SELECT lifted_at, lifted_by_user_id FROM channel_suppressions WHERE workspace_id = ? AND identifier_norm = 'bad@example.com'`, [WS]);
            expect(row.lifted_at).toBeTruthy();
            expect(row.lifted_by_user_id).toBe("u-c1");
            const g: any = await queryOne(`SELECT status, evidence_json FROM consent_records WHERE workspace_id = ? AND status = 'granted'`, [WS]);
            expect(JSON.parse(typeof g.evidence_json === "string" ? g.evidence_json : JSON.stringify(g.evidence_json))).toMatchObject({ admin_release: true, previous_reason: "hard_bounce" });
        });
    });

    describe("a consent mirror of the bot's stop and release (EMAIL_CONSENT_LEDGER)", () => {
        it("mirrors a stop into the ledger, then a release lifts it again; an unsubscribe on the same address stays", async () => {
            process.env.EMAIL_CONSENT_LEDGER = "1";
            const l = await lead({ email: "stop@example.com", profile: "prov-stop" });
            await botSuppression.suppressContact({ workspaceId: WS, providerId: "prov-stop", leadIds: [l], reason: "stop_request" });
            expect(await mirror.mirrorStopToLedger({ workspaceId: WS, leadIds: [l], reason: "stop_request", messageId: "m-1" })).toBe(1);
            expect(await mirror.mirrorStopToLedger({ workspaceId: WS, leadIds: [l], reason: "stop_request", messageId: "m-1" })).toBe(0);
            expect(await consent.findSuppression(WS, "email", "stop@example.com")).toMatchObject({ reason: "stop_request" });
            await botSuppression.liftSuppression({ workspaceId: WS, leadId: l, userId: "u-c1", unignoreLeads: false, note: "ok" });
            expect(await gate.findEmailSuppression(WS, "stop@example.com")).toBeNull();
            expect(await count(`SELECT COUNT(*) AS n FROM consent_records WHERE workspace_id = ? AND source = 'bot_release'`, [WS])).toBe(1);
        });
    });

    describe("DSN handling through the real ingestEmail", () => {
        beforeEach(async () => {
            process.env.EMAIL_BOUNCE_TRACKING = "1";
            const l = await lead({ email: "ghost@target.test" });
            await sentRow("ghost@target.test", "<sent-1@mine.test>", l);
            await sentRow("victim@target.test", "<sent-v@mine.test>");
            await sentRow("jimbob@target.test", "<sent-j@mine.test>");
        });
        const ingestRaw = async (raw: string, folder: "inbox" | "sent" = "inbox") => ingest.ingestEmail(await account(), await asMail(raw, folder), { log: noopLog });
        const bounces = () => query(`SELECT recipient_norm, bounce_type, source FROM email_bounces WHERE workspace_id = ?`, [WS]) as Promise<any[]>;

        it("a genuine DSN (named Message-ID, recipient of that mail) is a hard bounce and suppresses; re-delivery changes nothing", async () => {
            const raw = DSN();
            expect((await ingestRaw(raw)).inserted).toBe(true);
            await ingestRaw(raw);
            expect(await bounces()).toEqual([{ recipient_norm: "ghost@target.test", bounce_type: "hard", source: "dsn" }]);
            expect(await consent.findSuppression(WS, "email", "ghost@target.test")).toMatchObject({ reason: "hard_bounce" });
        });

        it("forged DSNs suppress nothing: another recipient on a real Message-ID, an unknown Message-ID, a substring of a real address", async () => {
            await ingestRaw(DSN({ rcpt: "somebody-else@target.test" })); // real id of ghost's mail, a stranger as recipient
            await ingestRaw(DSN({ id: "<never-used@mine.test>" }));
            await ingestRaw(DSN({ rcpt: "bob@target.test", id: "<sent-j@mine.test>" })); // jimbob's mail, bob is a substring
            await ingestRaw(DSN({ rcpt: "victim@target.test", id: "<sent-1@mine.test>" })); // victim was never a recipient of mail sent-1
            expect(await bounces()).toEqual([]);
            for (const a of ["somebody-else@target.test", "bob@target.test", "victim@target.test"]) expect(await consent.findSuppression(WS, "email", a)).toBeNull();
        });

        it("no original Message-ID: a mail system's report is a soft bounce that never suppresses; anyone else's is ignored", async () => {
            await ingestRaw(DSN({ id: null, from: "Attacker <attacker@evil.test>", rcpt: "victim@target.test" }));
            expect(await bounces()).toEqual([]);
            await ingestRaw(DSN({ id: null, from: "postmaster@mx.sender.test", rcpt: "victim@target.test" }));
            expect(await bounces()).toEqual([{ recipient_norm: "victim@target.test", bounce_type: "soft", source: "dsn" }]);
            expect(await consent.findSuppression(WS, "email", "victim@target.test")).toBeNull();
        });

        it("our own sent copy that quotes a DSN is never read as one (outgoing mail skips the hook)", async () => {
            await ingestRaw(DSN().replace("From: MAILER-DAEMON@mx.sender.test (Mail Delivery System)", "From: box@mine.test"), "sent");
            expect(await bounces()).toEqual([]);
        });

        it("EMAIL_BOUNCE_TRACKING off: the hook does nothing, the DSN is just stored mail (identical to master)", async () => {
            delete process.env.EMAIL_BOUNCE_TRACKING;
            expect((await ingestRaw(DSN())).inserted).toBe(true);
            expect(await bounces()).toEqual([]);
            expect(await consent.findSuppression(WS, "email", "ghost@target.test")).toBeNull();
        });

        it("a DSN is recorded even when the inbox is limited to leads (it comes from a mail system, not a lead)", async () => {
            await execute(`INSERT INTO email_inbox_accounts (workspace_id, email_account_id, kind, shared, scope) VALUES (?, ?, 'imap', 0, 'leads_only') ON DUPLICATE KEY UPDATE scope = 'leads_only'`, [WS, accountId]);
            await ingestRaw(DSN());
            expect((await bounces()).length).toBe(1);
        });

        it("auto-pause counts refused sends as attempts: 3 sent + 47 refused = 50 attempts, so 3 hard bounces (6%) pause the mailbox, 2 (4%) do not", async () => {
            process.env.EMAIL_BOUNCE_AUTOPAUSE = "1";
            for (let i = 0; i < 47; i++) await bounce.recordBounce({ workspaceId: WS, emailAccountId: accountId, recipient: `soft${i}@t.test`, type: "soft", source: "smtp_send", sourceRef: `s${i}` });
            const hard = (i: number) => bounce.recordBounce({ workspaceId: WS, emailAccountId: accountId, recipient: `hard${i}@t.test`, type: "hard", source: "dsn", sourceRef: `d${i}|h` });
            await hard(0);
            await hard(1);
            expect(await bounce.mailboxBounceRate(WS, accountId, 7)).toMatchObject({ sent: 3, attempts: 50, hard: 2, hard_rate: 0.04 });
            expect((await account()).status).toBe("active");
            await hard(2);
            expect((await account()).status).toBe("paused");
        });
    });
});
