/**
 * AI helpers of the EMAIL inbox: three reply suggestions, one longer reply ("Write reply with AI") and a thread summary. All three are DRAFTS marked as
 * AI. This file imports no send function on purpose: nothing here sends, queues or stores a message (the person edits the text in the reply box and
 * presses Send themselves).
 *
 *   suggestEmailReplies   three short drafts            credits: inbox.email_suggest
 *   writeEmailReply       one longer draft, optional instruction ("decline politely")      credits: inbox.email_reply
 *   getEmailSummary       who wants what, promised, open questions, next step; cached per last message in inbox_conversation_summary under the key
 *                         `em:<thread id>` (a LinkedIn chat is `li:<chat id>`, so the two can never collide)      credits: inbox.ai_suggest, none on a cache hit
 *
 * What the model reads: the thread of the caller's visible mailbox only (workspace id and thread id in every query, quoted history trimmed), the
 * linked lead when there is one, the sender's name, the Business Profile (voice, offer, red lines) and the SOP documents tagged for replies. The thread
 * is untrusted data (lib/email-ai.ts). A draft is shown only when it passes the output filter and the red lines; a generation that fails or is blocked is
 * refunded (withCredits) and the person gets a clear message.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { extractUrls } from "../../../lib/bot-output.js";
import {
    FAILURE_TEXT, INSTRUCTION_MAX_CHARS, REPLY_MAX_CHARS, SOP_MAX_DOCS, SUGGESTION_COUNT, SUGGESTION_MAX_CHARS, allowedLinks, buildReplyMessages, buildSuggestMessages, buildSummaryMessages,
    cleanEmailText, extractJson, gateDraft, replySubject, threadDataBlock, threadLines, type DraftFailure, type EmailAiContext, type EmailDoc, type ThreadLine,
} from "../../../lib/email-ai.js";
import { sanitiseUntrusted } from "../../../lib/bot-output.js";
import type { LeadData } from "../../../lib/bot-output.js";
import { z } from "zod";
import { isCreditsExhausted, EXHAUSTED_MESSAGE, withCredits } from "../../ai-credits/meter.js";
import { passagesForJob } from "../../docs-brain/chunks.service.js";
import { loadBusiness } from "../../follow-ups/sop-follow-up.service.js";
import { LlmError } from "../../bot/llm.js";
import { recordUsage } from "../../bot/autonomy/budget.service.js";
import { EmailInboxError, forbidden, invalid, notFound, visibleThread, type EmailCtx } from "./access.js";
import { aiError, checkSuggestRate, defaultAiDeps, guardBudget, MIN_MESSAGES_FOR_SUMMARY, type AiDeps, type SummaryResult } from "../inbox-ai.service.js";
import type { LeadFacts } from "../../../lib/sop-follow-up.js";

const SUMMARY_ACTION = "inbox.ai_suggest";
export const ACTIONS = { suggest: "inbox.email_suggest", reply: "inbox.email_reply", summary: SUMMARY_ACTION } as const;
const MAX_ATTEMPTS = 2;

type Loaded = {
    thread: any;
    lines: ThreadLine[];
    lastMessageId: string;
    messageCount: number;
    otherName: string;
    participants: string[];
    ourTexts: string[];
    lead: LeadData | null;
    leadFacts: LeadFacts;
};

const emptyLead = (): LeadFacts => ({ name: "", first_name: "", headline: "", occupation: "", company: "", location: "", industry: "", time_at_company: "", experience: [], skills: [], education: [], about: "", posts: [] });

// ------------------------------------------------------------------------------------------------------------------ loading

/** The thread, its newest messages and its linked lead. Every query carries the workspace id and the thread id: no other thread's text can come in. */
export async function loadEmailThread(ctx: EmailCtx, threadId: string): Promise<Loaded> {
    const thread = await visibleThread(ctx, threadId);
    if (!thread) throw notFound("Thread");
    const rows = (await query(
        `SELECT id, direction, from_name, from_address, to_json, body_text, snippet, sent_at FROM email_messages WHERE workspace_id = ? AND thread_id = ? ORDER BY sent_at DESC, id DESC LIMIT 12`,
        [ctx.workspaceId, threadId],
    )) as any[];
    const asc = [...rows].reverse();
    const inbound = asc.filter((m) => m.direction === "in");
    const other = [...inbound].reverse()[0];
    const addresses = new Set<string>();
    for (const m of asc) {
        if (m.from_address) addresses.add(String(m.from_address));
        try {
            for (const a of JSON.parse(m.to_json ?? "[]")) if (a?.address) addresses.add(String(a.address));
        } catch {
            /* a damaged recipient list adds nothing */
        }
    }
    let lead: LeadData | null = null;
    let leadFacts = emptyLead();
    if (thread.lead_id) {
        const l = (await queryOne(`SELECT name, first_name, headline, occupation, current_company, industry, location FROM leads WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, thread.lead_id])) as any;
        if (l) {
            lead = { name: l.name, firstName: l.first_name, occupation: l.occupation, headline: l.headline, company: l.current_company, industry: l.industry };
            leadFacts = { ...emptyLead(), name: String(l.name ?? ""), first_name: String(l.first_name ?? ""), headline: String(l.headline ?? ""), occupation: String(l.occupation ?? ""), company: String(l.current_company ?? ""), industry: String(l.industry ?? ""), location: String(l.location ?? "") };
        }
    }
    const lines = threadLines(asc);
    return {
        thread,
        lines,
        lastMessageId: String(rows[0]?.id ?? "none"),
        messageCount: Number(thread.message_count ?? asc.length),
        otherName: String(other?.from_name || other?.from_address || ""),
        participants: [...addresses],
        ourTexts: asc.filter((m) => m.direction === "out").map((m) => String(m.body_text || "")),
        lead,
        leadFacts,
    };
}

async function senderOf(ctx: EmailCtx, thread: any): Promise<{ name: string; email: string }> {
    let name = "";
    try {
        const p = (await queryOne(`SELECT full_name FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [ctx.userId])) as any;
        name = String(p?.full_name ?? "").trim();
    } catch {
        name = "";
    }
    return { name, email: String(thread.account_address ?? "") };
}

