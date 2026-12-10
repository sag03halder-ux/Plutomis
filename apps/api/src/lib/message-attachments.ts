/**
 * Files attached to outgoing messages: the reference model and its limits. Pure (no database, no network), shared by the campaign save, the
 * template save, the inbox composer and the senders.
 *
 * A message holds REFERENCES to Files-service files, never bytes:
 *   { kind: "file", file_id }        one file of the workspace (checked against `files` at save time AND at send time)
 *   { kind: "pitch_deck" }           the workspace's CURRENT Raise deck, resolved at send time
 * `name`, `mime` and `size_bytes` ride along for display only; the server rewrites them from `files` on save and never trusts them at send time.
 *
 * What the integrations support (Unipile docs, see the PR): email goes out as multipart with repeated `attachments` parts; a LinkedIn chat message
 * takes `attachments` parts on POST /chats/{id}/messages (and POST /chats for a new chat). A LinkedIn connection request (POST /users/invite) is
 * JSON with a text note only: a file cannot travel with it, so a connection note never carries attachments.
 */

export type AttachmentChannel = "email" | "linkedin";

export type AttachmentRef = {
    kind: "file" | "pitch_deck";
    file_id?: string;
    name?: string;
    mime?: string;
    size_bytes?: number;
};

export const MAX_ATTACHMENTS = 3;
/** PDF, PPTX, DOCX, XLSX, PNG and JPG. The Files allow-list decides the rest (magic bytes are still checked by detectFileType at send time). */
export const ATTACHMENT_EXTENSIONS = ["pdf", "pptx", "docx", "xlsx", "png", "jpg", "jpeg"] as const;
const MB = 1024 * 1024;
/**
 * Email: 15 MB in total. Gmail limits a whole message to 25 MB AFTER base64 encoding (about a third larger), so 20 MB of raw files could bounce.
 * A Raise pitch deck can be up to 20 MB (its own cap), so a deck over 15 MB cannot be attached to an email: the person sends a link instead.
 */
export const EMAIL_TOTAL_MAX_BYTES = 15 * MB;
/**
 * LinkedIn: Unipile's send-messages guide for the v1 API we call says "the standard maximum size is 15MB"; its v2 guide says the combined size of
 * all attachments of one LinkedIn Classic message may not exceed 20 MB. We use the lower figure.
 */
export const LINKEDIN_TOTAL_MAX_BYTES = 15 * MB;

export const channelMaxBytes = (channel: AttachmentChannel) => (channel === "email" ? EMAIL_TOTAL_MAX_BYTES : LINKEDIN_TOTAL_MAX_BYTES);

export const attachmentLimits = () => ({
    max_files: MAX_ATTACHMENTS,
    extensions: [...ATTACHMENT_EXTENSIONS] as string[],
    email_total_mb: EMAIL_TOTAL_MAX_BYTES / MB,
    linkedin_total_mb: LINKEDIN_TOTAL_MAX_BYTES / MB,
});

export type AttachmentCode =
    | "attachment_invalid"
    | "attachment_limit"
    | "attachment_missing"
    | "attachment_too_large"
    | "attachment_type_refused"
    | "attachment_deck_missing"
    | "attachment_storage_unavailable"
    | "attachment_read_failed"
    | "attachment_provider_rejected"
    | "attachment_connection_note";

export class AttachmentError extends Error {
    status: number;
    code: AttachmentCode;
    constructor(code: AttachmentCode, message: string, status = 400) {
        super(message);
        this.name = "AttachmentError";
        this.code = code;
        this.status = status;
    }
}

const FILE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

export const hasAttachments = (raw: unknown): boolean => {
    const v = parseStored(raw);
    return Array.isArray(v) && v.length > 0;
};

/** Stored JSON (a string) or an array. Anything else is "no attachments". */
export function parseStored(raw: unknown): unknown {
    if (raw === null || raw === undefined || raw === "") return [];
    if (typeof raw !== "string") return raw;
    try {
        return JSON.parse(raw);
    } catch {
        return [];
    }
}

