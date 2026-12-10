/**
 * Attachments of outgoing messages: checks at SAVE time (campaign step, template, inbox composer), checks and the read of the bytes at SEND time,
 * and the "hold" that keeps a message from going out when its attachments cannot be used.
 *
 *   - Tenant isolation: every file id is looked up with the workspace id of the message's own workspace (files.service getFile), so a foreign id and a
 *     missing id are the same "missing". The workspace comes from the verified request at save time and from the lead / account row at send time,
 *     never from the stored reference.
 *   - Nothing here sends. The callers send only a message a person already started (a campaign they started, a message they sent from the inbox).
 *   - A reference that cannot be used at send time is never skipped: `loadAttachmentsForSend` answers not-ok and the caller holds the message.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { cleanFileName, detectFileType, extensionOf } from "../lib/file-types.js";
import { r2GetObject, type R2Config } from "../lib/r2-sign.js";
import { getFile, type FileRow } from "./files.service.js";
import { currentDeck } from "./funding-raise/deck.service.js";
import { fundingSuiteEnabled } from "./funding-raise/flag.js";
import { notify } from "./notify.service.js";
import {
    ATTACHMENT_MIMES,
    AttachmentError,
    channelMaxBytes,
    describeSendProblem,
    holdReasonSentence,
    extensionAllowed,
    parseAttachmentRefs,
    totalSizeProblem,
    type AttachmentChannel,
    type AttachmentCode,
    type AttachmentRef,
} from "../lib/message-attachments.js";

export type ResolvedItem = { ref: AttachmentRef; file: FileRow };
export type Failure = { ok: false; code: AttachmentCode; message: string; detail?: string };
export type Resolution = { ok: true; items: ResolvedItem[] } | Failure;

const fail = (code: AttachmentCode, detail?: string): Failure => ({ ok: false, code, detail, message: describeSendProblem(code, detail) });

/** Looks every reference up in the workspace and applies the type and size rules to the file ROWS. No bytes are read. */
export async function resolveRefs(workspaceId: string, refs: AttachmentRef[], channel: AttachmentChannel): Promise<Resolution> {
    const items: ResolvedItem[] = [];
    for (const ref of refs) {
        let file: FileRow | null = null;
        if (ref.kind === "pitch_deck") {
            // the deck belongs to the Raise suite: a workspace the suite is off for has none to attach
            const deck = fundingSuiteEnabled(workspaceId) ? await currentDeck(workspaceId) : null;
            if (!deck) return fail("attachment_deck_missing");
            file = deck.file;
        } else {
            file = await getFile(workspaceId, String(ref.file_id));
            if (!file) return fail("attachment_missing", ref.name ? String(ref.name).slice(0, 80) : undefined);
        }
        const ext = extensionOf(file.name);
        if (!extensionAllowed(ext) || (ATTACHMENT_MIMES[ext] ?? "") !== String(file.mime)) return fail("attachment_type_refused", file.name.slice(0, 80));
        items.push({ ref, file });
    }
    const sizeProblem = totalSizeProblem(items.map((i) => Number(i.file.size_bytes)), channel);
    if (sizeProblem) return { ok: false, code: "attachment_too_large", message: sizeProblem };
    return { ok: true, items };
}

/** The display copy stored next to a reference. Always rewritten from the file row. */
export const refWithMeta = (item: ResolvedItem): AttachmentRef => ({
    kind: item.ref.kind,
    ...(item.ref.kind === "file" ? { file_id: item.file.id } : {}),
    name: item.file.name,
    mime: item.file.mime,
    size_bytes: Number(item.file.size_bytes),
});

/**
 * SAVE time. Validates a list of references for a message of `workspaceId` on `channel` and returns the clean list to store.
 * Throws AttachmentError (400) naming what is wrong. A step or template with no attachments returns [].
 */
export async function validateAttachmentsForSave(workspaceId: string, raw: unknown, channel: AttachmentChannel): Promise<AttachmentRef[]> {
    const refs = parseAttachmentRefs(raw);
    if (refs.length === 0) return [];
    const res = await resolveRefs(workspaceId, refs, channel);
    if (!res.ok) throw new AttachmentError(res.code, res.message);
    return res.items.map(refWithMeta);
}

export type LoadedAttachment = { file_id: string; name: string; mime: string; bytes: Buffer };
export type LoadResult = { ok: true; files: LoadedAttachment[] } | Failure;

/**
 * SEND time. Re-checks everything against the live rows (a file may have been deleted, replaced or been over a limit since the save), then reads
 * each object from R2 with a size guard (the declared length is checked before the body is read, and the bytes are counted after) and checks the
 * magic bytes again with the Files allow-list. All or nothing: one unusable file fails the whole message.
 */