async function loadDocs(workspaceId: string): Promise<EmailDoc[]> {
    try {
        // the docs a person tagged "outreach replies" (the same tag the LinkedIn reply bot reads); hidden, archived and deleted docs never come back
        const passages = (await passagesForJob(workspaceId, "outreach_replies", null, SOP_MAX_DOCS)).filter((d) => d.chunks.length > 0);
        return passages.map((d) => ({ title: d.title, shareable: d.knowledge_visibility === "shareable", text: d.chunks.map((c) => (c.heading_path ? `${c.heading_path}\n${c.text}` : c.text)).join("\n\n") }));
    } catch {
        return []; // the SOP is an addition: a read error means "no documents", never a failure of the helper
    }
}

async function loadAiContext(ctx: EmailCtx, loaded: Loaded): Promise<EmailAiContext> {
    const sender = await senderOf(ctx, loaded.thread);
    const [biz, docs] = await Promise.all([loadBusiness(ctx.workspaceId, ctx.userId, loaded.leadFacts), loadDocs(ctx.workspaceId)]);
    return { senderName: sender.name, senderEmail: sender.email, business: biz.business, docs, redLines: { words: biz.redWords, claims: biz.redClaims, topics: biz.redTopics } };
}

// ------------------------------------------------------------------------------------------------------------------ running a generation

const modelError = () => aiError(503, "model_output", "The AI answer could not be read, try again. Nothing was charged.");
const blockedError = (reasons: DraftFailure[]) =>
    aiError(422, "draft_blocked", `The AI could not write a draft that follows your rules (${[...new Set(reasons)].map((r) => FAILURE_TEXT[r]).join("; ")}). Nothing was charged. Try again, or write the reply yourself.`);

/** Charge once (a deliberate click is a new run), run `fn`, refund when it throws. A blocked charge becomes the usual "no credits" message. */
async function metered<T>(ctx: EmailCtx, action: string, entityId: string, fn: () => Promise<T>): Promise<T> {
    try {
        return await withCredits(
            { workspaceId: ctx.workspaceId, userId: ctx.userId, action, idempotencyKey: `email-ai:${action}:${randomUUID()}`, entity: { type: "email_thread", id: entityId } },
            fn,
            { log: ctx.log },
        );
    } catch (err) {
        if (isCreditsExhausted(err)) throw aiError(402, "ai_credits_exhausted", EXHAUSTED_MESSAGE);
        if (err instanceof EmailInboxError) throw err;
        if (err instanceof LlmError) throw aiError(503, "ai_unavailable", "The AI helper is not available right now. Nothing was charged.");
        throw err;
    }
}

