/**
 * The AI reply for one inbound message (cron queue row or the manual route). Phase B0 made it safe:
 *  - per-lead lock (UNIQUE row, released on every exit);
 *  - one gate (kill switches, campaign, lead, suppression, human takeover, account, hours) before the model and again before the send;
 *  - the real thread (Unipile `items`, `is_sender`, oldest first, capped by tokens) in the prompt, never fabricated;
 *  - the lead's name, occupation and profile text only in a delimited untrusted data block, never in the system prompt;
 *  - an output filter (no links outside the allow list, no markdown, length cap, no prompt leak);
 *  - the send goes through sendChatMessage (daily cap claim) after an hourly slot, and counts a turn in the conversation window;
 *  - at the turn cap nothing is sent and the lead is marked for a human.
 * The model is told nothing it could use to act: it only writes the reply text.
 */
import { randomUUID } from "node:crypto";
import { OpenAI } from "@posthog/ai/openai";
import { posthogAI } from "../lib/posthog-ai-client.js";
import { execute, queryOne } from "@plutomis/db";
import { getSOPContext } from "./sop/rag.js";
import { resolveUnipileAccountId } from "./lib/unipile-account-resolver.js";
import { buildModelMessages, cleanThinkTags, filterBotOutput, type ChatTurn } from "../lib/bot-output.js";
import { extractUrls } from "../lib/bot-output.js";
import { capHistory, type ThreadMessage } from "../lib/chat-history.js";
import { HISTORY_MAX_MESSAGES, HISTORY_MAX_TOKENS } from "./bot/bot-constants.js";
import { getChatThread } from "./bot/chat-thread.js";
import { acquireLeadLock, coalesceOlderRows, hasNewerRow, releaseLeadLock } from "./bot/bot-queue.service.js";
import { evaluateBotGate } from "./bot/bot-gate.service.js";
import { freezeForHuman, getConversationState, markNeedsAttention, maxTurnsFor, recordBotTurn, turnsInWindow } from "./bot/conversation-state.service.js";
import { isPlatformMessage } from "./bot/outbound-log.service.js";
import { sendBotMessage } from "./bot/send-bot-reply.service.js";
import { notifyOwners } from "./bot/bot-notify.js";
import { runSuggestTurn } from "./bot/suggest-turn.service.js";
import { campaignBotRoute } from "./bot/campaign-bot-route.js";
import { reserveCredits, reportModelUsage, withUsageScope } from "./ai-credits/meter.js";

export { cleanThinkTags };