export async function loadAttachmentsForSend(r2: R2Config | null | undefined, workspaceId: string, raw: unknown, channel: AttachmentChannel): Promise<LoadResult> {
    let refs: AttachmentRef[];
    try {
        refs = parseAttachmentRefs(raw);
    } catch (err) {
        if (err instanceof AttachmentError) return fail(err.code);
        throw err;
    }
    if (refs.length === 0) return { ok: true, files: [] };
    const res = await resolveRefs(workspaceId, refs, channel);
    if (!res.ok) return res;
    if (!r2) return fail("attachment_storage_unavailable");
    const max = channelMaxBytes(channel);
    const files: LoadedAttachment[] = [];
    let total = 0;
    for (const { file } of res.items) {
        let bytes: Buffer;
        try {
            const resp = await r2GetObject(r2, file.storage_key);
            if (!resp.ok) return fail(resp.status === 404 ? "attachment_missing" : "attachment_read_failed", file.name.slice(0, 80));
            const declared = Number(resp.headers.get("content-length") ?? 0);
            if (declared > max) {
                resp.body?.cancel().catch(() => undefined);
                return fail("attachment_too_large", file.name.slice(0, 80));
            }
            bytes = Buffer.from(await resp.arrayBuffer());
        } catch {
            return fail("attachment_read_failed", file.name.slice(0, 80));
        }
        total += bytes.length;
        if (bytes.length > max || total > max) return fail("attachment_too_large", file.name.slice(0, 80));
        const name = cleanFileName(file.name);
        const type = detectFileType(name, bytes);
        if (!type.ok || type.mime !== file.mime) return fail("attachment_type_refused", name.slice(0, 80));
        files.push({ file_id: file.id, name, mime: type.mime, bytes });
    }
    return { ok: true, files };
}

/** The metadata-only check the cron runs before it hands a message to a sender (no bytes are read). */
export async function precheckAttachments(workspaceId: string, raw: unknown, channel: AttachmentChannel): Promise<Resolution> {
    let refs: AttachmentRef[];
    try {
        refs = parseAttachmentRefs(raw);
    } catch (err) {
        if (err instanceof AttachmentError) return fail(err.code);
        throw err;
    }
    if (refs.length === 0) return { ok: true, items: [] };
    return resolveRefs(workspaceId, refs, channel);
}

// ---------------------------------------------------------------------------------------------------------------------
// Holds: a message that could not be sent because of its attachments
// ---------------------------------------------------------------------------------------------------------------------

/** Cool-off after a refusal found by our own checks (the person may fix it any minute) and after the provider refused the media. */
export const HOLD_HOURS_CHECK = 1;
export const HOLD_HOURS_PROVIDER = 6;

/**
 * Records that a lead's step is held. Returns true the FIRST time (the caller tells the person once), false when the hold already existed.
 * `held_until` moves forward on every call, so the lead is left alone for the cool-off.
 */