async function ask(ctx: EmailCtx, deps: AiDeps, messages: any[], maxTokens: number, temperature: number) {
    const out = await deps.llm({ role: "writer", messages, temperature, maxTokens, userId: ctx.userId, jsonMode: true });
    try {
        await recordUsage(ctx.workspaceId, { calls: 1, tokensIn: out.tokensIn, tokensOut: out.tokensOut });
    } catch {
        /* usage accounting never fails the helper */
    }
    return out;
}

function gateOptions(loaded: Loaded, ai: EmailAiContext, maxChars: number) {
    const trusted = [...ai.docs.map((d) => d.text), ...(ai.business ? [ai.business.what_we_do, ai.business.what_we_sell, ai.business.offer_summary, ai.business.how_we_sell, ...ai.business.proof_points] : [])];
    return {
        allowedUrls: allowedLinks(extractUrls, trusted, [...loaded.participants, ai.senderEmail], loaded.ourTexts),
        red: ai.redLines,
        // a long verbatim piece of an INTERNAL document in a draft is a leak
        protectedText: ai.docs.filter((d) => !d.shareable).map((d) => d.text),
        maxChars,
    };
}

async function requireGeneration(ctx: EmailCtx, threadId: string): Promise<Loaded> {
    if (ctx.role === "viewer") throw forbidden("Your role can read this mailbox but not draft replies");
    const loaded = await loadEmailThread(ctx, threadId);
    if (loaded.lines.length === 0) throw invalid("id", "There is nothing to reply to yet");
    checkSuggestRate(ctx.userId);
    await guardBudget(ctx);
    return loaded;
}

// ------------------------------------------------------------------------------------------------------------------ suggestions

const suggestionsSchema = z.object({ suggestions: z.array(z.object({ label: z.string().max(60).optional(), text: z.string().min(1).max(4000) })).min(1).max(6) });

export type EmailSuggestionsResult = { ai: true; sent: false; subject: string; suggestions: { id: string; label: string; text: string }[]; dropped: number };

export async function suggestEmailReplies(ctx: EmailCtx, threadId: string, deps: AiDeps = defaultAiDeps): Promise<EmailSuggestionsResult> {
    const loaded = await requireGeneration(ctx, threadId);
    return metered(ctx, ACTIONS.suggest, threadId, async () => {
        const ai = await loadAiContext(ctx, loaded);
        const data = threadDataBlock({ subject: loaded.thread.subject ?? "", otherName: loaded.otherName, lines: loaded.lines, lead: loaded.lead });
        const opts = gateOptions(loaded, ai, SUGGESTION_MAX_CHARS);
        const failures: DraftFailure[] = [];
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const correction = attempt === 0 ? null : [...new Set(failures)].map((r) => FAILURE_TEXT[r]);
            const out = await ask(ctx, deps, buildSuggestMessages(ai, data, correction), 900, 0.5);
            const parsed = suggestionsSchema.safeParse(extractJson(out.text));
            if (!parsed.success) {
                if (attempt === MAX_ATTEMPTS - 1) throw modelError();
                continue;
            }
            const kept: { label: string; text: string }[] = [];
            let dropped = 0;
            for (const s of parsed.data.suggestions.slice(0, SUGGESTION_COUNT)) {
                const v = gateDraft(s.text, opts);
                if (v.ok) kept.push({ label: sanitiseUntrusted(s.label || "", 40), text: v.text });
                else {
                    dropped++;
                    failures.push(v.reason);
                }
            }
            if (kept.length > 0) {
                return {
                    ai: true as const,
                    sent: false as const,
                    subject: replySubject(loaded.thread.subject),
                    suggestions: kept.map((k, i) => ({ id: `s${i + 1}`, label: k.label || ["Short", "Warm", "Direct"][i] || "Option", text: k.text })),
                    dropped,
                };
            }
        }
        throw blockedError(failures);
    });
}

// ------------------------------------------------------------------------------------------------------------------ one longer reply

const replySchema = z.object({ reply: z.string().min(1).max(8000) });

export type EmailReplyResult = { ai: true; sent: false; subject: string; draft: { text: string }; instruction: string };

