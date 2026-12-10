/**
 * The last message of a LinkedIn chat (migration 93, inbox_conversation_preview), so the unified inbox can show "what they said" in one
 * query instead of one provider call per row. Written where the platform already sees a message: the chat webhook (their reply, a person
 * typing in LinkedIn), the outbound ledger (bot, follow-up, inbox sends) and the inbox send route. Every write is best effort: a failure
 * is logged by the caller's wrapper and never blocks a webhook or a send. The text is data (first 500 characters), never an instruction.
 */
import { execute } from "@plutomis/db";
import { publish } from "../realtime.service.js";

export type PreviewFrom = "them" | "us" | "bot";

export const PREVIEW_MAX_CHARS = 500;

/** One line of at most 500 characters: control characters and runs of whitespace collapse to one space. */
export function previewText(value: unknown): string {
    return String(value ?? "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, PREVIEW_MAX_CHARS);
}

export const linkedInKey = (chatId: string) => `li:${chatId}`;

function toDate(at: unknown): Date {
    if (at instanceof Date && !Number.isNaN(at.getTime())) return at;
    if (typeof at === "number" && Number.isFinite(at)) return new Date(at < 1e12 ? at * 1000 : at);
    if (typeof at === "string" && at) {
        const t = Date.parse(at);
        if (!Number.isNaN(t)) return new Date(t);
    }
    return new Date();
}

/**
 * Stores the message as the chat's last one unless a newer one is already stored. In the UPDATE list MariaDB applies the assignments from
 * left to right and later ones see the new values, so `last_at` is assigned LAST: every other column decides on the old `last_at`.
 */
export async function recordInboxPreview(input: {
    workspaceId: string | null | undefined;
    chatId: string | null | undefined;
    leadId?: string | null;
    text: unknown;
    from: PreviewFrom;
    at?: unknown;
    messageId?: string | null;
    log?: any;
}): Promise<void> {
    if (!input.workspaceId || !input.chatId) return;
    try {
        const key = linkedInKey(String(input.chatId));
        const at = toDate(input.at);
        const text = previewText(input.text);
        await execute(
            `INSERT INTO inbox_conversation_preview (workspace_id, conversation_key, lead_id, last_text, last_at, last_from, last_message_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               lead_id = IF(VALUES(last_at) >= last_at, COALESCE(VALUES(lead_id), lead_id), lead_id),
               last_text = IF(VALUES(last_at) >= last_at, VALUES(last_text), last_text),
               last_from = IF(VALUES(last_at) >= last_at, VALUES(last_from), last_from),
               last_message_id = IF(VALUES(last_at) >= last_at, VALUES(last_message_id), last_message_id),
               last_at = GREATEST(last_at, VALUES(last_at))`,
            [input.workspaceId, key, input.leadId ?? null, text, at, input.from, input.messageId ? String(input.messageId).slice(0, 255) : null],
        );
        // a signal only ("refetch the inbox"), never a payload that drives the UI
        void publish(input.workspaceId, { type: "inbox.changed", conversation_key: key });
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message }, "[INBOX] preview not stored");
    }
}
