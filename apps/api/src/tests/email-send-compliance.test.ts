/**
 * sendEmail with the consent-ledger flags: off (exactly today's behaviour), and on (headers, footer, suppression skip, bounce capture).
 * Only the database (in memory) and the SMTP transport are fake.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./helpers/consent-fake-db.js";

const m = vi.hoisted(() => ({ db: null as any, sendMail: vi.fn() }));
vi.mock("@plutomis/db", () => ({
    execute: (...a: any[]) => m.db.execute(...a),
    query: (...a: any[]) => m.db.query(...a),
    queryOne: (...a: any[]) => m.db.queryOne(...a),
}));
vi.mock("nodemailer", () => ({ default: { createTransport: () => ({ sendMail: (...a: any[]) => m.sendMail(...a) }) } }));
vi.mock("../lib/personalize-message.js", () => ({ personalizeMessage: async ({ template }: any) => template }));
vi.mock("../services/funding-raise/deck-link.service.js", () => ({ deckLinkResolver: () => ({}) }));

import { sendEmail } from "../services/send-email.service.js";
import { findSuppression, suppress } from "../services/consent.service.js";

const FLAGS = ["EMAIL_UNSUBSCRIBE_ENABLED", "EMAIL_UNSUBSCRIBE_FOOTER", "EMAIL_SUPPRESSION_ENFORCED", "EMAIL_BOUNCE_TRACKING", "EMAIL_BOUNCE_AUTOPAUSE", "EMAIL_UNSUBSCRIBE_BASE_URL", "UNSUBSCRIBE_TOKEN_SECRET", "BETTER_AUTH_URL"];
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const input = (over: any = {}) => ({ email_account_id: "acct-1", to_address: "jane@example.com", subject: "Hello", body: "Hi Jane\n\nSecond paragraph", lead_id: "lead-1", campaign_id: "camp-1", step_index: 0, ...over });

beforeEach(() => {
    m.db = createFakeDb();
    m.db.t.email_accounts.push({ id: "acct-1", workspace_id: "ws-1", status: "active", provider: "smtp", smtp_host: "smtp.test", email_address: "me@mine.test", name: "Me", sent_today: 0, daily_limit: 50 });
    m.db.t.leads.push({ id: "lead-1", workspace_id: "ws-1", email: "jane@example.com", status: "accepted" });
    m.sendMail.mockReset();
    m.sendMail.mockResolvedValue({ messageId: "<out-1@mine.test>" });
    for (const k of FLAGS) delete process.env[k];
});

describe("flags off (the default): sending is exactly what it was", () => {
    it("passes nodemailer exactly the old options and runs no compliance query", async () => {
        const r = await sendEmail(null, input(), log);
        expect(r).toEqual({ success: true, message_id: "<out-1@mine.test>" });
        expect(m.sendMail).toHaveBeenCalledTimes(1);
        expect(m.sendMail.mock.calls[0]![0]).toEqual({
            from: "me@mine.test", to: "jane@example.com", subject: "Hello",
            html: "<p>Hi Jane</p><p>Second paragraph</p>", text: "Hi Jane\n\nSecond paragraph", headers: {},
        });
        const sqls = m.db.calls.map((c: any) => c.sql).join("\n");
        expect(sqls).not.toMatch(/channel_suppressions|email_bounces|consent_records|activity_events/);
    });

    it("a suppressed address is still sent to, and a rejection keeps the old failure shape", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", reason: "unsubscribed", source: "t" });
        expect((await sendEmail(null, input(), log)).success).toBe(true);
        m.sendMail.mockRejectedValueOnce(Object.assign(new Error("550 5.1.1 no such user"), { code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 5.1.1 no such user" }));
        const calls = m.db.calls.length;
        const r = await sendEmail(null, input({ to_address: "other@example.com", step_index: 1 }), log);
        expect(r).toEqual({ success: false, error: "550 5.1.1 no such user" });
        expect(m.db.t.email_bounces).toHaveLength(0);
        expect(m.db.calls.slice(calls).some((c: any) => /email_bounces/.test(c.sql))).toBe(false);
    });
});

describe("unsubscribe headers and footer", () => {
    const configure = () => { process.env.EMAIL_UNSUBSCRIBE_BASE_URL = "https://api.example.test"; process.env.UNSUBSCRIBE_TOKEN_SECRET = "test-secret-0123456789abcdef"; };

    it("EMAIL_UNSUBSCRIBE_ENABLED adds List-Unsubscribe and the one-click header, keeps threading headers, and leaves the body alone", async () => {
        configure();
        process.env.EMAIL_UNSUBSCRIBE_ENABLED = "1";
        await sendEmail(null, input({ reply_to_thread: "<t@x>" }), log);
        const sent = m.sendMail.mock.calls[0]![0];
        expect(sent.headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.example\.test\/api\/v1\/email\/unsubscribe\/.+>$/);
        expect(sent.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
        expect(sent.headers["In-Reply-To"]).toBe("<t@x>");
        expect(sent.html).toBe("<p>Hi Jane</p><p>Second paragraph</p>");
        expect(sent.text).toBe("Hi Jane\n\nSecond paragraph");
    });

    it("EMAIL_UNSUBSCRIBE_FOOTER adds the link to the sent text and HTML only, not to the stored copy", async () => {
        configure();
        process.env.EMAIL_UNSUBSCRIBE_FOOTER = "1";
        await sendEmail(null, input(), log);
        const sent = m.sendMail.mock.calls[0]![0];
        expect(sent.headers).toEqual({});
        expect(sent.text).toContain("unsubscribe: https://api.example.test/api/v1/email/unsubscribe/");
        expect(sent.html).toContain("<a href=\"https://api.example.test/api/v1/email/unsubscribe/");
    });

    it("a display-name recipient gets a working link: the address is signed, and the URL unsubscribes it", async () => {
        configure();
        process.env.EMAIL_UNSUBSCRIBE_ENABLED = "1";
        await sendEmail(null, input({ to_address: "Jane Doe <Jane@Example.com>" }), log);
        const url = /^<(.+)>$/.exec(m.sendMail.mock.calls[0]![0].headers["List-Unsubscribe"])![1]!;
        const token = url.split("/api/v1/email/unsubscribe/")[1]!;
        const { processUnsubscribe } = await import("../services/email-unsubscribe.service.js");
        expect(await processUnsubscribe(token, { via: "one_click" })).toMatchObject({ ok: true, email: "jane@example.com" });
        expect(await findSuppression("ws-1", "email", "jane@example.com")).not.toBeNull();
    });

    it("no usable recipient address means no link and no crash", async () => {
        configure();
        process.env.EMAIL_UNSUBSCRIBE_ENABLED = "1";
        await sendEmail(null, input({ to_address: "not an address" }), log);
        expect(m.sendMail.mock.calls[0]![0].headers).toEqual({});
    });

    it("a token that signs a non-address is a 'not valid' answer, never an exception", async () => {
        configure();
        const { signUnsubscribeToken } = await import("../lib/email-compliance.js");
        const { processUnsubscribe } = await import("../services/email-unsubscribe.service.js");
        const t = signUnsubscribeToken({ w: "ws-1", e: "Jane <jane@example.com>" })!;
        expect(await processUnsubscribe(t, { via: "one_click" })).toEqual({ ok: false, reason: "invalid_token" });
    });

    it("switched on without a base URL or secret it adds nothing and still sends", async () => {
        process.env.EMAIL_UNSUBSCRIBE_ENABLED = "1";
        const r = await sendEmail(null, input(), log);
        expect(r.success).toBe(true);
        expect(m.sendMail.mock.calls[0]![0].headers).toEqual({});
    });
});

describe("EMAIL_SUPPRESSION_ENFORCED", () => {
    beforeEach(() => { process.env.EMAIL_SUPPRESSION_ENFORCED = "1"; });

    it("skips a suppressed address: nothing sent, not retryable, step marked, event written", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", reason: "unsubscribed", source: "t" });
        const r: any = await sendEmail(null, input({ to_address: "Jane <JANE@example.com>" }), log);
        expect(m.sendMail).not.toHaveBeenCalled();
        expect(r).toMatchObject({ success: false, skipped: true, skip_reason: "suppressed", suppression_reason: "unsubscribed", code: 403 });
        expect(r.code).not.toBe(429); // email-send.job.ts retries only a 429
        expect(m.db.t.email_events[0]).toMatchObject({ event_type: "skipped_suppressed", lead_id: "lead-1" });
        expect(JSON.parse(m.db.t.email_events[0]!.metadata)).toMatchObject({ skipped: "suppressed", source: "channel_suppressions", step_index: 0 });
        expect(m.db.t.activity_events[0]).toMatchObject({ action: "suppressed", entity_type: "lead", entity_id: "lead-1" });
        expect(m.db.calls.some((c: any) => /UPDATE leads SET email_follow_up_indexes/.test(c.sql))).toBe(false); // the step is not given back
        expect(m.db.calls.some((c: any) => /UPDATE email_accounts SET sent_today/.test(c.sql))).toBe(false);
    });

    it("a retried job writes the skip event once, not once per attempt", async () => {
        await suppress({ workspaceId: "ws-1", channel: "email", identifier: "jane@example.com", reason: "unsubscribed", source: "t" });
        for (let i = 0; i < 3; i++) await sendEmail(null, input(), log);
        expect(m.db.t.email_events.filter((e: any) => e.event_type === "skipped_suppressed")).toHaveLength(1);
        expect(m.db.t.activity_events.filter((e: any) => e.action === "suppressed")).toHaveLength(1);
        await sendEmail(null, input({ step_index: 1 }), log); // another step is its own row
        expect(m.db.t.email_events.filter((e: any) => e.event_type === "skipped_suppressed")).toHaveLength(2);
    });

    it("sends to an address that is not suppressed, and to a lifted one", async () => {
        expect((await sendEmail(null, input(), log)).success).toBe(true);
        await suppress({ workspaceId: "ws-2", channel: "email", identifier: "jane@example.com", reason: "manual", source: "t" }); // another workspace
        expect((await sendEmail(null, input({ step_index: 1 }), log)).success).toBe(true);
    });
});

describe("EMAIL_BOUNCE_TRACKING at send time", () => {
    beforeEach(() => { process.env.EMAIL_BOUNCE_TRACKING = "1"; });

    it("a 5xx recipient rejection suppresses the address and adds bounce_type, with the old fields intact", async () => {
        m.sendMail.mockRejectedValueOnce(Object.assign(new Error("550 5.1.1 no such user"), { code: "EENVELOPE", command: "RCPT TO", responseCode: 550, response: "550 5.1.1 no such user" }));
        const r = await sendEmail(null, input(), log);
        expect(r).toEqual({ success: false, error: "550 5.1.1 no such user", bounce_type: "hard" });
        expect(await findSuppression("ws-1", "email", "jane@example.com")).toMatchObject({ reason: "hard_bounce" });
        expect(m.db.t.activity_events.map((e: any) => e.action)).toContain("email.bounced");
    });

    it("an auth failure is a failure but not a bounce", async () => {
        m.sendMail.mockRejectedValueOnce(Object.assign(new Error("Invalid login"), { code: "EAUTH", command: "AUTH PLAIN", responseCode: 535, response: "535 5.7.8 bad" }));
        const r = await sendEmail(null, input(), log);
        expect(r).toEqual({ success: false, error: "Invalid login" });
        expect(m.db.t.email_bounces).toHaveLength(0);
    });
});
