import { describe, expect, it } from "vitest";
import { renderPasswordResetEmail } from "../lib/password-reset-email.js";

describe("renderPasswordResetEmail", () => {
    it("contains the link, the expiry and no raw HTML from the recipient name", () => {
        const { subject, html, text } = renderPasswordResetEmail({
            resetUrl: "https://backend.example/reset-password/abc?callbackURL=https%3A%2F%2Fapp.example%2Freset-password",
            recipientName: `<img src=x onerror=alert(1)>`,
            expiresInMinutes: 60,
        });
        expect(subject).toContain("Reset your");
        expect(html).toContain("expires in 60 minutes");
        expect(html).not.toContain("<img src=x");
        expect(html).toContain("&lt;img");
        // & in the URL is escaped for the href attribute
        expect(html).toContain("callbackURL=https%3A%2F%2Fapp.example");
        expect(text).toContain("https://backend.example/reset-password/abc");
    });

    it("escapes quotes in the URL so it cannot break out of the href", () => {
        const { html } = renderPasswordResetEmail({ resetUrl: `https://x.test/"onclick="alert(1)`, expiresInMinutes: 60 });
        expect(html).not.toContain(`"onclick="`);
    });
});
