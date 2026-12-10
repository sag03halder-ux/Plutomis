/**
 * Shared pieces of the unified email inbox: constants, address and message-id helpers, and the zod schemas of the routes.
 * Pure (no database), so the unit tests can cover them directly.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

/** The undo window: a send waits this long in email_outbox before a worker claims it. */
export const UNDO_WINDOW_MS = 10_000;
export const MAX_RECIPIENTS = 25;
export const MAX_BODY_CHARS = 200_000;
export const MAX_SUBJECT_CHARS = 500;
export const MAX_BULK = 100;
export const MAX_SNOOZE_DAYS = 365;
/** A message older than this does not notify and does not freeze the bot (a backfill must be quiet). */
export const FRESH_MESSAGE_MS = 3 * 24 * 3600_000;
/** Largest attachment imported into the Files store from the inbox (the Files import cap decides, this is the display note). */
export const ATTACHMENT_NOTE = "Attachments are listed with their size and type. Files over the import size cap or of a type outside the Files allow-list are not stored; no virus scan runs.";

export type Address = { address: string; name?: string | null };

export function normalizeAddress(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim().toLowerCase().replace(/^mailto:/, "");
    if (v.length > 254 || !/^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]+$/.test(v)) return null;
    return v;
}

/** "Ada <ada@x.com>, bob@y.com" -> addresses. Invalid entries are dropped, duplicates removed. */
export function parseAddressList(raw: unknown): Address[] {
    const out = new Map<string, Address>();
    const add = (address: unknown, name?: unknown) => {
        const a = normalizeAddress(address);
        if (!a || out.has(a)) return;
        const n = typeof name === "string" ? name.replace(/^["'\s]+|["'\s]+$/g, "").slice(0, 255) : "";
        out.set(a, { address: a, name: n || null });
    };
    if (Array.isArray(raw)) {
        for (const item of raw) {
            if (typeof item === "string") for (const a of parseAddressList(item)) add(a.address, a.name);
            else if (item && typeof item === "object") add((item as any).address ?? (item as any).email ?? (item as any).identifier, (item as any).name ?? (item as any).display_name);
        }
        return [...out.values()];
    }
    if (typeof raw !== "string") return [];
    for (const part of raw.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
        const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(part);
        if (m) add(m[2], m[1]);
        else add(part.trim());
    }
    return [...out.values()];
}

/** A Message-ID without angle brackets and case, the form used as the dedupe key. */
export function normalizeMessageId(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const v = raw.trim().replace(/^<+|>+$/g, "").trim().toLowerCase();
    return v ? v : null;
}

/** msg_key column: the normalised Message-ID (hashed when long); "p:<provider id>" when the message has none. */
export function messageKey(input: { messageId?: unknown; providerId?: unknown; fallback?: string }): string {
    const id = normalizeMessageId(input.messageId);
    if (id) return id.length <= 250 ? id : `h:${createHash("sha256").update(id).digest("hex")}`;
    if (typeof input.providerId === "string" && input.providerId) return `p:${input.providerId}`.slice(0, 250);
    return `x:${createHash("sha256").update(input.fallback ?? Math.random().toString()).digest("hex")}`;
}

/** The ref keys of a message: In-Reply-To and References, normalised, newest ancestors included, at most 30. */
export function referenceKeys(inReplyTo: unknown, references: unknown): string[] {
    const list: unknown[] = [];
    if (typeof inReplyTo === "string") list.push(...(inReplyTo.match(/<[^>]+>|[^\s]+/g) ?? []));
    if (Array.isArray(references)) list.push(...references.flatMap((r) => (typeof r === "string" ? r.match(/<[^>]+>|[^\s]+/g) ?? [] : [])));
    else if (typeof references === "string") list.push(...(references.match(/<[^>]+>|[^\s]+/g) ?? []));
    const keys = new Set<string>();
    for (const r of list) {
        const k = normalizeMessageId(r);
        if (k) keys.add(k.length <= 250 ? k : `h:${createHash("sha256").update(k).digest("hex")}`);
    }
    return [...keys].slice(-30);
}

export function cleanSubject(raw: unknown): string {
    return String(raw ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_SUBJECT_CHARS);
}

export function replySubject(subject: string): string {
    const s = cleanSubject(subject);
    return /^re:/i.test(s) ? s : `Re: ${s}`.trim();
}

export function forwardSubject(subject: string): string {
    const s = cleanSubject(subject);
    return /^(fwd?|fw):/i.test(s) ? s : `Fwd: ${s}`.trim();
}

export function snippetOf(text: string | null | undefined, max = 200): string {
    const t = String(text ?? "").replace(/\s+/g, " ").trim();
    return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

/** The Message-ID we put on a message we send, with the mailbox's own domain. */
export function newHeaderId(fromAddress: string, uuid: string): string {
    const domain = normalizeAddress(fromAddress)?.split("@")[1] ?? "plutomis.invalid";
    return `<${uuid}@${domain}>`;
}

export const escapeHtml = (s: string) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Plain text to the small HTML we send: paragraphs and line breaks, everything escaped. */
export function textToHtml(text: string): string {
    return escapeHtml(text)
        .split(/\n\s*\n/)
        .map((p) => `<p>${p.replace(/\r?\n/g, "<br/>")}</p>`)
        .join("");
}

export function forwardedBlock(orig: { from?: string | null; date?: Date | string | null; subject?: string | null; to?: string | null; text?: string | null }): string {
    const date = orig.date ? new Date(orig.date).toUTCString() : "";
    return ["---------- Forwarded message ----------", `From: ${orig.from ?? ""}`, `Date: ${date}`, `Subject: ${orig.subject ?? ""}`, `To: ${orig.to ?? ""}`, "", orig.text ?? ""].join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------
// Route schemas
// ---------------------------------------------------------------------------------------------------------------------

const id = z.string().min(1).max(64);
const addressField = z.union([z.string().max(2000), z.array(z.union([z.string().max(320), z.object({ address: z.string().max(320), name: z.string().max(255).nullish() })])).max(MAX_RECIPIENTS * 2)]);

export const THREAD_FOLDERS = ["inbox", "sent", "starred", "snoozed", "archived", "all"] as const;
export type ThreadFolder = (typeof THREAD_FOLDERS)[number];

const flag = z.union([z.literal("1"), z.literal("0"), z.literal("true"), z.literal("false"), z.boolean()]).transform((v) => v === true || v === "1" || v === "true");

export const listThreadsQuery = z.object({
    folder: z.enum(THREAD_FOLDERS).default("inbox"),
    email_account_id: id.optional(),
    assignee: z.string().min(1).max(64).optional(), // me | unassigned | <user id>
    unread: flag.optional(),
    linked: flag.optional(),
    lead_id: id.optional(),
    person_id: id.optional(),
    q: z.string().trim().max(100).optional(),
    cursor: z.string().max(300).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(40),
});

export const accountPatchBody = z
    .object({ shared: z.boolean().optional(), enabled: z.boolean().optional(), scope: z.enum(["all", "leads_only"]).optional() })
    .strict();

export const syncBody = z.object({ days: z.number().int().min(1).max(14).default(7) }).strict();

export const bulkBody = z
    .object({
        ids: z.array(id).min(1).max(MAX_BULK),
        action: z.enum(["read", "unread", "archive", "unarchive", "star", "unstar", "snooze", "unsnooze"]),
        until: z.string().max(40).optional(),
    })
    .strict();

export const readBody = z.object({ read: z.boolean() }).strict();
export const archiveBody = z.object({ archived: z.boolean() }).strict();
export const starBody = z.object({ starred: z.boolean() }).strict();
export const snoozeBody = z.object({ until: z.string().max(40).nullable() }).strict();
export const assignBody = z.object({ user_id: z.string().min(1).max(255).nullable() }).strict();
export const linkBody = z.object({ lead_id: id.nullish(), person_id: id.nullish(), unlink: z.boolean().optional() }).strict();

/** References to Files-service files (the shape check and the workspace check are in lib/message-attachments.ts and the send service). */
const attachmentsField = z.array(z.object({ kind: z.enum(["file", "pitch_deck"]), file_id: z.string().max(64).optional(), name: z.string().max(255).optional(), mime: z.string().max(127).optional(), size_bytes: z.number().optional() })).max(3).optional();

const composeFields = {
    email_account_id: id,
    to: addressField,
    cc: addressField.optional(),
    bcc: addressField.optional(),
    subject: z.string().max(MAX_SUBJECT_CHARS).optional(),
    body: z.string().min(1).max(MAX_BODY_CHARS),
    draft_id: id.optional(),
    attachments: attachmentsField,
};
export const composeBody = z.object(composeFields).strict();
export const replyBody = z
    .object({
        body: composeFields.body,
        to: addressField.optional(),
        cc: addressField.optional(),
        bcc: addressField.optional(),
        subject: composeFields.subject,
        reply_all: z.boolean().optional(),
        message_id: id.optional(),
        draft_id: id.optional(),
        attachments: attachmentsField,
    })
    .strict();
export const forwardBody = z
    .object({
        to: addressField,
        cc: addressField.optional(),
        bcc: addressField.optional(),
        body: z.string().max(MAX_BODY_CHARS).default(""),
        message_id: id.optional(),
        draft_id: id.optional(),
        email_account_id: id.optional(),
        attachments: attachmentsField,
    })
    .strict();

export const draftBody = z
    .object({
        email_account_id: id,
        thread_id: id.nullish(),
        kind: z.enum(["compose", "reply", "forward"]).default("compose"),
        to: addressField.optional(),
        cc: addressField.optional(),
        bcc: addressField.optional(),
        subject: z.string().max(MAX_SUBJECT_CHARS).optional(),
        body: z.string().max(MAX_BODY_CHARS).default(""),
    })
    .strict();

export const draftsQuery = z.object({ thread_id: id.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) });

/** An ISO date or datetime; throws nothing, returns null when it is not one. */
export function parseWhen(raw: string | null | undefined): Date | null {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The app clock as an SQL literal in the form the driver writes a JS Date (server local time). Every inbox column that is compared with a
 * message time (read position, archive, snooze, send time) is written and compared on this one clock, so the result never depends on the
 * database server's time zone. Digits and separators only: nothing from a caller is ever inside.
 */
export function sqlNow(offsetMs = 0): string {
    const d = new Date(Date.now() + offsetMs);
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return `'${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}'`;
}
