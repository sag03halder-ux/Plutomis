/**
 * The thread from Unipile, oldest first. `unipileFetch` returns parsed JSON and throws on a non-2xx status (the old code tested
 * `response.ok` on the parsed object, so the history was always empty). A failure throws here: replying without the thread is worse than
 * replying later. Lives in its own file so the draft queue and the AI reply handler share it without importing each other.
 */
import { unipileFetch } from "../../lib/unipile.js";
import { normaliseChatMessages, type ThreadMessage } from "../../lib/chat-history.js";
import { HISTORY_MAX_MESSAGES } from "./bot-constants.js";

export async function getChatThread(chatId: string, unipileAccountId: string, limit = HISTORY_MAX_MESSAGES): Promise<ThreadMessage[]> {
    const result = await unipileFetch(`/api/v1/chats/${encodeURIComponent(chatId)}/messages?account_id=${encodeURIComponent(unipileAccountId)}&limit=${limit}`, { method: "GET" });
    return normaliseChatMessages(result);
}
