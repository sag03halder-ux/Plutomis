/**
 * outbound_message_log (migration 44): every message the platform sends itself.
 *
 * The chat webhook delivers messages the account sent as `message_received` too (the account owner typing in LinkedIn, and also
 * our own bot, follow-ups and InMails). To freeze the bot only for a person typing, every automated send is recorded here BEFORE the
 * provider call (the webhook can beat the send response) and completed with the provider message id afterwards. An own message the
 * webhook sees is "ours" when the provider id is in the log, or when the same lead got the same text from us in the last minutes.
 * Everything else is a human. Logging is best effort: a ledger failure never blocks or fails a send.
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";
import { OWN_MESSAGE_MATCH_MINUTES } from "./bot-constants.js";
import { recordInboxPreview } from "../inbox/inbox-preview.service.js";

export type OutboundOrigin = "bot" | "closing" | "followup" | "chat" | "inmail" | "email";

/** What the unified inbox needs to show a sent message as the chat's last one, kept until the send is confirmed or aborted. */
const pendingPreviews = new Map<string, { workspaceId: string; leadId: string | null; chatId: string | null; origin: OutboundOrigin; text: string }>();
const PENDING_PREVIEW_CAP = 5000;

export function textHash(text: string): string {
    const norm = String(text ?? "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
    return createHash("sha256").update(norm).digest("hex");
}

/** Records the intent to send. Returns the log id to pass to `confirmOutbound`, or null when logging failed. */
export async function registerOutbound(input: {
    workspaceId?: string | null;
    leadId?: string | null;
    accountRef?: string | null;
    chatId?: string | null;
    origin: OutboundOrigin;
    text: string;
}): Promise<string | null> {
    if (!input.workspaceId || !input.text) return null;
    try {
        const id = randomUUID();
        await execute(
            `INSERT INTO outbound_message_log (id, workspace_id, lead_id, account_ref, chat_id, origin, client_ref, text_hash, text_preview)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [id, input.workspaceId, input.leadId ?? null, input.accountRef ?? null, input.chatId ?? null, input.origin, id.slice(0, 8), textHash(input.text), String(input.text).slice(0, 500)],
        );
        if (input.origin !== "email") {
            if (pendingPreviews.size >= PENDING_PREVIEW_CAP) pendingPreviews.delete(pendingPreviews.keys().next().value as string);
            pendingPreviews.set(id, { workspaceId: input.workspaceId, leadId: input.leadId ?? null, chatId: input.chatId ?? null, origin: input.origin, text: input.text });
        }
        return id;
    } catch {
        return null;
    }
}

export async function confirmOutbound(id: string | null, providerMessageId: string | null | undefined, chatId?: string | null): Promise<void> {
    if (!id) return;
    try {
        // INSERT-time uniqueness on (workspace, provider id): a duplicate confirm is harmless
        await execute(`UPDATE outbound_message_log SET provider_message_id = COALESCE(?, provider_message_id), chat_id = COALESCE(?, chat_id) WHERE id = ?`, [
            providerMessageId ? String(providerMessageId) : null,
            chatId ?? null,
            id,
        ]);
        const pending = pendingPreviews.get(id);
        pendingPreviews.delete(id);
        const chat = chatId ?? pending?.chatId;
        if (pending && chat) {
            await recordInboxPreview({ workspaceId: pending.workspaceId, chatId: chat, leadId: pending.leadId, text: pending.text, from: pending.origin === "bot" ? "bot" : "us", messageId: providerMessageId ?? null });
        }
    } catch {
        /* best effort */
    }
}

/** The send failed: the intent row must not make a later human message look like automation. */
export async function abortOutbound(id: string | null): Promise<void> {
    if (!id) return;
    pendingPreviews.delete(id);
    try {
        await execute(`DELETE FROM outbound_message_log WHERE id = ? AND provider_message_id IS NULL`, [id]);
    } catch {
        /* best effort */
    }
}

/** Is this own message (seen on the webhook) one the platform sent? */
export async function isPlatformMessage(input: { workspaceId: string; providerMessageId?: string | null; leadIds: string[]; text: string }): Promise<boolean> {
    if (input.providerMessageId) {
        const byId = await queryOne(`SELECT id FROM outbound_message_log WHERE workspace_id = ? AND provider_message_id = ? LIMIT 1`, [input.workspaceId, String(input.providerMessageId)]);
        if (byId) return true;
    }
    if (input.leadIds.length > 0 && input.text) {
        const byText = await queryOne(
            `SELECT id FROM outbound_message_log
         WHERE workspace_id = ? AND lead_id IN (${input.leadIds.map(() => "?").join(",")}) AND text_hash = ?
           AND created_at > DATE_SUB(NOW(3), INTERVAL ${OWN_MESSAGE_MATCH_MINUTES} MINUTE) LIMIT 1`,
            [input.workspaceId, ...input.leadIds, textHash(input.text)],
        );
        if (byText) return true;
    }
    return false;
}

/** Last time the bot (reply or closing line) sent from this account, in seconds ago, or null. */
export async function secondsSinceLastBotSend(accountRef: string): Promise<number | null> {
    const row = (await queryOne(
        `SELECT TIMESTAMPDIFF(SECOND, MAX(created_at), NOW(3)) AS s FROM outbound_message_log WHERE account_ref = ? AND origin IN ('bot','closing')`,
        [accountRef],
    )) as { s: number | null } | null;
    return row?.s === null || row?.s === undefined ? null : Number(row.s);
}
