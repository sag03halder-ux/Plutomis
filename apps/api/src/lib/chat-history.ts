/**
 * Turns a Unipile "list chat messages" result into the thread the model reads (phase B0).
 *
 * Unipile answers `GET /api/v1/chats/:id/messages` with `{ items: [...], cursor }`, newest first. Each item carries `id`,
 * `text`, `timestamp`, `is_sender` (1/0 or true/false: sent by the connected account), and sometimes `attachments`,
 * `is_event`, `deleted`, `hidden`. There is no `direction` field (the old code read one, so every message looked
 * like an assistant turn). The Inbox page uses `is_sender`, and so do we, with `direction` accepted as a fallback for payloads that
 * carry it ("outbound"/"inbound").
 *
 * `unipileFetch` returns parsed JSON and throws on a non-2xx status; the old code tested `response.ok` on that parsed object, which is
 * always undefined, so the history was always empty.
 */

export type ThreadMessage = {
    id: string | null;
    /** "lead" wrote it, or "us" (the connected account: bot, automation or a human) */
    from: "lead" | "us";
    text: string;
    at: number | null;
    /** the message had attachments but no text (voice note, image, file) */
    attachmentOnly: boolean;
};

function truthy(v: unknown): boolean {
    return v === true || v === 1 || v === "1" || v === "true";
}

function toMillis(v: unknown): number | null {
    if (typeof v === "number" && Number.isFinite(v)) return v < 1e12 ? v * 1000 : v;
    if (typeof v === "string" && v) {
        const t = Date.parse(v);
        return Number.isNaN(t) ? null : t;
    }
    return null;
}

/** items (any order) -> messages oldest first; events, deleted and hidden items dropped */
export function normaliseChatMessages(result: unknown): ThreadMessage[] {
    const items: any[] = Array.isArray((result as any)?.items) ? (result as any).items : Array.isArray(result) ? (result as any) : [];
    const out: ThreadMessage[] = [];
    items.forEach((item, index) => {
        if (!item || typeof item !== "object") return;
        if (truthy(item.is_event) || truthy(item.deleted) || truthy(item.hidden)) return;
        const text = typeof item.text === "string" ? item.text : typeof item.content === "string" ? item.content : "";
        const attachments = Array.isArray(item.attachments) ? item.attachments.length : 0;
        let from: "lead" | "us";
        if (item.is_sender !== undefined && item.is_sender !== null) from = truthy(item.is_sender) ? "us" : "lead";
        else if (typeof item.direction === "string") from = /^out/i.test(item.direction) ? "us" : "lead";
        else from = "lead";
        const trimmed = text.trim();
        if (!trimmed && attachments === 0) return;
        out.push({
            id: item.id != null ? String(item.id) : item.provider_id != null ? String(item.provider_id) : null,
            from,
            text: trimmed,
            at: toMillis(item.timestamp ?? item.created_at ?? item.date),
            attachmentOnly: !trimmed && attachments > 0,
        });
        // keep the original index as a tie breaker below
        (out[out.length - 1] as any)._i = index;
    });
    // Unipile answers newest first. Sort by time when every message has one, else reverse the arrival order.
    const timed = out.every((m) => m.at !== null);
    out.sort((a: any, b: any) => (timed && a.at !== b.at ? a.at - b.at : b._i - a._i));
    for (const m of out) delete (m as any)._i;
    return out;
}

/** a rough token count: about four characters per token, never below one per message */
export function estimateTokens(text: string): number {
    return Math.max(1, Math.ceil(String(text ?? "").length / 4));
}

/**
 * The last `maxMessages` messages that fit in `maxTokens`, oldest first. The newest message is always kept (trimmed if it alone is too long).
 * Attachment-only messages become a short marker so the model knows something was sent.
 */
export function capHistory(messages: ThreadMessage[], opts: { maxMessages?: number; maxTokens?: number } = {}): { role: "user" | "assistant"; content: string }[] {
    const maxMessages = opts.maxMessages ?? 20;
    const maxTokens = opts.maxTokens ?? 1500;
    const recent = messages.slice(-maxMessages);
    const turns = recent.map((m) => ({
        role: (m.from === "lead" ? "user" : "assistant") as "user" | "assistant",
        content: m.text || "[the lead sent an attachment, voice note or non-text item]",
    }));
    const kept: typeof turns = [];
    let used = 0;
    for (let i = turns.length - 1; i >= 0; i--) {
        let t = turns[i]!;
        let cost = estimateTokens(t.content);
        if (kept.length === 0 && cost > maxTokens) {
            t = { ...t, content: t.content.slice(0, maxTokens * 4) };
            cost = maxTokens;
        }
        if (used + cost > maxTokens) break;
        used += cost;
        kept.unshift(t);
    }
    return kept;
}
