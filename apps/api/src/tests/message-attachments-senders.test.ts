/**
 * The senders carry the attachment, with the provider calls stood in for (nothing is sent anywhere):
 *   - SMTP (the inbox adapter): nodemailer gets `attachments` with the file name, type and the exact bytes;
 *   - Unipile email: multipart/form-data with the recipients as JSON fields and one `attachments` part per file; a message WITHOUT files keeps the
 *     JSON body it always had.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ sendMail: vi.fn(), fetch: vi.fn() }));
vi.mock("@plutomis/db", () => ({ queryOne: vi.fn(), query: vi.fn(), execute: vi.fn() }));
vi.mock("../services/ops-recorder.service.js", () => ({ recordUnipileEvent: vi.fn(), unipileAccountFromUrl: () => null }));
vi.mock("../services/send-email.service.js", () => ({
    buildTransporter: () => ({ sendMail: (...a: any[]) => m.sendMail(...a) }),
    getAccountEmailExtras: () => ({ fromName: "Priya", fromEmail: "priya@example.test", email: "priya@example.test", smtpPass: "" }),
    saveToIMAPSentFolder: vi.fn(async () => true),
}));

import { emailProviders } from "../services/inbox/email/providers/index.js";
import { sendUnipileEmail } from "../lib/unipile-email.js";
import type { OutgoingEmail } from "../services/inbox/email/types.js";

const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF", "latin1");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16, 7)]);
const base = (over: Partial<OutgoingEmail> = {}): OutgoingEmail => ({
    from: "priya@example.test", to: [{ address: "lead@example.com", name: "Lee" }], cc: [{ address: "cc@example.com" }], bcc: [], subject: "Our deck", text: "Hi", html: "<p>Hi</p>", messageId: "<m1@example.test>", ...over,
});
const files = [
    { filename: "Deck.pdf", contentType: "application/pdf", content: PDF },
    { filename: "logo.png", contentType: "image/png", content: PNG },
];

beforeEach(() => {
    m.sendMail.mockReset();
    m.sendMail.mockResolvedValue({ messageId: "<m1@example.test>" });
    m.fetch.mockReset();
    m.fetch.mockResolvedValue(new Response(JSON.stringify({ object: "EmailSent", provider_id: "prov-1", message_id: "<x@u>" }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", (...a: any[]) => m.fetch(...a));
    process.env.UNIPILE_API_KEY = "test-key";
    process.env.UNIPILE_API_URL = "https://unipile.test:1/";
});

describe("SMTP send", () => {
    it("hands nodemailer the files with their exact bytes and types", async () => {
        await emailProviders().smtpSend({ id: "acc", smtp_host: "smtp.test" }, base({ attachments: files }));
        const mail = m.sendMail.mock.calls[0]![0];
        expect(mail.attachments).toHaveLength(2);
        expect(mail.attachments[0]).toMatchObject({ filename: "Deck.pdf", contentType: "application/pdf" });
        expect(Buffer.compare(mail.attachments[0].content, PDF)).toBe(0);
        expect(mail.attachments[1]).toMatchObject({ filename: "logo.png", contentType: "image/png" });
        expect(Buffer.compare(mail.attachments[1].content, PNG)).toBe(0);
        expect(mail.subject).toBe("Our deck");
    });
    it("a message without files carries no attachments key at all", async () => {
        await emailProviders().smtpSend({ id: "acc", smtp_host: "smtp.test" }, base());
        expect(m.sendMail.mock.calls[0]![0]).not.toHaveProperty("attachments");
    });
});

describe("Unipile email send", () => {
    it("with files: multipart to POST /api/v1/emails, recipients as JSON text, one `attachments` part per file, no JSON content type", async () => {
        const out = await sendUnipileEmail("uni-acc-1", base({ attachments: files, replyToProviderId: "prov-9" }));
        expect(out).toEqual({ providerId: "prov-1", messageId: "<x@u>" });
        const [url, init] = m.fetch.mock.calls[0]!;
        expect(url).toBe("https://unipile.test:1/api/v1/emails");
        expect(init.method).toBe("POST");
        expect(init.headers["X-API-KEY"]).toBe("test-key");
        expect(Object.keys(init.headers).map((h) => h.toLowerCase())).not.toContain("content-type");
        const form = init.body as FormData;
        expect(form).toBeInstanceOf(FormData);
        expect(form.get("account_id")).toBe("uni-acc-1");
        expect(form.get("subject")).toBe("Our deck");
        expect(form.get("body")).toBe("<p>Hi</p>");
        expect(form.get("reply_to")).toBe("prov-9");
        expect(JSON.parse(String(form.get("to")))).toEqual([{ identifier: "lead@example.com", display_name: "Lee" }]);
        expect(JSON.parse(String(form.get("cc")))).toEqual([{ identifier: "cc@example.com" }]);
        const parts = form.getAll("attachments") as File[];
        expect(parts.map((p) => [p.name, p.type, p.size])).toEqual([["Deck.pdf", "application/pdf", PDF.length], ["logo.png", "image/png", PNG.length]]);
        expect(Buffer.compare(Buffer.from(await parts[0]!.arrayBuffer()), PDF)).toBe(0);
        expect(Buffer.compare(Buffer.from(await parts[1]!.arrayBuffer()), PNG)).toBe(0);
    });
    it("without files: the JSON body it always had", async () => {
        await sendUnipileEmail("uni-acc-1", base());
        const [, init] = m.fetch.mock.calls[0]!;
        expect(init.headers["content-type"]).toBe("application/json");
        const body = JSON.parse(init.body);
        expect(body).toMatchObject({ account_id: "uni-acc-1", subject: "Our deck", body: "<p>Hi</p>" });
        expect(body).not.toHaveProperty("attachments");
    });
    it("a provider refusal throws, so the caller's retry and failure handling run (the message is not recorded as sent)", async () => {
        m.fetch.mockResolvedValue(new Response("media rejected", { status: 415 }));
        await expect(sendUnipileEmail("uni-acc-1", base({ attachments: files }))).rejects.toThrow("Your email provider did not accept the request (415). Try again in a few minutes.");
    });
});
