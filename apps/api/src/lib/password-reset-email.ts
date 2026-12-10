import { sendEmail } from "./email.js";
import { platformLogoRow } from "./email-logo.js";

const APP_NAME = "Plutomis";

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

export function renderPasswordResetEmail(input: { resetUrl: string; recipientName?: string | null; expiresInMinutes: number }): {
    subject: string;
    html: string;
    text: string;
} {
    const greeting = input.recipientName ? `Hi ${escapeHtml(input.recipientName)},` : "Hi,";
    const url = escapeHtml(input.resetUrl);
    const subject = `Reset your ${APP_NAME} password`;
    const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#18181b;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center">
      <table role="presentation" width="480" cellspacing="0" cellpadding="0" style="background:#ffffff;border-radius:8px;padding:32px;">
        ${platformLogoRow()}
        <tr><td>
          <h1 style="margin:0 0 16px;font-size:20px;">Reset your password</h1>
          <p style="margin:0 0 16px;line-height:1.5;">${greeting}</p>
          <p style="margin:0 0 24px;line-height:1.5;">We received a request to reset the password for your ${APP_NAME} account. This link works once and expires in ${input.expiresInMinutes} minutes.</p>
          <p style="margin:0 0 24px;"><a href="${url}" style="display:inline-block;background:#0063D1;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600;">Choose a new password</a></p>
          <p style="margin:0;font-size:12px;color:#71717a;line-height:1.5;">If you didn't ask for this, ignore this email: your password stays the same.</p>
        </td></tr>
      </table>
    </td></tr></table>
  </body>
</html>`;
    const text = `Reset your ${APP_NAME} password\n\n${input.resetUrl}\n\nThis link works once and expires in ${input.expiresInMinutes} minutes. If you didn't ask for this, ignore this email.`;
    return { subject, html, text };
}

/**
 * Called by better-auth when someone asks to reset a password. Deliberately not awaited by the caller (see
 * better-auth.ts): awaiting would make "this email has an account" measurably slower than "it doesn't".
 */
export async function sendPasswordResetEmail(input: { to: string; name?: string | null; resetUrl: string; expiresInMinutes: number }, log?: any) {
    const { subject, html } = renderPasswordResetEmail({
        resetUrl: input.resetUrl,
        recipientName: input.name,
        expiresInMinutes: input.expiresInMinutes,
    });
    const result = await sendEmail({ to: input.to, subject, html, log });
    if (!result?.success) {
        (log ?? console).error?.({ error: result?.error }, "Password reset email failed to send");
    }
    return result;
}
