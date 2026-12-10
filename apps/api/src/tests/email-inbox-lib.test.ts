import { describe, expect, it } from "vitest";
import { forwardSubject, messageKey, normalizeAddress, normalizeMessageId, parseAddressList, referenceKeys, replySubject, snippetOf, textToHtml, listThreadsQuery, replyBody, bulkBody } from "../lib/email-inbox.js";
import { normalizeParsedMail } from "../services/inbox/email/providers/imap.js";
import { mapUnipileEmail } from "../lib/unipile-email.js";

describe("email inbox helpers", () => {
    it("normalises addresses and parses lists", () => {
        expect(normalizeAddress(" Ada@Example.COM ")).toBe("ada@example.com");
        expect(normalizeAddress("mailto:a@b.co")).toBe("a@b.co");
        expect(normalizeAddress("not an email")).toBeNull();
        expect(parseAddressList(`"Lovelace, Ada" <ada@x.com>, bob@y.com, bad, ada@x.com`)).toEqual([
            { address: "ada@x.com", name: "Lovelace, Ada" },
            { address: "bob@y.com", name: null },
        ]);
        expect(parseAddressList([{ address: "A@B.co", name: "A" }, "c@d.co"])).toHaveLength(2);
    });

    it("builds the dedupe key from the Message-ID, then the provider id", () => {
        expect(messageKey({ messageId: "<ABC@Mail.Test>" })).toBe("abc@mail.test");
        expect(messageKey({ messageId: "abc@mail.test" })).toBe("abc@mail.test");
        expect(messageKey({ messageId: "", providerId: "u1" })).toBe("p:u1");
        expect(messageKey({ messageId: `<${"a".repeat(400)}@x>` })).toMatch(/^h:[0-9a-f]{64}$/);
        expect(normalizeMessageId(" <X@y> ")).toBe("x@y");
    });

    it("reads In-Reply-To and References into ref keys", () => {
        expect(referenceKeys("<a@x>", "<b@x> <c@x>")).toEqual(["a@x", "b@x", "c@x"]);
        expect(referenceKeys(null, ["<b@x> <c@x>", "<d@x>"])).toEqual(["b@x", "c@x", "d@x"]);
        expect(referenceKeys(undefined, undefined)).toEqual([]);
    });

    it("prefixes subjects once and escapes the HTML of a sent text", () => {
        expect(replySubject("Hello")).toBe("Re: Hello");
        expect(replySubject("RE: Hello")).toBe("RE: Hello");
        expect(forwardSubject("Hello")).toBe("Fwd: Hello");
        expect(forwardSubject("Fw: Hello")).toBe("Fw: Hello");
        expect(textToHtml("a <b>\n\nc & d")).toBe("<p>a &lt;b&gt;</p><p>c &amp; d</p>");
        expect(snippetOf("x ".repeat(300)).length).toBeLessThanOrEqual(200);
    });

    it("validates route input", () => {
        expect(listThreadsQuery.parse({}).folder).toBe("inbox");
        expect(listThreadsQuery.safeParse({ folder: "trash" }).success).toBe(false);
        expect(listThreadsQuery.parse({ unread: "1" }).unread).toBe(true);
        expect(replyBody.safeParse({ body: "" }).success).toBe(false);
        expect(replyBody.safeParse({ body: "x", workspace_id: "w" }).success).toBe(false);
        expect(bulkBody.safeParse({ ids: [], action: "read" }).success).toBe(false);
        expect(bulkBody.safeParse({ ids: Array.from({ length: 101 }, (_, i) => String(i)), action: "read" }).success).toBe(false);
    });

    it("maps parsed IMAP mail and a Unipile email to the same shape", () => {
        const imap = normalizeParsedMail({
            messageId: "<m1@x>", inReplyTo: "<m0@x>", references: ["<m0@x>"], from: { value: [{ address: "A@x.com", name: "Ann" }] }, to: { value: [{ address: "me@y.com" }] },
            subject: "Hi", text: "t", html: "<p>t</p>", date: new Date("2026-01-02T03:04:05Z"), attachments: [{ filename: "a.pdf", contentType: "application/pdf", size: 10, content: Buffer.from("x") }],
        });
        expect(imap.from).toEqual({ address: "a@x.com", name: "Ann" });
        expect(imap.attachments[0]!.content).toBeInstanceOf(Buffer);
        const uni = mapUnipileEmail({ id: "e1", role: "sent", message_id: "<m2@x>", thread_id: "th1", from_attendee: { identifier: "me@y.com", display_name: "Me" }, to_attendees: [{ identifier: "a@x.com" }], subject: "S", body: "<p>x</p>", date: "2026-01-02T03:04:05Z", attachments: [{ id: "at1", name: "f.pdf", size: 5 }] });
        expect(uni).toMatchObject({ source: "unipile", providerId: "e1", threadId: "th1", folder: "sent" });
        expect(uni!.attachments[0]).toMatchObject({ providerRef: "at1", size: 5 });
        expect(mapUnipileEmail({})).toBeNull();
    });
});
