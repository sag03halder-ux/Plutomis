import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import nodemailer from "nodemailer";
import { env } from "./env.js";
let sesClient = null;
let systemSmtp = null;
/** The "Powered by Plutomis" mark that Plutomis Community adds to every email it sends from the system (invitations, password resets, notices). */
export const POWERED_BY_FOOTER_HTML = '<p style="margin-top:24px;font-size:12px;color:#888;font-family:Arial,sans-serif">Powered by <a href="https://plutomis.com" style="color:#888">Plutomis</a></p>';
export function withPoweredBy(html) {
    const body = String(html ?? "");
    if (body.includes("Powered by <a href=\"https://plutomis.com\"")) return body;
    return body.includes("</body>") ? body.replace("</body>", `${POWERED_BY_FOOTER_HTML}</body>`) : body + POWERED_BY_FOOTER_HTML;
}
/** The installation's own mail server for system email: SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS. */
function getSystemSmtp() {
    const host = (process.env.SMTP_HOST ?? "").trim();
    if (!host) return null;
    if (!systemSmtp) {
        const user = (process.env.SMTP_USER ?? "").trim();
        systemSmtp = nodemailer.createTransport({
            host,
            port: Number(process.env.SMTP_PORT || 587),
            secure: String(process.env.SMTP_SECURE ?? "").toLowerCase() === "true",
            ...(user ? { auth: { user, pass: process.env.SMTP_PASS ?? "" } } : {}),
        });
    }
    return systemSmtp;
}
function getSesClient() {
    if (!sesClient) {
        const accessKeyId = env("AWS_SES_ACCESS_KEY_ID");
        const secretAccessKey = env("AWS_SES_SECRET_ACCESS_KEY");
        if (!accessKeyId || !secretAccessKey) {
            throw new Error("AWS_SES_ACCESS_KEY_ID and AWS_SES_SECRET_ACCESS_KEY must be set");
        }
        sesClient = new SESClient({
            region: env("AWS_SES_REGION", "us-east-1"),
            credentials: {
                accessKeyId,
                secretAccessKey,
            },
        });
    }
    return sesClient;
}
export async function sendEmail({ to, subject, html, from, fromName, smtpSettings, log, }) {
    html = withPoweredBy(html);
    const useCustomSmtp = smtpSettings?.host && smtpSettings?.user;
    if (useCustomSmtp) {
        const transporter = nodemailer.createTransport({
            host: smtpSettings.host,
            port: smtpSettings.port || 587,
            secure: smtpSettings.secure || false,
            auth: {
                user: smtpSettings.user,
                pass: smtpSettings.pass,
            },
        });
        const senderEmail = from || smtpSettings.fromEmail || smtpSettings.user;
        const senderName = fromName || smtpSettings.fromName || "";
        const mailOptions = {
            from: senderName ? `"${senderName}" <${senderEmail}>` : senderEmail,
            to: Array.isArray(to) ? to : [to],
            subject,
            html,
        };
        try {
            const info = await transporter.sendMail(mailOptions);
            log?.info({ messageId: info.messageId }, "Email sent via custom SMTP");
            return { success: true, messageId: info.messageId };
        }
        catch (error) {
            log?.error({ error }, "Custom SMTP error");
            return { success: false, error: error?.message || "SMTP error" };
        }
    }
    // Plutomis Community: the installation's SMTP server first (SMTP_*), then AWS SES if its keys are set.
    const smtp = getSystemSmtp();
    if (smtp) {
        const senderEmail = from || process.env.EMAIL_FROM || process.env.SMTP_USER || "Plutomis <noreply@localhost>";
        const replyTo = (process.env.EMAIL_REPLY_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        try {
            const info = await smtp.sendMail({ from: senderEmail, to: Array.isArray(to) ? to : [to], subject, html, ...(replyTo.length ? { replyTo } : {}) });
            log?.info({ messageId: info.messageId }, "Email sent via SMTP");
            return { success: true, messageId: info.messageId };
        }
        catch (error) {
            log?.error({ error }, "SMTP send failed");
            return { success: false, error: error?.message || "SMTP error" };
        }
    }
    let client;
    try {
        client = getSesClient();
    }
    catch (err) {
        log?.error({ err }, "No mail server configured: set SMTP_HOST (or the AWS SES keys)");
        return { success: false, error: "Email service not configured" };
    }
    const senderEmail = from || process.env.EMAIL_FROM || env("AWS_SES_SENDER_EMAIL", "");
    // EMAIL_REPLY_TO: where a reply goes (the sender is a no-reply address). Unset = no Reply-To header.
    const replyTo = (process.env.EMAIL_REPLY_TO ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const params = {
        Source: senderEmail,
        ...(replyTo.length ? { ReplyToAddresses: replyTo } : {}),
        Destination: {
            ToAddresses: Array.isArray(to) ? to : [to],
        },
        Message: {
            Subject: {
                Data: subject,
                Charset: "UTF-8",
            },
            Body: {
                Html: {
                    Data: html,
                    Charset: "UTF-8",
                },
            },
        },
    };
    try {
        const command = new SendEmailCommand(params);
        const result = await client.send(command);
        log?.info({ messageId: result.MessageId }, "Email sent via AWS SES");
        return { success: true, messageId: result.MessageId };
    }
    catch (error) {
        log?.error({ error }, "AWS SES send failed");
        return { success: false, error: error?.message || "The email could not be sent" };
    }
}
