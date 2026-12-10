/**
 * The only way the bot puts a message on LinkedIn: hourly slot of the account, the outbound ledger entry (so the webhook knows the message is
 * ours), then sendChatMessage (daily message cap claim with refund, chat id healing, campaign `messages_sent` metric, lead touch), in
 * reply-only mode (never opens a chat). Any failure gives the slots back.
 */
import { sendChatMessage } from "../send-chat-message.service.js";
import { claimAccountHour, hourlyCap, releaseAccountHour } from "./bot-limits.service.js";
import { abortOutbound, confirmOutbound, registerOutbound } from "./outbound-log.service.js";

export type BotSendResult =
    | { sent: true; messageId: string | null; chatId: string }
    | { sent: false; reason: "hourly_cap" | "daily_cap" | "send_failed"; error?: string };

export async function sendBotMessage(
    db: unknown,
    input: {
        workspaceId: string; leadId: string; account: { id: string; account_id?: string }; chatId: string; text: string; origin: "bot" | "closing";
        /** Autopilot: the bot's own hourly cap for this account; the lower of it and the registry cap applies */
        hourCap?: number | null;
    },
    log: any,
): Promise<BotSendResult> {
    const cap = input.hourCap && input.hourCap >= 1 ? Math.min(Math.trunc(input.hourCap), hourlyCap()) : hourlyCap();
    if (!(await claimAccountHour(input.account.id, cap))) return { sent: false, reason: "hourly_cap" };
    const logId = await registerOutbound({ workspaceId: input.workspaceId, leadId: input.leadId, accountRef: input.account.id, chatId: input.chatId, origin: input.origin, text: input.text });
    let result: any;
    try {
        result = await sendChatMessage(db, { chat_id: input.chatId, account_id: input.account.id, text: input.text, lead_id: input.leadId, reply_only: true, outbound_logged: true }, log, undefined);
    } catch (err: any) {
        await abortOutbound(logId);
        await releaseAccountHour(input.account.id);
        return { sent: false, reason: "send_failed", error: err?.message ?? String(err) };
    }
    if (!result?.success) {
        await abortOutbound(logId);
        await releaseAccountHour(input.account.id);
        if (result?.skipped) return { sent: false, reason: "daily_cap", error: result.error };
        return { sent: false, reason: "send_failed", error: result?.error ?? "send failed" };
    }
    await confirmOutbound(logId, result.message_id, result.chat_id ?? input.chatId);
    return { sent: true, messageId: result.message_id ?? null, chatId: result.chat_id ?? input.chatId };
}
