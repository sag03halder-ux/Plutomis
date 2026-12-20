/** The provider-neutral shapes of the email inbox. Every source (IMAP polling, Unipile, our own send) is turned into a NormalizedEmail. */
import type { Address } from "../../../lib/email-inbox.js";

export type NormalizedAttachment = {
    name: string;
    mime?: string | null;
    size: number;
    contentId?: string | null;
    inline?: boolean;
    /** the attachment id at the provider (Unipile), used to fetch the bytes later */
    providerRef?: string | null;
    /** the bytes, when the source had them (IMAP); imported into the Files store when it is configured */
    content?: Buffer | null;
};

export type NormalizedEmail = {
    source: "imap" | "unipile" | "send";
    /** the provider's id of this message (Unipile email id, IMAP uid is not stable so not used) */
    providerId?: string | null;
    /** the Message-ID header as received */
    messageId?: string | null;
    inReplyTo?: string | null;
    references?: string[] | string | null;
    /** the provider's own thread id, when it has one (Unipile does) */
    threadId?: string | null;
    from: Address | null;
    to: Address[];
    cc: Address[];
    bcc: Address[];
    subject?: string | null;
    text?: string | null;
    html?: string | null;
    date: Date;
    /** set when the source knows the folder: "sent" marks an outbound message */
    folder?: "inbox" | "sent" | "other";
    attachments: NormalizedAttachment[];
    /** an automatic answer (out of office, vacation, "auto:" subject, Auto-Submitted header): stored, but not a person's reply */
    autoReply?: boolean;
};

/** A file to attach to an outgoing email: the bytes were read from the Files store at send time. */
export type OutgoingAttachment = { filename: string; contentType: string; content: Buffer };

export type OutgoingEmail = {
    from: string;
    fromName?: string | null;
    to: Address[];
    cc: Address[];
    bcc: Address[];
    subject: string;
    text: string;
    html: string;
    messageId: string;
    inReplyTo?: string | null;
    references?: string[];
    /** the provider id of the message being answered (Unipile reply_to) */
    replyToProviderId?: string | null;
    /** files read from the Files store at send time (SMTP: nodemailer attachments; Unipile: multipart `attachments` parts) */
    attachments?: OutgoingAttachment[];
    /** extra headers (List-Unsubscribe, List-Unsubscribe-Post); Unipile: sent as `custom_headers` */
    headers?: Record<string, string>;
};

export type FetchOptions = { since: Date; limit: number };

export type EmailProviders = {
    /** reads messages of an IMAP account (inbox and sent) since a date */
    imapFetch(account: any, opts: FetchOptions): Promise<NormalizedEmail[]>;
    /** sends through the account's SMTP server; returns the Message-ID used */
    smtpSend(account: any, message: OutgoingEmail): Promise<{ messageId: string }>;
    unipile: {
        list(unipileAccountId: string, opts: FetchOptions & { cursor?: string | null }): Promise<{ items: NormalizedEmail[]; cursor: string | null }>;
        get(unipileAccountId: string, emailId: string): Promise<NormalizedEmail | null>;
        send(unipileAccountId: string, message: OutgoingEmail): Promise<{ providerId: string | null; messageId: string | null }>;
        attachment(unipileAccountId: string, emailId: string, attachmentId: string): Promise<{ bytes: Buffer; mime: string | null; name: string | null }>;
    };
};