export async function holdStep(input: { workspaceId: string; channel: AttachmentChannel; campaignId: string | null; leadId: string; stepIndex: number; code: AttachmentCode; detail?: string | null; hours?: number }): Promise<boolean> {
    const until = new Date(Date.now() + (input.hours ?? HOLD_HOURS_CHECK) * 3600_000);
    const existing = await queryOne<any>("SELECT id FROM message_attachment_holds WHERE lead_id = ? AND channel = ? AND step_index = ? AND workspace_id = ? LIMIT 1", [input.leadId, input.channel, input.stepIndex, input.workspaceId]);
    if (existing) {
        await execute("UPDATE message_attachment_holds SET reason = ?, detail = ?, attempts = attempts + 1, held_until = ? WHERE id = ?", [input.code, input.detail?.slice(0, 300) ?? null, until, existing.id]);
        return false;
    }
    try {
        await execute(
            `INSERT INTO message_attachment_holds (id, workspace_id, channel, campaign_id, lead_id, step_index, reason, detail, held_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [randomUUID(), input.workspaceId, input.channel, input.campaignId, input.leadId, input.stepIndex, input.code, input.detail?.slice(0, 300) ?? null, until],
        );
        return true;
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") return false; // two ticks raced: the other one tells the person
        throw err;
    }
}

export async function clearHold(leadId: string, channel: AttachmentChannel, stepIndex: number): Promise<void> {
    await execute("DELETE FROM message_attachment_holds WHERE lead_id = ? AND channel = ? AND step_index = ?", [leadId, channel, stepIndex]).catch(() => undefined);
}

/** Of these leads, the ones whose step is inside a cool-off right now (key `leadId:step`). */
export async function activeHolds(channel: AttachmentChannel, leadIds: string[]): Promise<Set<string>> {
    if (leadIds.length === 0) return new Set();
    const rows = await query<any>(`SELECT lead_id, step_index FROM message_attachment_holds WHERE channel = ? AND held_until > ? AND lead_id IN (${leadIds.map(() => "?").join(",")})`, [channel, new Date(), ...leadIds]).catch(() => []);
    return new Set(rows.map((r: any) => `${r.lead_id}:${r.step_index}`));
}

/** At most one summary notice per (campaign, channel, reason) in this many hours. */
export const NOTICE_HOURS = 24;

const stepsText = (steps: number[]) => (steps.length === 1 ? `follow-up ${steps[0]}` : `follow-ups ${steps.slice(0, -1).join(", ")} and ${steps[steps.length - 1]}`);

/**
 * ONE summary notice for the owner of a campaign, per (campaign, channel, reason) per 24 hours, however many leads are held ("12 leads are waiting on the
 * attachment of email follow-up 2. The file was deleted."). The hold rows stay per lead (they still gate the sending); this only decides whether to tell.
 * The claim is one conditional statement, so two ticks or two workers cannot both tell. Never throws.
 */
export async function tellHoldSummary(input: { workspaceId: string; campaignId: string | null; userId: string | null; channel: AttachmentChannel; code: AttachmentCode; log?: any }): Promise<boolean> {
    try {
        if (!input.userId || !input.campaignId) return false;
        const cutoff = new Date(Date.now() - NOTICE_HOURS * 3600_000);
        let claimed = false;
        try {
            await execute("INSERT INTO message_attachment_notices (workspace_id, campaign_id, channel, reason, notified_at) VALUES (?, ?, ?, ?, ?)", [input.workspaceId, input.campaignId, input.channel, input.code, new Date()]);
            claimed = true;
        } catch (err: any) {
            if (err?.code !== "ER_DUP_ENTRY") throw err;
            const upd = await execute("UPDATE message_attachment_notices SET notified_at = ? WHERE workspace_id = ? AND campaign_id = ? AND channel = ? AND reason = ? AND notified_at < ?", [new Date(), input.workspaceId, input.campaignId, input.channel, input.code, cutoff]);
            claimed = (upd?.affectedRows ?? 0) > 0;
        }
        if (!claimed) return false;
        const rows = await query<any>(
            "SELECT step_index, COUNT(*) AS n FROM message_attachment_holds WHERE workspace_id = ? AND campaign_id = ? AND channel = ? AND reason = ? AND held_until > ? GROUP BY step_index ORDER BY step_index",
            [input.workspaceId, input.campaignId, input.channel, input.code, new Date()],
        );
        const total = rows.reduce((sum: number, r: any) => sum + Number(r.n), 0) || 1;
        const steps = rows.length ? rows.map((r: any) => Number(r.step_index) + 1) : [1];
        const label = input.channel === "email" ? "email" : "LinkedIn";
        const res = await notify(null, {
            workspace_id: input.workspaceId,
            user_id: input.userId,
            type: "attachment_held",
            title: "Messages are waiting on an attachment",
            body: `${total} ${total === 1 ? "lead is" : "leads are"} waiting on the attachment of ${label} ${stepsText(steps)}. ${holdReasonSentence(input.code)}`.slice(0, 500),
            entity_type: "campaign" as const,
            entity_id: input.campaignId,
            action_url: `/campaigndetails?id=${input.campaignId}`,
        }, input.log);
        return !!res?.success;
    } catch (err: any) {
        input.log?.warn?.({ err: String(err?.message ?? err) }, "[attachments] could not send the hold summary");
        return false;
    }
}

/** For the crons: collect what was held in a pass, then send each summary once at the end, when the count is complete. */
export class HoldSummaries {
    private items = new Map<string, { workspaceId: string; campaignId: string; userId: string | null; channel: AttachmentChannel; code: AttachmentCode }>();
    add(i: { workspaceId: string; campaignId: string; userId: string | null; channel: AttachmentChannel; code: AttachmentCode }) {
        this.items.set(`${i.campaignId}|${i.channel}|${i.code}`, i);
    }
    async flush(log?: any) {
        for (const i of this.items.values()) await tellHoldSummary({ ...i, log });
        this.items.clear();
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Where a file is used (the Files delete confirmation)
// ---------------------------------------------------------------------------------------------------------------------

export type FileUsage = { templates: number; campaign_steps: number; queued_emails: number; is_pitch_deck: boolean; deck_messages: number };

const countRefs = (list: unknown, match: (r: any) => boolean) => {
    let steps: unknown = list;
    if (typeof steps === "string") {
        try { steps = JSON.parse(steps); } catch { return 0; }
    }
    if (!Array.isArray(steps)) return 0;
    return steps.filter((st: any) => Array.isArray(st?.file_attachments) && st.file_attachments.some(match)).length;
};

/**
 * Where a file of the workspace is attached: message templates, campaign steps (LinkedIn and email lists), emails waiting in the inbox outbox. When the file is the
 * current pitch deck, also how many messages attach "the current deck" (they use whatever deck is current, so deleting the deck holds them). Read only, every query
 * scoped by workspace_id. The caller has already checked that the file is in the workspace.
 */
export async function fileUsage(workspaceId: string, fileId: string): Promise<FileUsage> {
    const deckRow = await queryOne<any>("SELECT file_id FROM raise_decks WHERE workspace_id = ? LIMIT 1", [workspaceId]).catch(() => null);
    const isDeck = !!deckRow && String(deckRow.file_id) === fileId;
    const mine = (r: any) => r?.kind === "file" && r.file_id === fileId;
    const deck = (r: any) => r?.kind === "pitch_deck";
    const hit = (r: any) => mine(r) || (isDeck && deck(r));
    // a plain LIKE narrows the rows; the JSON is then read to count the steps exactly
    const needles = isDeck ? [`%${fileId}%`, "%pitch_deck%"] : [`%${fileId}%`];
    const like = (col: string) => `(${needles.map(() => `${col} LIKE ?`).join(" OR ")})`;
    const tpl = await query<any>(`SELECT attachments_json FROM message_templates WHERE workspace_id = ? AND ${like("attachments_json")}`, [workspaceId, ...needles]);
    const templates = tpl.filter((t: any) => { try { const v = JSON.parse(t.attachments_json); return Array.isArray(v) && v.some(hit); } catch { return false; } }).length;
    const camps = await query<any>(`SELECT follow_up_messages, email_follow_up_messages FROM campaigns WHERE workspace_id = ? AND (${like("follow_up_messages")} OR ${like("email_follow_up_messages")})`, [workspaceId, ...needles, ...needles]);
    let steps = 0;
    let deckMessages = 0;
    for (const c of camps) {
        steps += countRefs(c.follow_up_messages, hit) + countRefs(c.email_follow_up_messages, hit);
        if (isDeck) deckMessages += countRefs(c.follow_up_messages, deck) + countRefs(c.email_follow_up_messages, deck);
    }
    if (isDeck) deckMessages += tpl.filter((t: any) => { try { const v = JSON.parse(t.attachments_json); return Array.isArray(v) && v.some(deck); } catch { return false; } }).length;
    const outbox = await query<any>(`SELECT attachments_json FROM email_outbox WHERE workspace_id = ? AND status = 'queued' AND ${like("attachments_json")}`, [workspaceId, ...needles]);
    const queued = outbox.filter((o: any) => { try { const v = JSON.parse(o.attachments_json); return Array.isArray(v) && v.some(hit); } catch { return false; } }).length;
    return { templates, campaign_steps: steps, queued_emails: queued, is_pitch_deck: isDeck, deck_messages: deckMessages };
}

/** Reads the `file_attachments` of one step of a stored follow-up list (a JSON string or an array). */
export function stepAttachments(stepsRaw: unknown, index: number): unknown {
    let steps: unknown = stepsRaw;
    if (typeof steps === "string") {
        try {
            steps = JSON.parse(steps);
        } catch {
            return [];
        }
    }
    const step = Array.isArray(steps) ? (steps[index] as any) : null;
    return step && typeof step === "object" ? (step.file_attachments ?? []) : [];
}

/** Save-time rewrite of the `file_attachments` of every step of a follow-up list. Steps without attachments are returned as they are. */
export async function normalizeStepAttachments(workspaceId: string, steps: unknown, channel: AttachmentChannel): Promise<unknown> {
    if (!Array.isArray(steps)) return steps;
    const out: unknown[] = [];
    for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        if (!step || typeof step !== "object" || (step as any).file_attachments === undefined) {
            out.push(step);
            continue;
        }
        try {
            const clean = await validateAttachmentsForSave(workspaceId, (step as any).file_attachments, channel);
            const { file_attachments: _drop, ...rest } = step as any;
            out.push(clean.length ? { ...rest, file_attachments: clean } : rest);
        } catch (err) {
            if (err instanceof AttachmentError) throw new AttachmentError(err.code, `Follow-up ${i + 1}: ${err.message}`);
            throw err;
        }
    }
    return out;
}
