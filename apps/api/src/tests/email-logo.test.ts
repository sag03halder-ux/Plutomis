import { describe, expect, it } from "vitest";
import { renderPasswordResetEmail } from "../lib/password-reset-email.js";
import { renderInvitationEmail } from "../lib/invitation-email.js";
import { PLATFORM_LOGO_URL, isPlatformBrandedOrg } from "../lib/email-logo.js";

describe("the Plutomis logo in platform emails", () => {
    it("the password reset email carries the mark", () => {
        const { html } = renderPasswordResetEmail({ resetUrl: "https://x.test/r", expiresInMinutes: 60 });
        expect(html).toContain(`src="${PLATFORM_LOGO_URL}"`);
        expect(html).toContain('alt="Plutomis"');
    });
    it("an invitation from a default-branded organisation carries the mark", () => {
        const { html } = renderInvitationEmail({ org: { app_name: "Plutomis", primary_color: "#6366f1" }, inviteUrl: "https://x.test/i", inviterName: "Sam", role: "member" });
        expect(html).toContain(PLATFORM_LOGO_URL);
        const bare = renderInvitationEmail({ org: {}, inviteUrl: "https://x.test/i", inviterName: "Sam", role: "member" });
        expect(bare.html).toContain(PLATFORM_LOGO_URL);
    });
    it("a white-label organisation's invitation never carries the platform mark", () => {
        for (const org of [{ app_name: "Acme" }, { custom_domain: "app.acme.com" }, { primary_color: "#112233" }]) {
            const { html } = renderInvitationEmail({ org, inviteUrl: "https://x.test/i", inviterName: "Sam", role: "member" });
            expect(html, JSON.stringify(org)).not.toContain("plutomis-mark");
            expect(isPlatformBrandedOrg(org)).toBe(false);
        }
    });

    it("an organisation still on the old stored default name is mailed as Plutomis, in Orbital Blue, with the logo", () => {
        const { subject, html } = renderInvitationEmail({ org: { app_name: "Plutomis", primary_color: "#6366f1" }, inviteUrl: "https://x.test/i", inviterName: "Sam", role: "member" });
        expect(subject).toBe("Sam invited you to join Plutomis");
        expect(html).toContain("Join Plutomis");
        expect(html).not.toContain("Plutomis");
        expect(html).toContain("background:#0063D1");
        expect(html).not.toContain("#6366f1");
        expect(html).toContain(`src="${PLATFORM_LOGO_URL}"`);
    });
    it("a white-label organisation keeps its own name and colour and gets no platform logo", () => {
        const { subject, html } = renderInvitationEmail({ org: { app_name: "Acme", primary_color: "#112233", custom_domain: "app.acme.test" }, inviteUrl: "https://x.test/i", inviterName: "Sam", role: "member" });
        expect(subject).toBe("Sam invited you to join Acme");
        expect(html).toContain("background:#112233");
        expect(html).not.toContain("Plutomis");
        expect(html).not.toContain(PLATFORM_LOGO_URL);
    });
    it("the password reset email says Plutomis and uses Orbital Blue", () => {
        const { subject, html, text } = renderPasswordResetEmail({ resetUrl: "https://x.test/r", recipientName: "Ana", expiresInMinutes: 60 });
        expect(subject).toBe("Reset your Plutomis password");
        expect(html).toContain("your Plutomis account");
        expect(html).toContain("background:#0063D1");
        expect(`${subject} ${html} ${text}`).not.toMatch(/Plutomis/);
    });
});