/** The shape check. Throws AttachmentError; returns clean references (kind and id only) in the order given. */
export function parseAttachmentRefs(raw: unknown): AttachmentRef[] {
    const value = parseStored(raw);
    if (value === null || value === undefined) return [];
    if (!Array.isArray(value)) throw new AttachmentError("attachment_invalid", "Attachments must be a list");
    if (value.length > MAX_ATTACHMENTS) throw new AttachmentError("attachment_limit", `At most ${MAX_ATTACHMENTS} files can be attached to one message`);
    const out: AttachmentRef[] = [];
    const seen = new Set<string>();
    for (const item of value) {
        if (!item || typeof item !== "object" || Array.isArray(item)) throw new AttachmentError("attachment_invalid", "An attachment is not valid");
        const kind = (item as any).kind;
        let ref: AttachmentRef;
        if (kind === "pitch_deck") ref = { kind: "pitch_deck" };
        else if (kind === "file") {
            const id = (item as any).file_id;
            if (typeof id !== "string" || !FILE_ID_RE.test(id)) throw new AttachmentError("attachment_invalid", "An attachment has no valid file");
            ref = { kind: "file", file_id: id };
        } else throw new AttachmentError("attachment_invalid", "An attachment is not valid");
        const key = ref.kind === "pitch_deck" ? "deck" : `f:${ref.file_id}`;
        if (seen.has(key)) throw new AttachmentError("attachment_invalid", "The same file is attached twice");
        seen.add(key);
        out.push(ref);
    }
    return out;
}

/** The size rule for a set of files on one channel. Null = fine. */
export function totalSizeProblem(sizes: number[], channel: AttachmentChannel): string | null {
    const total = sizes.reduce((a, b) => a + b, 0);
    const max = channelMaxBytes(channel);
    if (total <= max) return null;
    return `The attached files are ${(total / MB).toFixed(1)} MB in total. ${channel === "email" ? "An email" : "A LinkedIn message"} can carry at most ${max / MB} MB.`;
}

export function extensionAllowed(ext: string): boolean {
    return (ATTACHMENT_EXTENSIONS as readonly string[]).includes(ext.toLowerCase());
}

/** Mime types the allowed extensions are stored with (the Files service decides the mime from extension AND bytes). */
export const ATTACHMENT_MIMES: Record<string, string> = {
    pdf: "application/pdf",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
};

/** One short sentence for the summary notice: why the messages of a campaign step are waiting. */
export function holdReasonSentence(code: string): string {
    switch (code) {
        case "attachment_missing": return "The file was deleted.";
        case "attachment_too_large": return "The attached files are too large.";
        case "attachment_type_refused": return "An attached file is not a type that can be sent.";
        case "attachment_deck_missing": return "No pitch deck is uploaded.";
        case "attachment_storage_unavailable": return "File storage is not available.";
        case "attachment_read_failed": return "An attached file could not be read.";
        case "attachment_provider_rejected": return "The mail or LinkedIn service refused the file.";
        default: return "The attachments are not valid.";
    }
}

/** What a person sees when an attachment problem blocks a send: short, plain, names the file when it can. */
export function describeSendProblem(code: AttachmentCode, detail?: string): string {
    const what = detail ? ` (${detail})` : "";
    switch (code) {
        case "attachment_missing": return `An attached file no longer exists${what}. Remove it from the message or upload it again.`;
        case "attachment_too_large": return `The attached files are too large to send${what}.`;
        case "attachment_type_refused": return `An attached file is not a type that can be sent${what}.`;
        case "attachment_deck_missing": return "This message attaches your pitch deck, but no deck is uploaded. Upload one in Raise or remove the attachment.";
        case "attachment_storage_unavailable": return "Attachments cannot be read right now (file storage is not available).";
        case "attachment_read_failed": return `An attached file could not be read from storage${what}.`;
        case "attachment_provider_rejected": return `The mail or LinkedIn service refused the attachment${what}.`;
        case "attachment_connection_note": return "A LinkedIn connection note cannot carry a file. Attach files to a follow-up message instead.";
        default: return `The attachments are not valid${what}.`;
    }
}
