import { simpleParser } from "mailparser";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/consent-fake-db.js";

const fake = vi.hoisted(() => ({ db: null as any }));
vi.mock("@plutomis/db", () => ({
    execute: (...a: any[]) => fake.db.execute(...a),
    query: (...a: any[]) => fake.db.query(...a),
    queryOne: (...a: any[]) => fake.db.queryOne(...a),
}));

import { normalizeParsedMail } from "../services/inbox/email/providers/imap.js";
import { classifySmtpSendError, classifyStatus, evaluateAutopause, handleInboundMail, mailboxBounceRate, parseDsn, recordBounce, recordSendRejection } from "../services/email-bounce.service.js";
import { findSuppression } from "../services/consent.service.js";

const POSTFIX = [
    "From: MAILER-DAEMON@mx.sender.test (Mail Delivery System)",
    "To: me@mine.test",
    "Subject: Undelivered Mail Returned to Sender",
    "Date: Mon, 7 Dec 2026 10:00:00 +0000",
    "Message-ID: <dsn-postfix-1@mx.sender.test>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/report; report-type=delivery-status; boundary="BND"',
    "",
    "--BND",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "This is the mail system at host mx.sender.test.",
    "I'm sorry to have to inform you that your message could not be delivered to one or more recipients.",
    "",
    "<ghost@target.test>: host mx.target.test said: 550 5.1.1 <ghost@target.test>: Recipient address rejected: User unknown in virtual mailbox table (in reply to RCPT TO command)",
    "",
    "--BND",
    "Content-Type: message/delivery-status",
    "",
    "Reporting-MTA: dns; mx.sender.test",
    "",
    "Final-Recipient: rfc822; ghost@target.test",
    "Original-Recipient: rfc822;ghost@target.test",
    "Action: failed",
    "Status: 5.1.1",
    "Remote-MTA: dns; mx.target.test",
    "Diagnostic-Code: smtp; 550 5.1.1 <ghost@target.test>: Recipient address rejected: User unknown in virtual mailbox table",
    "",
    "--BND",
    "Content-Type: message/rfc822",
    "",
    "Received: by mx.sender.test",
    "From: me@mine.test",
    "To: ghost@target.test",
    "Subject: Hello",
    "Message-ID: <sent-1@mine.test>",
    "",
    "Hi there",
    "--BND--",
    "",
].join("\r\n");

const GMAIL = [
    "From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>",
    "To: me@mine.test",
    "Subject: Delivery Status Notification (Failure)",
    "Date: Mon, 7 Dec 2026 11:00:00 +0000",
    "Message-ID: <dsn-gmail-1@googlemail.com>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/report; report-type=delivery-status; boundary="G1"',
    "",
    "--G1",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "** Address not found **",
    "",
    "Your message wasn't delivered to nobody@gmail-target.test because the address couldn't be found, or is unable to receive mail.",
    "",
    "The response from the remote server was:",
    "550 5.1.1 The email account that you tried to reach does not exist.",
    "--G1",
    "Content-Type: message/delivery-status",
    "",
    "Reporting-MTA: dns; googlemail.com",
    "",
    "Final-Recipient: rfc822; nobody@gmail-target.test",
    "Action: failed",
    "Status: 5.1.1",
    "Diagnostic-Code: smtp; 550-5.1.1 The email account that you tried to reach does not exist.",
    "--G1",
    "Content-Type: text/rfc822-headers",
    "",
    "Message-ID: <sent-2@mine.test>",
    "From: me@mine.test",
    "To: nobody@gmail-target.test",
    "--G1--",
    "",
].join("\r\n");

const EXCHANGE_TEXT_ONLY = [
    "From: Microsoft Outlook <postmaster@corp.test>",
    "To: me@mine.test",
    "Subject: Undeliverable: Hello",
    "Date: Mon, 7 Dec 2026 12:00:00 +0000",
    "Message-ID: <dsn-exch-1@corp.test>",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Delivery has failed to these recipients or groups:",
    "",
    "gone@corp.test",
    "The email address you entered couldn't be found. Please check the recipient's email address and try to resend the message.",
    "",
    "Diagnostic information for administrators:",
    "Generating server: mail.corp.test",
    "gone@corp.test",
    "Remote Server returned '550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup'",
    "",
].join("\r\n");