function wait(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export { getChatThread };

const GOAL_PROMPTS: Record<string, string> = {
    schedule_meeting: 'Eventually you want to schedule a call, but DO NOT push for it immediately. Build rapport first. Only suggest a call after 3-4 natural exchanges OR when they explicitly show strong interest. Even then, make it casual like "happy to jump on a quick call if helpful" not aggressive.',
    get_info: "Your goal is to understand their situation. Ask ONE question at a time. Let them talk. Don't interrogate.",
    qualify_lead: "Figure out if they're a fit, but through natural conversation. Ask about their current situation casually, not like a sales qualification checklist.",
    build_relationship: "Just have a normal conversation. Be helpful. Don't try to sell anything yet. If they ask questions, answer them. That's it.",
};

export type HandleAIInput = {
    leadId: string;
    campaignId: string;
    chatId: string;
    message?: any;
    accountId?: string;
    aiNodeSettings?: any;
    senderName?: string;
    senderFirstName?: string;
    senderOccupation?: string;
    workspaceId?: string | null;
    userId?: string | null;
    queueRowId?: string | null;
    kind?: "reply" | "closing_line";
    fixedText?: string | null;
    /** a person pressed the button (manual route): working hours and the stale checks do not apply */
    manual?: boolean;
};

export type HandleAIResult = {
    success: boolean;
    skipped?: boolean;
    /** not eligible yet (hours, caps, account state): the queue row goes back to pending */
    deferred?: boolean;
    deferSeconds?: number;
    /** transient failure: the queue row is retried with backoff */
    retry?: boolean;
    notFound?: boolean;
    reason?: string;
    error?: string;
    message?: string;
    exchangeCount?: number;
    needsAttention?: boolean;
    /** Suggest mode: the reply became a draft in the review queue, nothing was sent */
    drafted?: boolean;
    draftId?: string;
    /** Assist: a low-risk draft was sent by itself through the capped path (the queue row is finished as sent) */
    autoSent?: boolean;
};

async function mergeLegacyState(leadId: string, workspaceId: string, count: number, lastResponse: string) {
    const row = (await queryOne(`SELECT conversation_state FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [leadId, workspaceId])) as any;
    let old: Record<string, unknown> = {};
    try {
        old = row?.conversation_state ? JSON.parse(row.conversation_state) : {};
    } catch {
        old = {};
    }
    const next = { ...old, ai_exchange_count: count, last_ai_response: lastResponse.substring(0, 500), last_ai_response_at: new Date().toISOString() };
    await execute(`UPDATE leads SET conversation_state = ?, updated_at = NOW() WHERE id = ? AND workspace_id = ?`, [JSON.stringify(next), leadId, workspaceId]);
}

export async function handleAIConversation(_db: unknown, input: HandleAIInput, log: any): Promise<HandleAIResult> {
    const { leadId, campaignId, chatId, message, aiNodeSettings, senderName, senderFirstName, senderOccupation, userId } = input;
    const kind = input.kind ?? "reply";
    const manual = input.manual === true;

    const lead: any = await queryOne(`SELECT * FROM leads WHERE id = ? ${input.workspaceId ? "AND workspace_id = ?" : ""} LIMIT 1`, input.workspaceId ? [leadId, input.workspaceId] : [leadId]);
    if (!lead) return { success: false, notFound: true, error: "Lead or campaign not found" };
    const workspaceId: string = input.workspaceId ?? lead.workspace_id;
    const campaign: any = await queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId]);
    if (!campaign) return { success: false, notFound: true, error: "Lead or campaign not found" };
    if (!input.accountId) return { success: false, error: "Missing LinkedIn account ID" };

    const owner = randomUUID();
    if (!(await acquireLeadLock(workspaceId, leadId, owner))) {
        return { success: false, retry: true, reason: "Another AI response is being processed for this lead" };
    }
    try {
        return await runLocked({ lead, campaign, workspaceId, input, kind, manual, log, userId, senderName, senderFirstName, senderOccupation, aiNodeSettings, message, chatId });
    } finally {
        await releaseLeadLock(leadId, owner);
    }
}

async function runLocked(a: any): Promise<HandleAIResult> {
    const { lead, campaign, workspaceId, input, kind, manual, log, userId, aiNodeSettings, message, chatId } = a;
    const leadId = lead.id;

    // ---- gate (kill switches, campaign, lead, suppression, takeover, account, hours)
    const gate = await evaluateBotGate({ workspaceId, lead, campaign, accountId: input.accountId, manual, closingLine: kind === "closing_line" });
    if (!gate.ok) {
        return gate.kind === "defer" ? { success: false, deferred: true, deferSeconds: 600, reason: gate.reason } : { success: false, skipped: true, reason: gate.reason };
    }
    const account = gate.account;
    const unipileAccountId: string = account.account_id || (await resolveUnipileAccountId(account.id)).unipileAccountId;

    // ---- the one fixed polite line after a stop request: no model, no thread
    if (kind === "closing_line") {
        const text = String(input.fixedText ?? "").trim();
        if (!text) return { success: false, skipped: true, reason: "no_closing_text" };
        const sent = await sendBotMessage(_db(), { workspaceId, leadId, account, chatId, text, origin: "closing" }, log);
        if (sent.sent) return { success: true, message: text };
        if (sent.reason === "send_failed") return { success: false, retry: true, error: sent.error };
        return { success: false, deferred: true, deferSeconds: 900, reason: sent.reason };
    }

    // ---- every campaign runs the bot at its mode (campaign-bot-route.ts); only a legacy campaign (old switch on, no bot setup of its own)
    // falls through to the legacy reply below, unchanged
    if ((await campaignBotRoute(workspaceId, campaign, log)) === "bot") {
        return runSuggestTurn({
            lead, campaign, workspaceId, account, chatId, unipileAccountId, message: typeof message === "string" ? message : message?.content || message?.text || "",
            manual, userId, senderName: a.senderName, senderOccupation: a.senderOccupation, log, getThread: getChatThread,
        });
    }

    // ---- settings
    let aiSettings: any = {
        goal: campaign.ai_conversation_goal || "build_relationship",
        max_exchanges: campaign.ai_conversation_max_exchanges,
        system_instructions: campaign.ai_conversation_system_instructions || "",
        enable_rag: !!campaign.ai_conversation_sop_document_id,
        sop_document_ids: campaign.ai_conversation_sop_document_id ? [campaign.ai_conversation_sop_document_id] : [],
    };
    if (aiNodeSettings) aiSettings = { ...aiSettings, ...aiNodeSettings };

    // ---- turn cap per conversation window: at the cap nothing is sent and a person is told once
    const state = await getConversationState(workspaceId, leadId);
    const turns = turnsInWindow(state, lead.conversation_state);
    const maxTurns = maxTurnsFor(campaign, aiSettings.max_exchanges);
    if (turns >= maxTurns) {
        const first = await markNeedsAttention(workspaceId, leadId, "max_turns");
        if (first) {
            await notifyOwners(workspaceId, {
                type: "system_alert",
                title: `AI reply stopped for ${lead.name || "a lead"}`,
                body: `The AI sent ${turns} replies in this conversation, the most it is allowed to. A person should take over.`,
                entityType: "lead", entityId: leadId, actionUrl: "/leads", alsoUserIds: [campaign.user_id],
            }, log);
        }
        return { success: false, skipped: true, reason: `Maximum exchanges (${maxTurns}) reached`, exchangeCount: turns, needsAttention: true };
    }

    const groqApiKey = process.env.GROQ_API_KEY;
    if (!groqApiKey) return { success: false, error: "GROQ_API_KEY is not set" };

    // ---- the thread
    let thread: ThreadMessage[];
    try {
        thread = await getChatThread(chatId, unipileAccountId);
    } catch (err: any) {
        log.warn({ err: err?.message, leadId }, "[AI_REPLY] could not read the chat thread");
        return { success: false, retry: true, error: `Could not read the chat thread: ${err?.message ?? err}` };
    }
    const last = thread[thread.length - 1];
    if (!manual && last && last.from === "us") {
        // we already spoke last. If it was not automation, a person typed: freeze the bot (the webhook may have missed it).
        const ours = await isPlatformMessage({ workspaceId, providerMessageId: last.id, leadIds: [leadId], text: last.text });
        if (!ours) {
            await freezeForHuman(workspaceId, leadId, chatId);
            return { success: false, skipped: true, reason: "human_active" };
        }
        return { success: false, skipped: true, reason: "already_answered" };
    }

    const messageContent: string = typeof message === "string" ? message : message?.content || message?.text || "";
    const history: ChatTurn[] = capHistory(thread, { maxMessages: HISTORY_MAX_MESSAGES, maxTokens: HISTORY_MAX_TOKENS });
    // the queued message is normally the thread's newest; add it only when the provider has not listed it yet
    const lastUser = [...history].reverse().find((t) => t.role === "user");
    if (messageContent && !(history.length > 0 && history[history.length - 1].role === "user" && lastUser?.content.trim() === messageContent.trim())) {
        history.push({ role: "user", content: messageContent });
    }
    if (history.length === 0 || history[history.length - 1].role !== "user") {
        return { success: false, skipped: true, reason: "no_message_to_answer" };
    }

    // ---- knowledge
    let ragContext: string | null = null;
    if (aiSettings.enable_rag && aiSettings.sop_document_ids?.length > 0) {
        ragContext = await getSOPContext(history.slice(0, -1).map((m) => ({ content: m.content })), history[history.length - 1].content, aiSettings.sop_document_ids, log, null, campaign.id, workspaceId);
    }
    const goalPrompt = GOAL_PROMPTS[aiSettings.goal] || GOAL_PROMPTS.build_relationship;
    const systemInstructions: string = aiSettings.system_instructions || "";
    const modelMessages = buildModelMessages({
        goalPrompt, instructions: systemInstructions, ragContext,
        lead: {
            name: a.senderName || lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim(),
            firstName: a.senderFirstName || lead.first_name,
            occupation: a.senderOccupation || lead.occupation,
            headline: lead.headline,
            company: lead.current_company,
        },
        thread: history,
    });

    // ---- AI credits (off unless switched on): one reply is one charge. With none left in enforce mode nothing is written or sent and a person is told once,
    // the same way the turn cap does it. The charge is given back when the model call fails.
    const credit = await reserveCredits({ workspaceId, userId, action: "bot.reply", idempotencyKey: `bot:${leadId}:${history[history.length - 1]?.content?.length ?? 0}:${thread[thread.length - 1]?.id ?? thread.length}${manual ? `:manual:${randomUUID()}` : ""}`, entity: { type: "lead", id: leadId } }, { log });
    if (credit.blocked) {
        const first = await markNeedsAttention(workspaceId, leadId, "credits_exhausted");
        if (first) {
            await notifyOwners(workspaceId, {
                type: "system_alert",
                title: `AI reply not sent to ${lead.name || "a lead"}`,
                body: "Your workspace has used its AI credits, so the AI did not reply. A person should answer, or an owner can add credits in Settings.",
                entityType: "lead", entityId: leadId, actionUrl: "/leads", alsoUserIds: [campaign.user_id],
            }, log);
        }
        return { success: false, skipped: true, reason: "ai_credits_exhausted", needsAttention: true };
    }

    // ---- model
    const groq = new OpenAI({ apiKey: groqApiKey, baseURL: "https://api.groq.com/openai/v1", posthog: posthogAI });
    const aiTraceId = randomUUID();
    const call = (messages: any[], temperature: number) => withUsageScope(credit, { workspaceId, action: "bot.reply" }, async () => {
        const completion: any = await groq.chat.completions.create({
            messages,
            model: "openai/gpt-oss-120b",
            max_tokens: 500,
            temperature,
            reasoning_effort: "low",
            posthogDistinctId: userId ?? undefined,
            posthogTraceId: aiTraceId,
            posthogProperties: { $ai_session_id: chatId, $ai_provider: "groq" },
        } as any);
        reportModelUsage({ provider: "groq", model: "openai/gpt-oss-120b", tokensIn: Number(completion?.usage?.prompt_tokens ?? 0), tokensOut: Number(completion?.usage?.completion_tokens ?? 0) });
        return completion.choices?.[0]?.message?.content || "";
    });
    let aiResponse = "";
    for (let attempt = 0; attempt <= 3; attempt++) {
        try {
            aiResponse = await call(modelMessages, 0.7);
            if (aiResponse) break;
        } catch (error: any) {
            log.warn({ attempt: attempt + 1, error: error.message }, "Groq API attempt failed");
            if ((error.message?.includes("429") || error.message?.includes("Rate limit")) && attempt < 3) {
                await wait(2000 * Math.pow(2, attempt));
                continue;
            }
            await credit.refund("The reply was not produced");
            return { success: false, retry: true, error: `Model call failed: ${error.message}` };
        }
    }
    let cleaned = cleanThinkTags(aiResponse);
    if (cleaned.length < 5) {
        try {
            const retryMessages = [
                { ...modelMessages[0], content: `${modelMessages[0].content}\n\nAlways end with the actual message that will be sent to the lead. Make sure it is clear and complete.` },
                ...modelMessages.slice(1),
            ];
            cleaned = cleanThinkTags(await call(retryMessages, 0.8));
        } catch (retryError: any) {
            log.warn({ error: retryError.message }, "Retry failed");
        }
    }

    // ---- output filter
    const allowedUrls = [...extractUrls(`${systemInstructions}\n${ragContext ?? ""}`)];
    const bookingUrl = campaign.booking_url || campaign.booking_link;
    if (bookingUrl) allowedUrls.push(String(bookingUrl));
    const verdict = filterBotOutput(cleaned, { allowedUrls, protectedText: [systemInstructions] });
    if (!verdict.ok) {
        if (verdict.reason === "empty") return { success: false, retry: true, error: "AI response too short or empty after cleaning" };
        const first = await markNeedsAttention(workspaceId, leadId, `output_blocked_${verdict.reason}`);
        if (first) {
            await notifyOwners(workspaceId, {
                type: "system_alert",
                title: `AI reply held back for ${lead.name || "a lead"}`,
                body: verdict.reason === "url_not_allowed" ? "The draft contained a link that is not in your instructions, so nothing was sent." : "The draft was held back by a safety check, so nothing was sent.",
                entityType: "lead", entityId: leadId, actionUrl: "/leads", alsoUserIds: [campaign.user_id],
            }, log);
        }
        return { success: false, skipped: true, reason: `output_blocked:${verdict.reason}`, needsAttention: true };
    }
    const text = verdict.text;

    // ---- stale check right before the send
    if (!manual && input.queueRowId && (await hasNewerRow(leadId, input.queueRowId))) {
        return { success: false, skipped: true, reason: "superseded_by_newer_message" };
    }
    const regate = await evaluateBotGate({ workspaceId, lead: (await queryOne(`SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [leadId, workspaceId])) ?? lead, campaign, accountId: input.accountId, manual: true });
    if (!regate.ok) return regate.kind === "defer" ? { success: false, deferred: true, deferSeconds: 600, reason: regate.reason } : { success: false, skipped: true, reason: regate.reason };

    // ---- send through the safe path
    const sent = await sendBotMessage(_db(), { workspaceId, leadId, account, chatId, text, origin: "bot" }, log);
    if (!sent.sent) {
        if (sent.reason === "send_failed") return { success: false, retry: true, error: sent.error ?? "Failed to send AI response" };
        return { success: false, deferred: true, deferSeconds: sent.reason === "hourly_cap" ? 900 : 1800, reason: sent.reason };
    }

    // ---- bookkeeping
    const seed = state ? 0 : turns;
    await recordBotTurn(workspaceId, leadId, chatId, seed);
    const newCount = turns + 1;
    try {
        await mergeLegacyState(leadId, workspaceId, newCount, text);
    } catch (err: any) {
        log.warn({ err: err?.message }, "[AI_REPLY] legacy conversation_state not updated");
    }
    if (input.queueRowId) await coalesceOlderRows(leadId, input.queueRowId);
    log.info({ leadId, campaignId: campaign.id, chatId, exchangeCount: newCount }, "AI conversation response sent");
    return { success: true, message: text, exchangeCount: newCount };
}

// the services take a db handle for historical reasons; none of them use it
function _db(): unknown {
    return null;
}