export async function writeEmailReply(ctx: EmailCtx, threadId: string, input: { instruction?: string | null } = {}, deps: AiDeps = defaultAiDeps): Promise<EmailReplyResult> {
    const instruction = cleanEmailText(input.instruction ?? "", INSTRUCTION_MAX_CHARS).replace(/\s+/g, " ").trim();
    const loaded = await requireGeneration(ctx, threadId);
    return metered(ctx, ACTIONS.reply, threadId, async () => {
        const ai = await loadAiContext(ctx, loaded);
        const data = threadDataBlock({ subject: loaded.thread.subject ?? "", otherName: loaded.otherName, lines: loaded.lines, lead: loaded.lead });
        const opts = gateOptions(loaded, ai, REPLY_MAX_CHARS);
        const failures: DraftFailure[] = [];
        for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
            const correction = attempt === 0 ? null : [...new Set(failures)].map((r) => FAILURE_TEXT[r]);
            const out = await ask(ctx, deps, buildReplyMessages(ai, data, instruction, correction), 900, 0.6);
            const parsed = replySchema.safeParse(extractJson(out.text));
            if (!parsed.success) {
                if (attempt === MAX_ATTEMPTS - 1) throw modelError();
                continue;
            }
            const v = gateDraft(parsed.data.reply, opts);
            if (v.ok) return { ai: true as const, sent: false as const, subject: replySubject(loaded.thread.subject), draft: { text: v.text }, instruction };
            failures.push(v.reason);
        }
        throw blockedError(failures);
    });
}

// ------------------------------------------------------------------------------------------------------------------ summary

const emailSummarySchema = z.object({
    wants: z.string().max(600).default(""),
    promised: z.string().max(600).default(""),
    open_questions: z.array(z.string().max(300)).max(5).default([]),
    next_step: z.string().max(400).default(""),
});

export const summaryKey = (threadId: string) => `em:${threadId}`;

/** The cached summary for the thread's newest message, or null. A row written before `next_step` existed is regenerated. */
async function cachedSummary(ctx: EmailCtx, key: string, lastMessageId: string) {
    const hit = (await queryOne(`SELECT last_message_id, summary_json, created_at FROM inbox_conversation_summary WHERE workspace_id = ? AND conversation_key = ? LIMIT 1`, [ctx.workspaceId, key])) as any;
    if (!hit || String(hit.last_message_id) !== lastMessageId) return null;
    try {
        const raw = JSON.parse(hit.summary_json);
        if (typeof raw?.next_step !== "string") return null;
        return { summary: emailSummarySchema.parse(raw), at: new Date(hit.created_at).toISOString() };
    } catch {
        return null;
    }
}

export async function getEmailSummary(ctx: EmailCtx, threadId: string, deps: AiDeps = defaultAiDeps): Promise<SummaryResult & { summary: any }> {
    const loaded = await loadEmailThread(ctx, threadId); // 404 for a thread the caller cannot open
    const key = summaryKey(threadId);
    const base = { ai: true as const, last_message_id: loaded.lastMessageId };
    if (loaded.lines.length < MIN_MESSAGES_FOR_SUMMARY) return { ...base, eligible: false, cached: false, summary: null, generated_at: null };
    const hit = await cachedSummary(ctx, key, loaded.lastMessageId);
    if (hit) return { ...base, eligible: true, cached: true, summary: hit.summary, generated_at: hit.at };
    // a viewer reads summaries that exist but never makes the model write one
    if (ctx.role === "viewer") return { ...base, eligible: false, cached: false, summary: null, generated_at: null };
    await guardBudget(ctx);
    const data = threadDataBlock({ subject: loaded.thread.subject ?? "", otherName: loaded.otherName, lines: loaded.lines, lead: loaded.lead });
    const summary = await metered(ctx, ACTIONS.summary, threadId, async () => {
        const out = await ask(ctx, deps, buildSummaryMessages(data), 500, 0.2);
        const parsed = emailSummarySchema.safeParse(extractJson(out.text));
        if (!parsed.success) throw modelError();
        const clean = (t: string) => sanitiseUntrusted(t, 600).replace(/[–—]/g, ",");
        return { wants: clean(parsed.data.wants), promised: clean(parsed.data.promised), open_questions: parsed.data.open_questions.map((q) => clean(q)).filter(Boolean).slice(0, 3), next_step: clean(parsed.data.next_step) };
    });
    await execute(
        `INSERT INTO inbox_conversation_summary (workspace_id, conversation_key, last_message_id, summary_json, model) VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE last_message_id = VALUES(last_message_id), summary_json = VALUES(summary_json), model = VALUES(model), created_at = current_timestamp(3)`,
        [ctx.workspaceId, key, loaded.lastMessageId, JSON.stringify(summary), null],
    );
    return { ...base, eligible: true, cached: false, summary, generated_at: new Date().toISOString() };
}