const SOFT_FULL = POSTFIX.replace(/5\.1\.1/g, "5.2.2").replace("User unknown in virtual mailbox table", "Mailbox full").replace("Recipient address rejected: Mailbox full", "Mailbox full");

const DELAYED = POSTFIX.replace("Action: failed", "Action: delayed").replace("Status: 5.1.1", "Status: 4.4.1");

const ARF = [
    "From: abuse@isp.test",
    "To: me@mine.test",
    "Subject: Complaint about message from me@mine.test",
    "Date: Mon, 7 Dec 2026 13:00:00 +0000",
    "Message-ID: <arf-1@isp.test>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/report; report-type=feedback-report; boundary="A1"',
    "",
    "--A1",
    "Content-Type: text/plain",
    "",
    "This is an abuse report.",
    "--A1",
    "Content-Type: message/feedback-report",
    "",
    "Feedback-Type: abuse",
    "User-Agent: SomeISP/1.0",
    "Version: 1",
    "Original-Rcpt-To: <angry@target.test>",
    "--A1",
    "Content-Type: message/rfc822",
    "",
    "Message-ID: <sent-3@mine.test>",
    "From: me@mine.test",
    "To: angry@target.test",
    "Subject: Hello",
    "",
    "Hi",
    "--A1--",
    "",
].join("\r\n");

const NORMAL_REPLY = ["From: Jane <jane@target.test>", "To: me@mine.test", "Subject: Re: Hello", "Message-ID: <r1@target.test>", "Content-Type: text/plain", "", "Sounds good, let's talk. Mail delivery is fine here."].join("\r\n");

const asMail = async (raw: string) => normalizeParsedMail(await simpleParser(raw), "inbox");

describe("classifyStatus", () => {
    it("4xx is soft, 5.1.x is hard, 5.7.x is a block, a full mailbox is soft", () => {
        expect(classifyStatus({ smtpCode: 450, text: "try later" }).type).toBe("soft");
        expect(classifyStatus({ smtpCode: 550, text: "5.1.1 unknown", atRcpt: true }).type).toBe("hard");
        expect(classifyStatus({ smtpCode: 550, text: "5.7.1 blocked by policy", atRcpt: true }).type).toBe("blocked");
        expect(classifyStatus({ smtpCode: 552, text: "5.2.2 mailbox full" }).type).toBe("soft");
        expect(classifyStatus({ smtpCode: 554, text: "Relay access denied", atRcpt: true }).type).toBe("blocked");
    });
});

