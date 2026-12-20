/**
 * The Message Library behind the message templates routes (migration 58): versions with restore, where a template is used, and what the
 * campaigns that use it have achieved. Every query is scoped by workspace_id; a template id that is not in the workspace is missing.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { matchingSteps, type CampaignStep } from "../lib/template-match.js";
import { AttachmentError, hasAttachments } from "../lib/message-attachments.js";
import { validateAttachmentsForSave } from "./message-attachments.service.js";

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? String(v) : null);

export interface VersionRow {
    id: string;
    version: number;
    name: string | null;
    type: string | null;
    subject: string | null;
    message: string;
    restored_from: number | null;
    created_by: string | null;
    created_by_name: string | null;
    created_at: string | null;
}

export async function templateInWorkspace(workspaceId: string, templateId: string) {
    return queryOne<any>("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [templateId, workspaceId]);
}

/** Appends a version holding `content` and makes it the template's current one. Returns the new version number. */
export async function appendVersion(
    workspaceId: string,
    templateId: string,
    content: { name: string | null; type: string | null; subject: string | null; message: string },
    userId: string | null,
    restoredFrom: number | null = null,
): Promise<number> {
    // The unique key (template_id, version) settles two saves at once: the loser retries with the next number.
    for (let attempt = 0; attempt < 3; attempt++) {
        const top = await queryOne<any>("SELECT COALESCE(MAX(version), 0) AS v FROM template_versions WHERE template_id = ? AND workspace_id = ?", [templateId, workspaceId]);
        const next = Number(top?.v ?? 0) + 1;
        try {
            await execute(
                `INSERT INTO template_versions (id, workspace_id, template_id, version, name, type, subject, message, restored_from, created_by, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [randomUUID(), workspaceId, templateId, next, content.name, content.type, content.subject, content.message, restoredFrom, userId, new Date()],
            );
            await execute("UPDATE message_templates SET current_version = ? WHERE id = ? AND workspace_id = ?", [next, templateId, workspaceId]);
            return next;
        } catch (err: any) {
            if (err?.code !== "ER_DUP_ENTRY" || attempt === 2) throw err;
        }
    }
    throw new Error("unreachable");
}

/** True when a save changes what a version holds (the name, type, subject or text). */
export function contentChanged(before: Record<string, any>, after: Record<string, any>): boolean {
    return (["name", "type", "subject", "message"] as const).some((k) => (before[k] ?? null) !== (after[k] ?? null));
}

export async function listVersions(workspaceId: string, templateId: string): Promise<VersionRow[]> {
    const rows = await query<any>(
        `SELECT v.*, u.name AS created_by_name FROM template_versions v LEFT JOIN \`user\` u ON u.id = v.created_by
         WHERE v.workspace_id = ? AND v.template_id = ? ORDER BY v.version DESC LIMIT 200`,
        [workspaceId, templateId],
    );
    return (rows ?? []).map((r: any) => ({
        id: r.id, version: Number(r.version), name: r.name ?? null, type: r.type ?? null, subject: r.subject ?? null, message: r.message ?? "",
        restored_from: r.restored_from === null || r.restored_from === undefined ? null : Number(r.restored_from), created_by: r.created_by ?? null, created_by_name: r.created_by_name ?? null, created_at: iso(r.created_at),
    }));
}

/** Writes an old version's content back as the template's text and records that as a new version. Null when the template or version is missing. */
export async function restoreVersion(workspaceId: string, templateId: string, version: number, userId: string | null) {
    const tpl = await templateInWorkspace(workspaceId, templateId);
    if (!tpl) return null;
    const old = await queryOne<any>("SELECT * FROM template_versions WHERE workspace_id = ? AND template_id = ? AND version = ? LIMIT 1", [workspaceId, templateId, version]);
    if (!old) return null;
    await execute("UPDATE message_templates SET name = ?, type = ?, subject = ?, message = ?, updated_at = ? WHERE id = ? AND workspace_id = ?", [old.name ?? tpl.name, old.type ?? tpl.type, old.subject ?? null, old.message, new Date(), templateId, workspaceId]);
    const next = await appendVersion(workspaceId, templateId, { name: old.name ?? tpl.name, type: old.type ?? tpl.type, subject: old.subject ?? null, message: old.message }, userId, version);
    return { version: next, template: await templateInWorkspace(workspaceId, templateId) };
}

/** Records that a campaign step was written from a template version (what the campaign editors call when a template is picked). */
export async function recordTemplateUsage(workspaceId: string, templateId: string, campaignId: string, stepKey: string, userId: string | null): Promise<boolean> {
    const tpl = await templateInWorkspace(workspaceId, templateId);
    const campaign = await queryOne<any>("SELECT id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1", [campaignId, workspaceId]);
    if (!tpl || !campaign) return false;
    await execute(
        `INSERT INTO template_usage (id, workspace_id, template_id, template_version, campaign_id, step_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE template_id = VALUES(template_id), template_version = VALUES(template_version), created_by = VALUES(created_by), created_at = VALUES(created_at)`,
        [randomUUID(), workspaceId, templateId, Number(tpl.current_version ?? 1), campaignId, stepKey.slice(0, 60), userId, new Date()],
    );
    return true;
}

export interface UsedIn {
    campaign_id: string;
    name: string;
    status: string;
    steps: string[];
    via: "recorded" | "text_match";
    sent: number;
    accepted: number;
    messages: number;
    replies: number;
}

export interface TemplatePerformance {
    template_id: string;
    current_version: number;
    used_in: UsedIn[];
    /** campaign-level totals of the campaigns above: they include every other message those campaigns send */
    totals: { campaigns: number; sent: number; accepted: number; messages: number; replies: number };
    scope: "campaign";
    per_send_tracking: false;
    note: string;
}

const num = (v: unknown) => Number(v ?? 0) || 0;

export async function templatePerformance(workspaceId: string, templateId: string): Promise<TemplatePerformance | null> {
    const tpl = await templateInWorkspace(workspaceId, templateId);
    if (!tpl) return null;
    const campaigns = await query<any>(
        `SELECT id, name, status, message_template, follow_up_messages, inmail_body, inmail_message, email_follow_up_messages,
                sent_count, accepted_count, messages_sent_count, replies_received_count
         FROM campaigns WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 1000`,
        [workspaceId],
    );
    const recorded = await query<any>("SELECT campaign_id, step_key FROM template_usage WHERE workspace_id = ? AND template_id = ?", [workspaceId, templateId]);
    const recordedByCampaign = new Map<string, string[]>();
    for (const r of recorded ?? []) recordedByCampaign.set(r.campaign_id, [...(recordedByCampaign.get(r.campaign_id) ?? []), r.step_key]);

    const used: UsedIn[] = [];
    for (const c of campaigns ?? []) {
        const rec = recordedByCampaign.get(c.id) ?? [];
        const matched: CampaignStep[] = matchingSteps(c, tpl.message ?? "");
        if (rec.length === 0 && matched.length === 0) continue;
        used.push({
            campaign_id: c.id, name: c.name ?? "Untitled campaign", status: c.status ?? "draft", steps: [...new Set([...rec, ...matched])],
            via: rec.length > 0 ? "recorded" : "text_match",
            sent: num(c.sent_count), accepted: num(c.accepted_count), messages: num(c.messages_sent_count), replies: num(c.replies_received_count),
        });
    }
    const totals = used.reduce((t, u) => ({ campaigns: t.campaigns + 1, sent: t.sent + u.sent, accepted: t.accepted + u.accepted, messages: t.messages + u.messages, replies: t.replies + u.replies }), { campaigns: 0, sent: 0, accepted: 0, messages: 0, replies: 0 });
    return {
        template_id: templateId,
        current_version: Number(tpl.current_version ?? 1),
        used_in: used,
        totals,
        scope: "campaign",
        per_send_tracking: false,
        note: "Campaigns copy a template's text and the send record does not store which template or version was sent, so these are the totals of the campaigns that use the text, not of this template alone.",
    };
}

// ---- create and update: the one code path of the Message Library routes and Pluto's template tools --------------------------------

export type TemplateInput = { name?: unknown; type?: unknown; subject?: unknown; message?: unknown; is_default?: unknown; usage_count?: unknown; attachments?: unknown };

/**
 * Attachments of a template (references to Files-service files). Email templates attach to email, follow-up kinds attach to a LinkedIn message.
 * A connection note and an InMail cannot carry a file (Unipile's invitation is a text note; our InMail sender is text only), so a template of those
 * types is refused when it has attachments. Throws AttachmentError (the route answers 400). Returns the JSON to store, or null for none.
 */
export async function templateAttachmentsJson(workspaceId: string, type: string, raw: unknown): Promise<string | null> {
    if (!hasAttachments(raw)) return null;
    if (type === "connection_request" || type === "inmail") throw new AttachmentError("attachment_connection_note", type === "inmail" ? "An InMail template cannot carry a file." : "A LinkedIn connection note cannot carry a file. Attach files to a follow-up template instead.");
    const refs = await validateAttachmentsForSave(workspaceId, raw, type === "email" ? "email" : "linkedin");
    return refs.length ? JSON.stringify(refs) : null;
}

/** Inserts a template (version 1 holds the text it was created with). `input.name` and `input.message` are required by the caller. */
export async function createMessageTemplate(workspaceId: string, userId: string | null, input: TemplateInput, log?: any) {
    const id = randomUUID();
    const now = new Date();
    const type = input.type !== undefined ? String(input.type) : "connection_request";
    const attachmentsJson = await templateAttachmentsJson(workspaceId, type, input.attachments);
    await execute(
        `INSERT INTO message_templates (id, workspace_id, name, type, subject, message, is_default, usage_count, attachments_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            id, workspaceId, String(input.name), type, input.subject !== undefined && input.subject !== null ? String(input.subject) : null,
            String(input.message), input.is_default !== undefined ? Boolean(input.is_default) : false, input.usage_count !== undefined ? Number(input.usage_count) || 0 : 0, attachmentsJson, now, now,
        ],
    );
    const item = await queryOne<any>("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    await appendVersion(workspaceId, id, { name: item.name, type: item.type, subject: item.subject ?? null, message: item.message }, userId).catch((err: any) => log?.warn?.({ err: err.message }, "[TEMPLATES] could not record version 1"));
    return item;
}

/** Updates the given fields; a save that changes the name, type, subject or text appends a version. Returns null when the template is not in the workspace. */
export async function updateMessageTemplate(workspaceId: string, userId: string | null, id: string, input: TemplateInput, log?: any) {
    const existing = await queryOne<any>("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    if (!existing) return null;
    const sets = ["updated_at = ?"];
    // A Date, not an ISO string: MariaDB rejects "2026-10-29T22:45:56.151Z" for a datetime column.
    const vals: any[] = [new Date()];
    // attachments are re-checked when they change AND when the type changes (a template with files cannot become a connection note)
    if (input.attachments !== undefined || (input.type !== undefined && hasAttachments(existing.attachments_json))) {
        const json = await templateAttachmentsJson(workspaceId, input.type !== undefined ? String(input.type) : String(existing.type ?? "connection_request"), input.attachments !== undefined ? input.attachments : existing.attachments_json);
        sets.push("attachments_json = ?"), vals.push(json);
    }
    if (input.name !== undefined) sets.push("name = ?"), vals.push(String(input.name));
    if (input.type !== undefined) sets.push("type = ?"), vals.push(String(input.type));
    // a missing subject keeps the stored one; null clears it
    if (input.subject !== undefined) sets.push("subject = ?"), vals.push(input.subject !== null ? String(input.subject) : null);
    if (input.message !== undefined) sets.push("message = ?"), vals.push(String(input.message));
    if (input.is_default !== undefined) sets.push("is_default = ?"), vals.push(Boolean(input.is_default));
    if (input.usage_count !== undefined) sets.push("usage_count = ?"), vals.push(Number(input.usage_count) || 0);
    vals.push(id, workspaceId);
    await execute(`UPDATE message_templates SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, vals);
    let item = await queryOne<any>("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    if (contentChanged(existing, item)) {
        await appendVersion(workspaceId, id, { name: item.name, type: item.type, subject: item.subject ?? null, message: item.message }, userId).catch((err: any) => log?.warn?.({ err: err.message }, "[TEMPLATES] could not record a version"));
        item = await queryOne<any>("SELECT * FROM message_templates WHERE id = ? AND workspace_id = ? LIMIT 1", [id, workspaceId]);
    }
    return { before: existing, after: item };
}
