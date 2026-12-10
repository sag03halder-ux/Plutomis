/** The provider registry. Production uses the real adapters; tests replace them with `setEmailProviders`. */
import { fetchUnipileAttachment, getUnipileEmail, listUnipileEmails, sendUnipileEmail } from "../../../../lib/unipile-email.js";
import { buildTransporter, getAccountEmailExtras, saveToIMAPSentFolder } from "../../../send-email.service.js";
import type { EmailProviders, OutgoingEmail } from "../types.js";
import { imapFetch } from "./imap.js";

async function smtpSend(account: any, m: OutgoingEmail) {
    const transporter = buildTransporter(account);
    const headers: Record<string, string> = {};
    if (m.inReplyTo) headers["In-Reply-To"] = m.inReplyTo;
    if (m.references?.length) headers["References"] = m.references.join(" ");
    const fromName = getAccountEmailExtras(account).fromName;
    const info = await transporter.sendMail({
        from: fromName ? { name: fromName, address: m.from } : m.from,
        to: m.to.map((a) => (a.name ? { name: a.name, address: a.address } : a.address)),
        cc: m.cc.map((a) => a.address),
        bcc: m.bcc.map((a) => a.address),
        subject: m.subject,
        text: m.text,
        html: m.html,
        messageId: m.messageId,
        headers,
        ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content })) } : {}),
    });
    if (account.imap_host && account.imap_port) {
        // the sent copy in the mailbox is a courtesy: a failure never fails the send
        saveToIMAPSentFolder(account, { from: m.from, to: m.to.map((a) => a.address).join(", "), subject: m.subject, html: m.html, messageId: info.messageId || m.messageId, headers }).catch(() => undefined);
    }
    return { messageId: info.messageId || m.messageId };
}

const real: EmailProviders = {
    imapFetch,
    smtpSend,
    unipile: {
        list: (accountId, o) => listUnipileEmails(accountId, o),
        get: (accountId, emailId) => getUnipileEmail(accountId, emailId),
        send: (accountId, m) => sendUnipileEmail(accountId, m),
        attachment: (accountId, emailId, attId) => fetchUnipileAttachment(accountId, emailId, attId),
    },
};

let current: EmailProviders = real;

export const emailProviders = (): EmailProviders => current;
export function setEmailProviders(partial: Partial<Omit<EmailProviders, "unipile">> & { unipile?: Partial<EmailProviders["unipile"]> }): void {
    current = { ...current, ...partial, unipile: { ...current.unipile, ...(partial.unipile ?? {}) } } as EmailProviders;
}
export function resetEmailProviders(): void {
    current = real;
}
