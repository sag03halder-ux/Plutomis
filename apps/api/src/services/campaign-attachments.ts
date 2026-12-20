/**
 * The attachments of a campaign's steps, checked at SAVE time by CampaignService (so the Campaigns API and Pluto get the same rules and the same 400
 * with `violations[]`).
 *
 *   - a LinkedIn follow-up and an email follow-up keep their references in the step field `file_attachments` (see lib/message-attachments.ts);
 *     every reference must be a live file of THIS workspace, of an allowed type, at most 3 per step, within the channel's size limit;
 *   - a LinkedIn CONNECTION NOTE cannot carry a file (Unipile's invitation call is a text note only): a non-empty `connection_note_attachments` is refused.
 *   - the step field is rewritten from the Files rows (name, type, size), so what is stored is what the server saw, not what the browser sent.
 */
import { AttachmentError, hasAttachments } from "../lib/message-attachments.js";
import { CampaignValidationError } from "../lib/campaign-config.js";
import { normalizeStepAttachments } from "./message-attachments.service.js";

const LISTS: { keys: string[]; channel: "linkedin" | "email"; label: string }[] = [
    { keys: ["followUpMessages", "follow_up_messages"], channel: "linkedin", label: "LinkedIn follow-up" },
    { keys: ["emailFollowUpMessages", "email_follow_up_messages"], channel: "email", label: "Email follow-up" },
];

export async function normalizeCampaignAttachments(workspaceId: string, payload: any): Promise<void> {
    if (!payload || typeof payload !== "object") return;
    const violations: { field: string; message: string; code: string }[] = [];
    for (const noteKey of ["connectionNoteAttachments", "connection_note_attachments"]) {
        if (hasAttachments(payload[noteKey])) {
            violations.push({ field: noteKey, code: "attachment_connection_note", message: "A LinkedIn connection note cannot carry a file. Attach files to a follow-up message instead." });
        }
    }
    for (const list of LISTS) {
        for (const key of list.keys) {
            if (payload[key] === undefined || payload[key] === null) continue;
            const wasString = typeof payload[key] === "string";
            let steps: unknown = payload[key];
            if (wasString) {
                try {
                    steps = JSON.parse(payload[key]);
                } catch {
                    continue;
                }
            }
            try {
                const normalized = await normalizeStepAttachments(workspaceId, steps, list.channel);
                payload[key] = wasString ? JSON.stringify(normalized) : normalized;
            } catch (err) {
                if (err instanceof AttachmentError) violations.push({ field: key, code: err.code, message: `${list.label}s: ${err.message}` });
                else throw err;
            }
        }
    }
    if (violations.length) throw new CampaignValidationError(violations);
}