describe("classifySmtpSendError (what a 5xx at send time means)", () => {
    const err = (o: any) => Object.assign(new Error(o.message ?? "x"), o);
    it("a recipient rejection (RCPT) with 5xx is a hard bounce", () => {
        expect(classifySmtpSendError(err({ code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 5.1.1 User unknown" }))).toMatchObject({ type: "hard", smtpCode: "550", enhancedCode: "5.1.1" });
        expect(classifySmtpSendError(err({ code: "EENVELOPE", rejectedErrors: [{ command: "RCPT TO", responseCode: 553, response: "553 invalid address" }] }))?.type).toBe("hard");
    });
    it("4xx is soft", () => {
        expect(classifySmtpSendError(err({ command: "RCPT TO", responseCode: 451, response: "451 4.7.1 greylisted" }))?.type).toBe("soft");
    });
    it("auth failures, connection errors and timeouts are not bounces at all", () => {
        expect(classifySmtpSendError(err({ code: "EAUTH", command: "AUTH PLAIN", responseCode: 535, response: "535 5.7.8 bad credentials" }))).toBeNull();
        expect(classifySmtpSendError(err({ code: "ECONNECTION", command: "CONN" }))).toBeNull();
        expect(classifySmtpSendError(err({ code: "ETIMEDOUT" }))).toBeNull();
        expect(classifySmtpSendError(new Error("boom"))).toBeNull();
    });
    it("policy blocks, relay limits and sender-side rejections are 'blocked', never a bad address", () => {
        expect(classifySmtpSendError(err({ command: "DATA", responseCode: 554, response: "554 5.7.1 Message rejected as spam" }))?.type).toBe("blocked");
        expect(classifySmtpSendError(err({ command: "MAIL FROM", responseCode: 550, response: "550 sender not allowed" }))?.type).toBe("blocked");
        expect(classifySmtpSendError(err({ command: "RCPT TO", responseCode: 550, response: "550 5.7.1 Relay access denied" }))?.type).toBe("blocked");
        expect(classifySmtpSendError(err({ command: "RCPT TO", responseCode: 552, response: "552 5.2.2 Mailbox full" }))?.type).toBe("soft");
    });
    it("a 5.1.x answer at DATA time is still a bad address", () => {
        expect(classifySmtpSendError(err({ command: "DATA", responseCode: 550, response: "550 5.1.1 no such user" }))?.type).toBe("hard");
    });
});

describe("parseDsn on real raw mail through simpleParser + normalizeParsedMail", () => {
    it("Postfix: recipient, 5.1.1, hard, the original Message-ID", async () => {
        const dsn = parseDsn(await asMail(POSTFIX))!;
        expect(dsn.kind).toBe("bounce");
        expect(dsn.originalMessageId).toBe("<sent-1@mine.test>");
        expect(dsn.recipients).toEqual([expect.objectContaining({ address: "ghost@target.test", type: "hard", enhancedCode: "5.1.1", smtpCode: "550" })]);
        // read from the machine-readable Diagnostic-Code (mailparser folds message/delivery-status into the text), not from the prose
        expect(dsn.recipients[0]!.diagnostic).toMatch(/^550 5\.1\.1 <ghost@target\.test>: Recipient address rejected/);
        expect(dsn.recipients[0]!.diagnostic).not.toMatch(/Reporting-MTA|virtual mailbox table \(in reply/);
    });
    it("Gmail: rfc822-headers part names the original Message-ID", async () => {
        const dsn = parseDsn(await asMail(GMAIL))!;
        expect(dsn.recipients[0]).toMatchObject({ address: "nobody@gmail-target.test", type: "hard", enhancedCode: "5.1.1" });
        expect(dsn.originalMessageId).toBe("<sent-2@mine.test>");
    });
    it("Exchange text-only (no delivery-status part): found by the text", async () => {
        const dsn = parseDsn(await asMail(EXCHANGE_TEXT_ONLY))!;
        expect(dsn.recipients[0]).toMatchObject({ address: "gone@corp.test", type: "hard", enhancedCode: "5.1.10" });
    });
    it("a mailbox-full DSN is soft", async () => {
        expect(parseDsn(await asMail(SOFT_FULL))!.recipients[0]!.type).toBe("soft");
    });
    it("a delayed notice is not a bounce", async () => {
        expect(parseDsn(await asMail(DELAYED))).toBeNull();
    });
    it("an abuse report is a complaint", async () => {
        const dsn = parseDsn(await asMail(ARF))!;
        expect(dsn.kind).toBe("complaint");
        expect(dsn.recipients[0]).toMatchObject({ address: "angry@target.test", type: "complaint" });
    });
    it("an ordinary reply is not a DSN", async () => {
        expect(parseDsn(await asMail(NORMAL_REPLY))).toBeNull();
    });
});

const HUMAN_NOT_DELIVERED = ["From: Jane <jane@target.test>", "To: me@mine.test", "Subject: Re: my invoice was not delivered", "Message-ID: <h1@target.test>", "Content-Type: text/plain", "", "Hi, the parcel was not delivered, error 550 at the depot. Please resend to ghost@target.test."].join("\r\n");
const BARE_550 = POSTFIX.replace(/Status: 5\.1\.1/, "Status: 5.0.0").replace(/Diagnostic-Code: .*/, "Diagnostic-Code: smtp; 550 rejected");

describe("DSN guard rails", () => {
    it("a person's reply that says 'not delivered' with a 550 in the body is not a bounce", async () => {
        expect(parseDsn(await asMail(HUMAN_NOT_DELIVERED))).toBeNull();
    });
    it("a bare 550 with no 5.1.x status and no 'unknown user' wording is a block, not a bad address", async () => {
        expect(parseDsn(await asMail(BARE_550))!.recipients[0]!.type).toBe("blocked");
    });
    it("a bare 5.4.1 is not enough to call an address bad", () => {
        expect(classifyStatus({ smtpCode: 550, enhanced: "5.4.1", text: "host did not answer" }).type).not.toBe("hard");
        expect(classifyStatus({ smtpCode: 550, enhanced: "5.1.10", text: "x" }).type).toBe("hard");
    });
});

describe("recording, idempotency, spoof guard, auto-pause", () => {
    const ENV_KEYS = ["EMAIL_BOUNCE_TRACKING", "EMAIL_BOUNCE_AUTOPAUSE", "EMAIL_BOUNCE_PAUSE_MIN_SENT", "EMAIL_BOUNCE_PAUSE_RATE"];
    const account = { id: "acct-1", workspace_id: "ws-1", status: "active" };
    beforeEach(() => {
        fake.db = createFakeDb();
        for (const k of ENV_KEYS) delete process.env[k];
        fake.db.t.email_accounts.push({ ...account });
        fake.db.t.leads.push({ id: "lead-1", workspace_id: "ws-1", email: "ghost@target.test", person_id: "person-1" });
        fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: "ghost@target.test", lead_id: "lead-1", message_id: "<sent-1@mine.test>", received_at: new Date() });
    });

    it("does nothing at all with EMAIL_BOUNCE_TRACKING off (no queries)", async () => {
        const n = await handleInboundMail(account, await asMail(POSTFIX));
        expect(n).toBe(0);
        expect(await recordSendRejection({ account, to: "ghost@target.test", error: Object.assign(new Error("x"), { command: "RCPT TO", responseCode: 550, response: "550 5.1.1" }) })).toBeNull();
        expect(fake.db.calls.length).toBe(0);
    });

    it("a DSN for an address the mailbox sent to: records once, suppresses, emits email.bounced, links the person", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        const mail = await asMail(POSTFIX);
        expect(await handleInboundMail(account, mail)).toBe(1);
        expect(await handleInboundMail(account, mail)).toBe(0); // the cron reads the same inbox again
        expect(fake.db.t.email_bounces).toHaveLength(1);
        const sup = await findSuppression("ws-1", "email", "ghost@target.test");
        expect(sup).toMatchObject({ reason: "hard_bounce", person_id: "person-1" });
        const ev = fake.db.t.activity_events.filter((e: any) => e.action === "email.bounced");
        expect(ev).toHaveLength(1); // the REAL recordActivity accepted the new action and entity type
        expect(ev[0]).toMatchObject({ entity_type: "lead", entity_id: "lead-1", workspace_id: "ws-1" });
        expect(fake.db.t.activity_event_entities.some((e: any) => e.entity_type === "email_account" && e.entity_id === "acct-1")).toBe(true);
    });

    it("a forged DSN for an address this mailbox never sent to suppresses nothing", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        fake.db.t.email_replies.length = 0;
        expect(await handleInboundMail(account, await asMail(POSTFIX))).toBe(0);
        expect(fake.db.t.email_bounces).toHaveLength(0);
        expect(await findSuppression("ws-1", "email", "ghost@target.test")).toBeNull();
    });

    it("a DSN that names a real Message-ID but another recipient suppresses nothing (every recipient of a mail knows its Message-ID)", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        const forged = POSTFIX.replace(/ghost@target\.test/g, "victim@target.test");
        expect(await handleInboundMail(account, await asMail(forged))).toBe(0);
        expect(await findSuppression("ws-1", "email", "victim@target.test")).toBeNull();
        expect(fake.db.t.email_bounces).toHaveLength(0);
    });

    it("sent to jimbob@x.com does not make a DSN for bob@x.com count", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        fake.db.t.email_replies.length = 0;
        fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: "jimbob@target.test", lead_id: "lead-1", message_id: "<other@mine.test>", received_at: new Date() });
        const dsn = POSTFIX.replace(/ghost@target\.test/g, "bob@target.test").replace("<sent-1@mine.test>", "<unrelated@mine.test>");
        expect(await handleInboundMail(account, await asMail(dsn))).toBe(0);
    });

    describe("DSN trust rules", () => {
        const noId = (raw: string) => raw.replace("Message-ID: <sent-1@mine.test>\r\n", "");
        const person = (raw: string) => raw.replace("From: MAILER-DAEMON@mx.sender.test (Mail Delivery System)", "From: Attacker <attacker@evil.test>");
        beforeEach(() => { process.env.EMAIL_BOUNCE_TRACKING = "1"; });

        it("a DSN with an id this mailbox never used is ignored even if it did send to that address another time", async () => {
            const unknownId = POSTFIX.replace("<sent-1@mine.test>", "<never-used@mine.test>");
            expect(await handleInboundMail(account, await asMail(unknownId))).toBe(0);
            expect(await findSuppression("ws-1", "email", "ghost@target.test")).toBeNull();
        });
        it("a DSN with a real id counts only for a recipient of that very mail", async () => {
            fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: "ghost@target.test", lead_id: "lead-1", message_id: "<sent-9@mine.test>", received_at: new Date() });
            // the id belongs to the mail sent to ghost@, so a DSN for ghost@ that names <sent-9> is fine ...
            expect(await handleInboundMail(account, await asMail(POSTFIX.replace("<sent-1@mine.test>", "<sent-9@mine.test>")))).toBe(1);
            // ... but the same id naming somebody who was not on that mail is not
            const other = POSTFIX.replace(/ghost@target\.test/g, "stranger@target.test").replace("<sent-1@mine.test>", "<sent-9@mine.test>");
            expect(await handleInboundMail(account, await asMail(other))).toBe(0);
            expect(await findSuppression("ws-1", "email", "stranger@target.test")).toBeNull();
        });
        it("no original Message-ID from a mail system is recorded as a soft bounce and never suppresses", async () => {
            expect(await handleInboundMail(account, await asMail(noId(POSTFIX)))).toBe(1);
            expect(fake.db.t.email_bounces[0]).toMatchObject({ bounce_type: "soft", recipient_norm: "ghost@target.test" });
            expect(await findSuppression("ws-1", "email", "ghost@target.test")).toBeNull();
        });
        it("no original Message-ID from anyone else is ignored", async () => {
            expect(await handleInboundMail(account, await asMail(person(noId(POSTFIX))))).toBe(0);
            expect(fake.db.t.email_bounces).toHaveLength(0);
            expect(await findSuppression("ws-1", "email", "ghost@target.test")).toBeNull();
        });
        it("an abuse report with no original Message-ID is ignored", async () => {
            fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: "angry@target.test", lead_id: "lead-1", message_id: "<sent-3@mine.test>", received_at: new Date() });
            expect(await handleInboundMail(account, await asMail(ARF.replace("Message-ID: <sent-3@mine.test>\r\n", "")))).toBe(0);
            expect(await findSuppression("ws-1", "email", "angry@target.test")).toBeNull();
        });
    });

    it("a soft bounce is recorded and emitted but does not suppress", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        expect(await handleInboundMail(account, await asMail(SOFT_FULL))).toBe(1);
        expect(fake.db.t.email_bounces[0]!.bounce_type).toBe("soft");
        expect(await findSuppression("ws-1", "email", "ghost@target.test")).toBeNull();
    });

    it("an abuse report suppresses with reason complaint and emits email.complained", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: "angry@target.test", lead_id: "00000000-0000-0000-0000-000000000000", message_id: "<sent-3@mine.test>", received_at: new Date() });
        expect(await handleInboundMail(account, await asMail(ARF))).toBe(1);
        expect(await findSuppression("ws-1", "email", "angry@target.test")).toMatchObject({ reason: "complaint" });
        expect(fake.db.t.activity_events.map((e: any) => e.action)).toContain("email.complained");
    });

    it("a send-time RCPT rejection is recorded once per lead step", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        const error = Object.assign(new Error("rejected"), { code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 5.1.1 User unknown" });
        const args = { account, to: "Ghost <ghost@target.test>", error, leadId: "lead-1", stepIndex: 2 };
        expect((await recordSendRejection(args))?.type).toBe("hard");
        await recordSendRejection(args);
        expect(fake.db.t.email_bounces).toHaveLength(1);
        expect(await findSuppression("ws-1", "email", "ghost@target.test")).not.toBeNull();
    });

    it("auth failure at send time is never recorded as a bounce", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        const error = Object.assign(new Error("bad login"), { code: "EAUTH", command: "AUTH PLAIN", responseCode: 535, response: "535 5.7.8" });
        expect(await recordSendRejection({ account, to: "ghost@target.test", error })).toBeNull();
        expect(fake.db.t.email_bounces).toHaveLength(0);
    });

    const sends = (n: number) => { for (let i = 0; i < n; i++) fake.db.t.email_replies.push({ workspace_id: "ws-1", email_account_id: "acct-1", is_outgoing: 1, to_address: `p${i}@t.test`, received_at: new Date() }); };
    const hard = async (n: number) => { for (let i = 0; i < n; i++) await recordBounce({ workspaceId: "ws-1", emailAccountId: "acct-1", recipient: `h${i}@t.test`, type: "hard", source: "dsn", sourceRef: `d${i}|h${i}@t.test` }); };

    it("computes the hard-bounce rate from outgoing mail", async () => {
        sends(19); // plus the one in beforeEach = 20
        await hard(2);
        expect(await mailboxBounceRate("ws-1", "acct-1", 7)).toMatchObject({ sent: 20, hard: 2, hard_rate: 0.1 });
    });

    it("pauses over the threshold only when the flag is on and enough was sent (1 of 1 never pauses)", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        process.env.EMAIL_BOUNCE_PAUSE_MIN_SENT = "20";
        await hard(1); // 1 hard of 1 sent
        expect((await evaluateAutopause("ws-1", "acct-1")).paused).toBe(false);
        sends(19);
        await hard(1); // 2 of 20 = 10%
        // flag off: recordBounce never evaluates, status unchanged
        expect(fake.db.t.email_accounts[0]!.status).toBe("active");
        process.env.EMAIL_BOUNCE_AUTOPAUSE = "1";
        await recordBounce({ workspaceId: "ws-1", emailAccountId: "acct-1", recipient: "h9@t.test", type: "hard", source: "dsn", sourceRef: "d9|h9@t.test" }); // 3 of 20 = 15%
        expect(fake.db.t.email_accounts[0]).toMatchObject({ status: "paused" });
        expect(fake.db.t.email_accounts[0]!.error_message).toMatch(/Paused automatically/);
        expect(fake.db.t.email_account_deliverability[0]).toMatchObject({ email_account_id: "acct-1" });
    });

    it("the default minimum is 50 attempts: 3 hard of 20 sent does not pause", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        process.env.EMAIL_BOUNCE_AUTOPAUSE = "1";
        sends(19);
        await hard(3);
        expect(fake.db.t.email_accounts[0]!.status).toBe("active");
    });

    it("sends the SMTP server refused count as attempts: the rate is hard / (sent + refused)", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        // 10 sent (1 + 9) and 10 refused at the door (soft smtp_send bounces leave no outgoing row), 2 hard DSN bounces
        sends(9);
        for (let i = 0; i < 10; i++) await recordBounce({ workspaceId: "ws-1", emailAccountId: "acct-1", recipient: `r${i}@t.test`, type: "soft", source: "smtp_send", sourceRef: `r${i}` });
        await hard(2);
        const rate = await mailboxBounceRate("ws-1", "acct-1", 7);
        expect(rate).toMatchObject({ sent: 10, attempts: 20, hard: 2, hard_rate: 0.1 });
    });

    it("does not pause below the threshold, and leaves an already paused mailbox alone", async () => {
        process.env.EMAIL_BOUNCE_TRACKING = "1";
        process.env.EMAIL_BOUNCE_AUTOPAUSE = "1";
        sends(99);
        await hard(2); // 2%
        expect(fake.db.t.email_accounts[0]!.status).toBe("active");
        fake.db.t.email_accounts[0]!.status = "paused";
        await hard(0);
        expect((await evaluateAutopause("ws-1", "acct-1")).paused).toBe(false);
    });
});
