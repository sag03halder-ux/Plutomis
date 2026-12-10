/**
 * The copy of a sent email saved to the Sent folder (buildSentCopy). It used to be written by hand with no Content-Type, so mail apps showed the HTML of
 * every campaign email as text ("<p>Thanks for connecting ...</p>", 2026-11-16). It is now a complete MIME message with an HTML and a plain-text part.
 */
import { describe, expect, it } from "vitest";
import { buildSentCopy } from "../services/send-email.service.js";

describe("buildSentCopy", () => {
    it("is a MIME message with an HTML part and a plain-text part, so mail apps render it instead of showing the tags", async () => {
        const raw = (await buildSentCopy({ from: "robin@example.test", to: "lead@example.test", subject: "Following up", html: "<p>Thanks for connecting, Lorenzo.</p>", text: "Thanks for connecting, Lorenzo.", messageId: "<m1@plutomis.com>" })).toString("utf8");
        expect(raw).toMatch(/^MIME-Version: 1\.0$/m);
        expect(raw).toMatch(/Content-Type: multipart\/alternative/);
        expect(raw).toMatch(/Content-Type: text\/plain; charset=utf-8/i);
        expect(raw).toMatch(/Content-Type: text\/html; charset=utf-8/i);
        expect(raw).toContain("<p>Thanks for connecting, Lorenzo.</p>");
        expect(raw).toMatch(/^Message-ID: <m1@plutomis\.com>$/m);
        expect(raw).toMatch(/^Subject: Following up$/m);
    });
    it("encodes a non-ASCII subject and keeps the reply headers", async () => {
        const raw = (await buildSentCopy({ from: "a@x.test", to: "b@y.test", subject: "Café ☕ follow-up", html: "<p>Hi</p>", text: "Hi", headers: { References: "<r1@x>", "In-Reply-To": "<r1@x>" } })).toString("utf8");
        expect(raw).toMatch(/^Subject: =\?UTF-8\?/m);
        expect(raw).toMatch(/^References: <r1@x>$/m);
        expect(raw).toMatch(/^In-Reply-To: <r1@x>$/m);
    });
    it("a body without HTML is a plain-text message", async () => {
        const raw = (await buildSentCopy({ from: "a@x.test", to: "b@y.test", subject: "S", body: "Just text" })).toString("utf8");
        expect(raw).toMatch(/Content-Type: text\/plain/);
        expect(raw).toContain("Just text");
    });
});
