import { sendEmail } from "./email.js";
import { isPlatformBrandedOrg, platformLogoRow } from "./email-logo.js";
import { primaryAppUrl } from "./app-url.js";

/** The organizations columns the invitation email reads. */
export interface InviteOrg {
    app_name?: string | null;
    primary_color?: string | null;
    custom_domain?: string | null;
    domain_verified_at?: Date | string | null;
    from_email?: string | null;
    from_name?: string | null;
    smtp_host?: string | null;
    smtp_port?: number | string | null;
    smtp_secure?: number | boolean | null;
    smtp_user?: string | null;
    smtp_pass?: string | null;
}

const DEFAULT_APP_NAME = "Plutomis";
// The colour every organisation without its own colours has stored (the server default). It is a marker, not a look: the platform's own
// emails use Plutomis Orbital Blue instead.
const DEFAULT_PRIMARY_COLOR = "#6366f1";
const PLATFORM_EMAIL_COLOR = "#0063D1";

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/** Only a 6-digit hex colour is allowed into the inline style attribute. */
function safeColor(value: string | null | undefined): string {
    return value && /^#[0-9a-fA-F]{6}$/.test(value) ? value : DEFAULT_PRIMARY_COLOR;
}

/**
 * Invite links point at the org's own domain once it is verified (so a white-label
 * customer's teammates never see the platform hostname), otherwise at APP_URL.
 */
export function buildInviteUrl(org: InviteOrg, token: string): string {
    const base = org.custom_domain && org.domain_verified_at
        ? `https://${org.custom_domain}`
        : primaryAppUrl();
    return `${base}/invite?token=${encodeURIComponent(token)}`;
}

export function renderInvitationEmail(input: {
    org: InviteOrg;
    inviteUrl: string;
    inviterName: string;
    role: string;
    recipientName?: string | null;
}): { subject: string; html: string } {
    // An organisation on the platform default brand (no own name, colour or domain) is mailed as Plutomis, even where its stored name is still
    // the old default "Plutomis". A white-label organisation keeps its own name and colour.
    const platformBrand = isPlatformBrandedOrg(input.org);
    const appName = platformBrand ? DEFAULT_APP_NAME : input.org.app_name || DEFAULT_APP_NAME;
    const color = platformBrand ? PLATFORM_EMAIL_COLOR : safeColor(input.org.primary_color);
    const inviter = input.inviterName || "A teammate";
    const greeting = input.recipientName ? `Hi ${escapeHtml(input.recipientName)},` : "Hi,";
    const subject = `${inviter} invited you to join ${appName}`;
    const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#f4f4f5;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#18181b;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr><td align="center">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;padding:32px;">
          ${isPlatformBrandedOrg(input.org) ? platformLogoRow() : ""}
          <tr><td>
            <h2 style="margin:0 0 16px;font-size:20px;">Join ${escapeHtml(appName)}</h2>
            <p style="margin:0 0 12px;line-height:1.5;">${greeting}</p>
            <p style="margin:0 0 24px;line-height:1.5;">${escapeHtml(inviter)} invited you to join ${escapeHtml(appName)} as ${escapeHtml(input.role)}. Set your password to get started.</p>
            <p style="margin:0 0 24px;"><a href="${escapeHtml(input.inviteUrl)}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;padding:12px 24px;border-radius:6px;font-weight:600;">Accept invitation</a></p>
            <p style="margin:0 0 8px;font-size:13px;color:#52525b;line-height:1.5;">This invitation expires in 7 days. If the button doesn't work, paste this link into your browser:</p>
            <p style="margin:0;font-size:13px;word-break:break-all;"><a href="${escapeHtml(input.inviteUrl)}" style="color:${color};">${escapeHtml(input.inviteUrl)}</a></p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
    return { subject, html };
}

/**
 * Sends the invitation through the org's own SMTP when it has one configured,
 * otherwise through the platform SES sender. Never throws: the caller decides
 * what to tell the inviter when `success` is false.
 */
export async function sendInvitationEmail(input: {
    org: InviteOrg;
    to: string;
    token: string;
    inviterName: string;
    role: string;
    recipientName?: string | null;
    log?: any;
}): Promise<{ success: boolean; inviteUrl: string; error?: string }> {
    const inviteUrl = buildInviteUrl(input.org, input.token);
    const { subject, html } = renderInvitationEmail({
        org: input.org,
        inviteUrl,
        inviterName: input.inviterName,
        role: input.role,
        recipientName: input.recipientName,
    });

    const hasOrgSmtp = Boolean(input.org.smtp_host && input.org.smtp_user);
    const smtpSettings = hasOrgSmtp
        ? {
            host: input.org.smtp_host,
            port: Number(input.org.smtp_port) || 587,
            // 465 is implicit TLS; the stored flag is only trusted when set explicitly.
            secure: Boolean(Number(input.org.smtp_secure)) || Number(input.org.smtp_port) === 465,
            user: input.org.smtp_user,
            pass: input.org.smtp_pass,
            fromEmail: input.org.from_email || undefined,
            fromName: input.org.from_name || input.org.app_name || undefined,
        }
        : undefined;
    const result = await sendEmail({
        to: input.to,
        subject,
        html,
        from: undefined,
        fromName: undefined,
        smtpSettings,
        log: input.log,
    });

    return result.success
        ? { success: true, inviteUrl }
        : { success: false, inviteUrl, error: result.error };
}
