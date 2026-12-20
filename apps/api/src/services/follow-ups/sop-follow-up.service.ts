/**
 * "Pluto follow-ups" follow-ups (LinkedIn and email, migrations 103 and 104): the part that talks to the database and the model.
 *
 * `resolveFollowUpText` decides what goes out for one lead and one step. It is called AFTER the sender's own claim (the LinkedIn send service
 * claims the step index; the email cron claims the hand-over to the email queue) and it keeps its own claim: a row in follow_up_ai_messages per
 * (lead, campaign, channel, step), created BEFORE the model is asked.
 *
 *   no row            create it ("attempting", with a lease). Whoever created it asks the model; everyone else waits.
 *   attempting        the lease is still running, or a transient failure is waiting for its next cycle: wait. After that the next caller takes over.
 *   pending_review    the AI text waits for a person: wait (nothing is sent and nothing is generated again).
 *   skipped           a person skipped it, or nobody reviewed it in 3 days: wait (nothing is sent to this lead on this channel).
 *   ready             the text is final: send exactly it (a retry never generates twice).
 *
 * The model's text is final only when every gate of lib/sop-follow-up.ts passed (after one repair attempt). A FINAL failure (no SOP, no profile, no
 * lead facts, a message that failed its gates) stores the step's own template as the fallback with the reason. A TRANSIENT failure (model timeout,
 * 429, 5xx, network) stores nothing final: the step stays due and is tried again on later cycles, up to 3 attempts, then the fallback is stored.
 * With "Review each message before it is sent" on, an AI text is stored as pending_review; a fallback is the person's own text and needs no review.
 * It never throws: anything unexpected is a wait or the template. A text that could not be stored is never sent as an AI text.
 *
 * The preview (`previewSopFollowUp`) writes a sample for a chosen lead and returns it without storing a follow-up or sending anything.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { passagesForJob } from "../docs-brain/chunks.service.js";
import { recordDocUsage } from "../docs-brain/ai-use.service.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { loadProfileTier } from "../bot/profile-tier.js";
import { groqLlm, LlmError, type LlmFn, type LlmResponse } from "../bot/llm.js";
import { reserveCredits, withUsageScope } from "../ai-credits/meter.js";
import { routeModel } from "../../lib/bot-router.js";
import { personalizeMessage } from "../../lib/personalize-message.js";
import { matchLeadToSegment } from "../../lib/business-profile.js";
import { leadContext, senderContext } from "../../lib/sender-context.js";
import {
    FALLBACK_REASONS, MAX_GENERATION_ATTEMPTS, REASON_TEXT, THREAD_MAX_MESSAGES, SOP_MAX_DOCS, buildSopMessages, gateSopReply, isTransientError, readSopStep,
    type BusinessFacts, type FallbackReason, type FollowUpChannel, type LeadFacts, type SenderFacts, type SopContext, type SopDoc, type UsedFact,
} from "../../lib/sop-follow-up.js";
import { loadLeadExtras, type ExtrasFetchers, type ExtrasStatus } from "./lead-extras.service.js";
import type { ChatMsg } from "../bot/llm.js";

type Log = { info?: (...a: any[]) => void; warn?: (...a: any[]) => void } | undefined;
const MODEL_TIMEOUT_MS = 60_000;
/** how long one caller owns the generation of a step before another may take over (a crashed worker) */
const LEASE_SECONDS = 90;
/** a transient failure is tried again no sooner than this (the next cron cycle is the earliest anyway) */
const RETRY_AFTER_SECONDS = 120;
const s = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
/** The statuses of the lazy About/posts read that mean "it could not be read" (as opposed to "ok", "cached" or "none: nothing public"). */
const EXTRAS_FAILED = new Set<string>(["rate_limited", "budget", "throttled", "error", "no_account"]);

export type DocRef = { id: string; title: string; version: number };

export type WaitWhy = "pending_review" | "skipped" | "retry_later" | "in_progress";
export type Resolved =
    | {
          kind: "send";
          text: string;
          subject: string | null;
          source: "ai" | "fallback";
          reason: FallbackReason | null;
          detail: string | null;
          facts: UsedFact[];
          docs: DocRef[];
          model: string | null;
          extrasStatus: string | null;
          /** the follow_up_ai_messages row (null when nothing was stored) */
          rowId: string | null;
          /** the text came from an earlier row, the model was not asked */
          reused: boolean;
      }
    | { kind: "wait"; why: WaitWhy; rowId: string | null; attempts: number };

type Generated =
    | { ok: true; text: string; subject: string | null; facts: UsedFact[]; droppedFacts: number; model: string; tokensIn: number; tokensOut: number; docs: DocRef[]; extrasStatus: ExtrasStatus | null }
    | { ok: false; reason: FallbackReason; detail: string; transient: boolean; model: string | null; tokensIn: number; tokensOut: number; docs: DocRef[]; extrasStatus: ExtrasStatus | null };

// ---------------------------------------------------------------------------
// Reading the data
// ---------------------------------------------------------------------------

function parseList(raw: unknown): any[] {
    if (Array.isArray(raw)) return raw;
    if (typeof raw !== "string" || !raw.trim()) return [];
    try {
        const v = JSON.parse(raw);
        return Array.isArray(v) ? v : [];
    } catch {
        return [];
    }
}
const cap = (v: unknown, n: number) => s(v).replace(/\s+/g, " ").slice(0, n);

export function leadFactsOf(lead: any): LeadFacts {
    const experience = parseList(lead.experience)
        .slice(0, 3)
        .map((e) => {
            if (typeof e === "string") return cap(e, 300);
            const head = [cap(e?.title ?? e?.position, 120), cap(e?.company ?? e?.company_name, 120)].filter(Boolean).join(" at ");
            const when = [cap(e?.start, 30), cap(e?.end, 30)].filter(Boolean).join(" to ");
            return [head, when && `(${when})`, cap(e?.description, 160)].filter(Boolean).join(" ");
        })
        .filter(Boolean);
    const skills = parseList(lead.skills)
        .slice(0, 8)
        .map((k) => (typeof k === "string" ? cap(k, 60) : cap(k?.name ?? k?.skill, 60)))
        .filter(Boolean);
    const education = parseList(lead.education)
        .slice(0, 2)
        .map((e) => (typeof e === "string" ? cap(e, 160) : [cap(e?.school, 100), cap(e?.degree, 80)].filter(Boolean).join(", ")))
        .filter(Boolean);
    const first = s(lead.first_name) || s(lead.name).split(" ")[0] || "";
    return {
        name: s(lead.name) || [s(lead.first_name), s(lead.last_name)].filter(Boolean).join(" "), first_name: first,
        headline: cap(lead.headline, 300), occupation: cap(lead.occupation, 200), company: cap(lead.current_company || lead.company, 160), location: cap(lead.location, 120),
        industry: cap(lead.industry, 120), time_at_company: cap(lead.time_at_current_company, 60), experience, skills, education, about: "", posts: [],
        // Daily ICP leads come with the job the company is hiring for: a concrete, recent thing to mention
        hiring: cap(lead.signal_job_title, 150),
    };
}

export function senderFactsOf(account: any): SenderFacts | null {
    if (!account) return null;
    const name = s(account.account_name) || [s(account.first_name), s(account.last_name)].filter(Boolean).join(" ") || s(account.name);
    if (!name) return null;
    return { name, headline: cap(account.headline, 300), occupation: cap(account.occupation, 200), company: cap(account.current_company ?? account.currentCompany, 160), location: cap(account.location, 120) };
}

/** A lead has enough to personalise when at least one fact besides the name is known. */
export function hasLeadFacts(l: LeadFacts): boolean {
    return !!(l.headline || l.occupation || l.company || l.experience.length || l.skills.length || l.education.length || l.industry || l.about || l.posts.length || l.hiring);
}

async function loadSop(workspaceId: string, docIds: string[] | null): Promise<{ docs: SopDoc[] }> {
    const passages = (await passagesForJob(workspaceId, "follow_ups", docIds, SOP_MAX_DOCS)).filter((d) => d.chunks.length > 0);
    return { docs: passages.map((d) => ({ id: d.doc_id, title: d.title, version: d.version, text: d.chunks.map((c) => (c.heading_path ? `${c.heading_path}\n${c.text}` : c.text)).join("\n\n") })) };
}

export async function loadBusiness(workspaceId: string, senderUserId: string | null, lead: LeadFacts): Promise<{ business: BusinessFacts | null; redWords: string[]; redClaims: string[]; redTopics: string[] }> {
    let business: BusinessFacts | null = null;
    let redWords: string[] = [];
    let redClaims: string[] = [];
    let redTopics: string[] = [];
    try {
        const [profile, tier] = await Promise.all([loadProfile(realDb, workspaceId), loadProfileTier(workspaceId, senderUserId)]);
        const fit = matchLeadToSegment({ occupation: lead.occupation, headline: lead.headline, industry: lead.industry, company: lead.company }, tier.segments);
        const seg = fit.segment_id ? tier.segments.find((x) => x.id === fit.segment_id) : null;
        const p = profile.profile;
        const voice = tier.voice.row;
        business = {
            what_we_do: p.what_we_do, what_we_sell: p.what_we_sell, offer_summary: p.offer_summary, how_we_sell: p.how_we_sell, proof_points: p.proof_points,
            segment: seg ? { name: seg.name, summary: seg.summary, angle: seg.angle, pains: seg.pains } : null,
            voice: voice ? { tone: s(voice.tone), prompt: s(voice.prompt), audience: s(voice.audience) } : null,
        };
        const empty = !business.what_we_do && !business.what_we_sell && !business.offer_summary && !business.how_we_sell && business.proof_points.length === 0 && !business.segment && !business.voice;
        if (empty) business = null;
        redWords = [...tier.red_lines.forbidden_words, ...(voice?.forbidden_words ?? [])];
        redClaims = tier.red_lines.forbidden_claims;
        redTopics = tier.red_lines.forbidden_topics;
    } catch {
        // the Business Profile is an addition: a missing table or a read error means "no profile", never a failure
    }
    return { business, redWords, redClaims, redTopics };
}

/** What we already sent this lead as a follow-up, oldest first (the ledger of every automated send). */
async function loadThread(workspaceId: string, leadId: string): Promise<string[]> {
    try {
        const rows = (await query(
            `SELECT text_preview FROM outbound_message_log WHERE workspace_id = ? AND lead_id = ? AND origin IN ('followup','chat','email') AND text_preview IS NOT NULL ORDER BY created_at DESC LIMIT ?`,
            [workspaceId, leadId, THREAD_MAX_MESSAGES],
        )) as any[];
        return rows.map((r) => s(r.text_preview)).filter(Boolean).reverse();
    } catch {
        return [];
    }
}

// ---------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        const t = setTimeout(() => reject(new LlmError("Model call timed out", true)), ms);
        p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
    });

/** Builds the context and asks the model (one repair attempt). Never throws. */
export async function generateSopText(input: {
    workspaceId: string; leadRow: any; account: any; stepRaw: any; stepNumber: number; stepTotal: number; templateText: string; templateSubject?: string;
    channel?: FollowUpChannel; llm?: LlmFn; log?: Log; recordUsage?: boolean; extrasFetchers?: ExtrasFetchers;
}): Promise<Generated> {
    const llm = input.llm ?? groqLlm;
    const channel: FollowUpChannel = input.channel ?? "linkedin";
    const step = readSopStep(input.stepRaw);
    let extrasStatus: ExtrasStatus | null = null;
    const none = (reason: FallbackReason, docs: DocRef[] = []): Generated => ({ ok: false, reason, detail: REASON_TEXT[reason], transient: false, model: null, tokensIn: 0, tokensOut: 0, docs, extrasStatus });
    try {
        const sender = senderFactsOf(input.account);
        if (!sender) return none("no_sender");
        const lead = leadFactsOf(input.leadRow);
        const { docs } = await loadSop(input.workspaceId, step.docIds);
        const refs: DocRef[] = docs.map((d) => ({ id: d.id, title: d.title, version: d.version }));
        if (docs.length === 0 && hasLeadFacts(lead)) return none("no_sop");
        // The lead's About and own recent posts: read lazily here, at the first AI text for the lead, and cached for 30 days. Never blocks the text.
        if (docs.length > 0) {
            const extras = await loadLeadExtras({
                workspaceId: input.workspaceId, lead: input.leadRow, unipileAccountId: s(input.account?.account_id) || null, log: input.log, fetchers: input.extrasFetchers,
            }).catch(() => null);
            if (extras) {
                extrasStatus = extras.status;
                lead.about = extras.about;
                lead.posts = extras.posts;
            }
        }
        // nothing but a name: say whether the About text and posts could not be read (a limit or an error: it may work another day) or are simply not there
        if (!hasLeadFacts(lead)) return none(extrasStatus && EXTRAS_FAILED.has(extrasStatus) ? "profile_extras_unavailable" : "no_lead_facts", refs);
        if (docs.length === 0) return none("no_sop");
        const biz = await loadBusiness(input.workspaceId, input.account?.user_id ? String(input.account.user_id) : null, lead);
        const thread = await loadThread(input.workspaceId, String(input.leadRow.id));
        const ctx: SopContext = {
            channel, sop: docs, sender, lead, business: biz.business, thread,
            step: { number: input.stepNumber, total: input.stepTotal, goal: step.goal, template: input.templateText, subject: input.templateSubject ?? step.subject },
            redLines: { words: biz.redWords, claims: biz.redClaims, topics: biz.redTopics },
        };
        // AI credits (off unless switched on): one AI-written follow-up is one charge, made only now that a model call is certain. With none left in enforce
        // mode the follow-up falls back to the sender's own template, like any other reason the AI cannot write it. A preview is charged each time.
        const credit = await reserveCredits({
            workspaceId: input.workspaceId, userId: input.account?.user_id ? String(input.account.user_id) : null, action: "followup.sop", entity: { type: "lead", id: String(input.leadRow.id) },
            idempotencyKey: input.recordUsage === false ? `fu-preview:${randomUUID()}` : `followup:${input.leadRow.id}:${channel}:${input.stepNumber}:${s(input.stepRaw?.id ?? input.stepRaw?.node_id)}`,
        }, { log: input.log });
        if (credit.blocked) return none("credits_exhausted", refs);
        const route = routeModel({ role: "writer" });
        let messages: ChatMsg[] = buildSopMessages(ctx);
        let tokensIn = 0;
        let tokensOut = 0;
        let model = route.model;
        let last: { reason: FallbackReason; detail: string } = { reason: "bad_reply", detail: REASON_TEXT.bad_reply };
        // At most two model calls, as before. The first call is followed by a second one for ONE reason: the message is valid but cites fewer than two
        // facts although the data held more (a soft check). The valid first message is kept: if the second call fails, is rejected or is no richer, it is sent.
        let kept: Extract<ReturnType<typeof gateSopReply>, { ok: true }> | null = null;
        const done = async (g: Extract<ReturnType<typeof gateSopReply>, { ok: true }>): Promise<Generated> => {
            if (input.recordUsage !== false) await recordDocUsage(input.workspaceId, docs.map((d) => ({ doc_id: d.id, job: "follow_ups" as const, version: d.version })), input.log);
            return { ok: true, text: g.text, subject: g.subject, facts: g.facts, droppedFacts: g.droppedFacts, model, tokensIn, tokensOut, docs: refs, extrasStatus };
        };
        for (let attempt = 0; attempt < 2; attempt++) {
            let res: LlmResponse;
            try {
                res = await withTimeout(withUsageScope(credit, { workspaceId: input.workspaceId, action: "followup.sop" }, () => llm({ role: "writer", messages, temperature: 0.6, maxTokens: channel === "email" ? 1200 : 800, jsonMode: true, sessionId: `follow-up:${input.leadRow.id}` })), MODEL_TIMEOUT_MS);
            } catch (err: any) {
                // a failed second call (the soft-check enrichment) after a valid message was already kept does not undo the follow-up: it is still sent, so it stays charged
                if (!kept) await credit.refund("The follow-up was not written");
                const msg = String(err?.message ?? err);
                input.log?.warn?.({ code: err?.name }, "[SOP_FOLLOW_UP] model call failed");
                if (kept) return done(kept); // the second call was only to enrich a valid message
                const unset = /not set/i.test(msg);
                return {
                    ok: false, reason: unset ? "model_unavailable" : "model_error", detail: unset ? REASON_TEXT.model_unavailable : REASON_TEXT.model_error,
                    // a timeout, a 429, a 5xx or a network failure may be gone next cycle; an unset key is not
                    transient: !unset && isTransientError(err), model, tokensIn, tokensOut, docs: refs, extrasStatus,
                };
            }
            tokensIn += res.tokensIn;
            tokensOut += res.tokensOut;
            model = res.model || model;
            const gate = gateSopReply(res.text, ctx);
            if (gate.ok) {
                if (attempt === 0 && gate.secondFactMissing) {
                    kept = gate;
                    messages = [
                        ...messages,
                        { role: "assistant", content: res.text.slice(0, 2000) },
                        { role: "user", content: `That ${channel === "email" ? "email" : "message"} is fine but it relies on only one fact about the lead, and the lead data holds more that fit (see "Most useful to mention"). Write it again so that it weaves in a second concrete fact, still ONE natural message, still using only facts from the data and following every rule. Answer with the same JSON object.` },
                    ];
                    continue;
                }
                // the richer second message replaces the kept one only when it really cites more
                return done(kept && !(gate.facts.length > kept.facts.length && !gate.secondFactMissing) ? kept : gate);
            }
            if (kept) return done(kept); // the enriched message failed a gate: the first one was valid
            last = { reason: gate.reason, detail: gate.detail };
            // one repair attempt: tell the model what was wrong with its own draft
            messages = [
                ...messages,
                { role: "assistant", content: res.text.slice(0, 2000) },
                { role: "user", content: `That ${channel === "email" ? "email" : "message"} was rejected: ${gate.detail} Write a corrected one that follows every rule, using only facts from the data. Answer with the same JSON object.` },
            ];
        }
        return { ok: false, reason: last.reason, detail: last.detail, transient: false, model, tokensIn, tokensOut, docs: refs, extrasStatus };
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message }, "[SOP_FOLLOW_UP] generation failed");
        return { ok: false, reason: "model_error", detail: REASON_TEXT.model_error, transient: isTransientError(err), model: null, tokensIn: 0, tokensOut: 0, docs: [], extrasStatus };
    }
}

// ---------------------------------------------------------------------------
// The row: claim, lease, attempts, review
// ---------------------------------------------------------------------------

export type StoredRow = {
    id: string; workspace_id: string; lead_id: string; campaign_id: string; channel: string; step_index: number; mode: "ai" | "fallback"; status: string;
    final_subject: string | null; final_text: string; fallback_subject: string | null; fallback_text: string | null; fallback_reason: string | null; fallback_detail: string | null;
    doc_refs: any; facts_used: any; extras_status: string | null; model: string | null; attempts: number; lease_active: number | boolean; backoff_active: number | boolean;
};

const parseJson = (v: unknown) => {
    if (typeof v !== "string") return v ?? null;
    try {
        return JSON.parse(v);
    } catch {
        return null;
    }
};
export const jsonList = <T,>(v: unknown): T[] => {
    const p = parseJson(v);
    return Array.isArray(p) ? (p as T[]) : [];
};

async function findRow(leadId: string, campaignId: string, channel: string, stepIndex: number): Promise<StoredRow | null> {
    return (await queryOne(
        `SELECT f.*, (f.lease_until IS NOT NULL AND f.lease_until > NOW(3)) AS lease_active, (f.next_attempt_at IS NOT NULL AND f.next_attempt_at > NOW(3)) AS backoff_active
           FROM follow_up_ai_messages f WHERE f.lead_id = ? AND f.campaign_id = ? AND f.channel = ? AND f.step_index = ? LIMIT 1`,
        [leadId, campaignId, channel, stepIndex],
    )) as StoredRow | null;
}

const sendFromRow = (r: StoredRow, reused: boolean): Resolved => ({
    kind: "send", text: r.final_text, subject: r.final_subject, source: r.mode === "ai" ? "ai" : "fallback",
    reason: r.mode === "fallback" && (FALLBACK_REASONS as readonly string[]).includes(String(r.fallback_reason)) ? (r.fallback_reason as FallbackReason) : null,
    detail: r.fallback_detail, facts: jsonList<UsedFact>(r.facts_used), docs: jsonList<DocRef>(r.doc_refs), model: r.model, extrasStatus: r.extras_status, rowId: r.id, reused,
});

/** Creates the claim row. True when THIS caller created it (and so owns the generation). */
async function createClaim(input: { workspaceId: string; leadId: string; campaignId: string; channel: string; stepIndex: number; fallbackText: string; fallbackSubject: string | null }): Promise<{ owned: boolean; id: string }> {
    const id = randomUUID();
    await execute(
        `INSERT INTO follow_up_ai_messages (id, workspace_id, lead_id, campaign_id, channel, step_index, mode, status, final_text, fallback_text, fallback_subject, final_subject, attempts, lease_until)
         VALUES (?, ?, ?, ?, ?, ?, 'fallback', 'attempting', '', ?, ?, NULL, 0, DATE_ADD(NOW(3), INTERVAL ? SECOND))
         ON DUPLICATE KEY UPDATE id = id`,
        [id, input.workspaceId, input.leadId, input.campaignId, input.channel, input.stepIndex, input.fallbackText, input.fallbackSubject, LEASE_SECONDS],
    );
    const row = (await queryOne(`SELECT id FROM follow_up_ai_messages WHERE lead_id = ? AND campaign_id = ? AND channel = ? AND step_index = ? LIMIT 1`, [input.leadId, input.campaignId, input.channel, input.stepIndex])) as any;
    return { owned: String(row?.id) === id, id: String(row?.id ?? id) };
}

/** Takes over an attempting row whose lease and backoff are over. One caller wins. */
async function takeOver(id: string): Promise<boolean> {
    const r: any = await execute(
        `UPDATE follow_up_ai_messages SET lease_until = DATE_ADD(NOW(3), INTERVAL ? SECOND), updated_at = NOW(3)
          WHERE id = ? AND status = 'attempting' AND (lease_until IS NULL OR lease_until <= NOW(3)) AND (next_attempt_at IS NULL OR next_attempt_at <= NOW(3))`,
        [LEASE_SECONDS, id],
    );
    return Number(r?.affectedRows ?? 0) === 1;
}

async function finalizeRow(id: string, f: {
    status: "ready" | "pending_review"; mode: "ai" | "fallback"; text: string; subject: string | null; reason: FallbackReason | null; detail: string | null;
    docs: DocRef[]; facts: UsedFact[]; extrasStatus: string | null; model: string | null; tokensIn: number; tokensOut: number; attempts: number;
}): Promise<boolean> {
    const r: any = await execute(
        `UPDATE follow_up_ai_messages SET mode = ?, status = ?, final_text = ?, final_subject = ?, fallback_reason = ?, fallback_detail = ?, doc_refs = ?, facts_used = ?, extras_status = ?,
                model = ?, tokens_in = ?, tokens_out = ?, attempts = ?, last_error = NULL, next_attempt_at = NULL, lease_until = NULL, updated_at = NOW(3)
          WHERE id = ? AND status = 'attempting'`,
        [f.mode, f.status, f.text, f.subject, f.reason, f.detail?.slice(0, 500) ?? null, JSON.stringify(f.docs), JSON.stringify(f.facts), f.extrasStatus, f.model, f.tokensIn || null, f.tokensOut || null, f.attempts, id],
    );
    return Number(r?.affectedRows ?? 0) === 1;
}

async function noteTransient(id: string, attempts: number, err: string): Promise<void> {
    await execute(
        `UPDATE follow_up_ai_messages SET attempts = ?, last_error = ?, next_attempt_at = DATE_ADD(NOW(3), INTERVAL ? SECOND), lease_until = NULL, updated_at = NOW(3) WHERE id = ? AND status = 'attempting'`,
        [attempts, err.slice(0, 250), RETRY_AFTER_SECONDS, id],
    );
}

/** Called after the message went out (LinkedIn) or was handed to the email queue (email). Best effort. */
export async function markFollowUpSent(rowId: string | null): Promise<void> {
    if (!rowId) return;
    try {
        await execute(`UPDATE follow_up_ai_messages SET sent_at = COALESCE(sent_at, NOW(3)), updated_at = NOW(3) WHERE id = ?`, [rowId]);
    } catch {
        /* the audit row is not worth failing a send */
    }
}

/**
 * Email only: the cron claims the hand-over of an AI text to the email queue before it enqueues (a conditional UPDATE, so two ticks cannot both
 * enqueue). "claimed" = this caller may enqueue; "handed_over" = it was enqueued earlier (only the lead bookkeeping may be left); "busy" = another
 * tick holds the claim right now. `releaseEmailClaim` gives the claim back when the enqueue failed.
 */
export async function claimEmailHandover(rowId: string): Promise<"claimed" | "handed_over" | "busy"> {
    const r: any = await execute(`UPDATE follow_up_ai_messages SET claimed_at = NOW(3), updated_at = NOW(3) WHERE id = ? AND status = 'ready' AND claimed_at IS NULL AND sent_at IS NULL`, [rowId]);
    if (Number(r?.affectedRows ?? 0) === 1) return "claimed";
    const row = (await queryOne(`SELECT sent_at FROM follow_up_ai_messages WHERE id = ? LIMIT 1`, [rowId])) as any;
    return row?.sent_at ? "handed_over" : "busy";
}
export async function releaseEmailClaim(rowId: string): Promise<void> {
    try {
        await execute(`UPDATE follow_up_ai_messages SET claimed_at = NULL, updated_at = NOW(3) WHERE id = ? AND sent_at IS NULL`, [rowId]);
    } catch {
        /* best effort */
    }
}

// ---------------------------------------------------------------------------
// At send time
// ---------------------------------------------------------------------------

export async function resolveFollowUpText(input: {
    workspaceId: string; campaignId: string; lead: any; account: any; stepIndex: number; stepTotal: number; stepRaw: any; channel?: FollowUpChannel;
    /** the person's own text (and email subject) for this step, personalised for the lead: the fallback */
    templateText: string; templateSubject?: string | null; llm?: LlmFn; log?: Log; extrasFetchers?: ExtrasFetchers;
}): Promise<Resolved> {
    const channel: FollowUpChannel = input.channel ?? "linkedin";
    const leadId = String(input.lead.id);
    const step = readSopStep(input.stepRaw);
    const templateSubject = channel === "email" ? (input.templateSubject ?? step.subject ?? "") : null;
    const fallbackSend = (reason: FallbackReason, detail: string | null, extra: { docs?: DocRef[]; model?: string | null } = {}): Resolved => ({
        kind: "send", text: input.templateText, subject: templateSubject, source: "fallback", reason, detail, facts: [], docs: extra.docs ?? [], model: extra.model ?? null, extrasStatus: null, rowId: null, reused: false,
    });
    const wait = (why: WaitWhy, r: StoredRow | null): Resolved => ({ kind: "wait", why, rowId: r?.id ?? null, attempts: Number(r?.attempts ?? 0) });

    let row: StoredRow | null;
    let owned = false;
    try {
        row = await findRow(leadId, input.campaignId, channel, input.stepIndex);
        if (!row) {
            const claim = await createClaim({ workspaceId: input.workspaceId, leadId, campaignId: input.campaignId, channel, stepIndex: input.stepIndex, fallbackText: input.templateText, fallbackSubject: templateSubject });
            row = await findRow(leadId, input.campaignId, channel, input.stepIndex);
            owned = claim.owned;
        }
        if (!row) return fallbackSend("not_stored", REASON_TEXT.not_stored);
        if (!owned) {
            if (row.status === "ready" && row.final_text.trim()) return sendFromRow(row, true);
            if (row.status === "pending_review") return wait("pending_review", row);
            if (row.status === "skipped") return wait("skipped", row);
            // attempting: a lease still running, or waiting for the next cycle after a transient failure
            if (Number(row.backoff_active) === 1 || row.backoff_active === true) return wait("retry_later", row);
            if (Number(row.lease_active) === 1 || row.lease_active === true) return wait("in_progress", row);
            if (!(await takeOver(row.id))) return wait("in_progress", row);
            owned = true;
        }
    } catch (err: any) {
        // the table is missing (migration 103 not applied) or the database failed: the AI text could not be recorded, so the template is sent
        input.log?.warn?.({ err: err?.message }, "[SOP_FOLLOW_UP] audit table not usable, sending the template");
        return fallbackSend("not_stored", REASON_TEXT.not_stored);
    }

    const claimRow = row!;
    const gen = await generateSopText({
        workspaceId: input.workspaceId, leadRow: input.lead, account: input.account, stepRaw: input.stepRaw, stepNumber: input.stepIndex + 1, stepTotal: input.stepTotal,
        templateText: input.templateText, templateSubject: templateSubject ?? undefined, channel, llm: input.llm, log: input.log, extrasFetchers: input.extrasFetchers,
    });
    try {
        if (!gen.ok && gen.transient) {
            const attempts = Number(claimRow.attempts ?? 0) + 1;
            if (attempts < MAX_GENERATION_ATTEMPTS) {
                // leave the step due: nothing final is stored, the next cycle asks again
                await noteTransient(claimRow.id, attempts, gen.detail);
                return wait("retry_later", { ...claimRow, attempts });
            }
            const done = await finalizeRow(claimRow.id, {
                status: "ready", mode: "fallback", text: input.templateText, subject: templateSubject, reason: "model_error", detail: `${REASON_TEXT.model_error} It was tried ${attempts} times.`,
                docs: gen.docs, facts: [], extrasStatus: gen.extrasStatus, model: gen.model, tokensIn: gen.tokensIn, tokensOut: gen.tokensOut, attempts,
            });
            if (!done) return wait("in_progress", claimRow);
        } else if (!gen.ok && !input.templateText.trim()) {
            // nothing to fall back to: free the claim so a later cycle can try again (the campaign validation keeps this from happening)
            await execute(`DELETE FROM follow_up_ai_messages WHERE id = ? AND status = 'attempting'`, [claimRow.id]);
            return { ...fallbackSend(gen.reason, gen.detail, { docs: gen.docs, model: gen.model }) };
        } else {
            const attempts = Number(claimRow.attempts ?? 0) + 1;
            const done = await finalizeRow(claimRow.id, gen.ok
                ? { status: step.review ? "pending_review" : "ready", mode: "ai", text: gen.text, subject: gen.subject, reason: null, detail: null, docs: gen.docs, facts: gen.facts, extrasStatus: gen.extrasStatus, model: gen.model, tokensIn: gen.tokensIn, tokensOut: gen.tokensOut, attempts }
                : { status: "ready", mode: "fallback", text: input.templateText, subject: templateSubject, reason: gen.reason, detail: gen.detail, docs: gen.docs, facts: [], extrasStatus: gen.extrasStatus, model: gen.model, tokensIn: gen.tokensIn, tokensOut: gen.tokensOut, attempts });
            if (!done) return wait("in_progress", claimRow);
        }
        const stored = await findRow(leadId, input.campaignId, channel, input.stepIndex);
        if (!stored) return fallbackSend("not_stored", REASON_TEXT.not_stored, { docs: gen.docs, model: gen.model });
        if (stored.status === "pending_review") return wait("pending_review", stored);
        if (!stored.final_text.trim()) return fallbackSend("not_stored", REASON_TEXT.not_stored, { docs: gen.docs, model: gen.model });
        return sendFromRow(stored, false);
    } catch (err: any) {
        input.log?.warn?.({ err: err?.message }, "[SOP_FOLLOW_UP] could not store the written message, sending the template");
        return fallbackSend("not_stored", REASON_TEXT.not_stored, { docs: gen.docs, model: gen.model });
    }
}

// ---------------------------------------------------------------------------
// Preview (never stores a follow-up, never sends)
// ---------------------------------------------------------------------------

export type Preview = {
    source: "ai" | "fallback";
    text: string;
    subject: string | null;
    reason: FallbackReason | null;
    detail: string | null;
    facts: UsedFact[];
    docs: DocRef[];
    model: string | null;
    fallback_text: string;
    fallback_subject: string | null;
    lead: { id: string; name: string };
    sender_name: string | null;
    /** About and posts: "ok", "cached", "none" (nothing public), or why they were left out */
    extras: string | null;
    /** a transient failure: the real send would try again later instead of using the fallback */
    would_retry: boolean;
};

export async function previewSopFollowUp(input: {
    workspaceId: string; campaignId: string; leadId: string; stepIndex: number; step: any; channel?: FollowUpChannel; llm?: LlmFn; log?: Log; extrasFetchers?: ExtrasFetchers;
}): Promise<Preview | null> {
    const channel: FollowUpChannel = input.channel ?? "linkedin";
    const campaign = (await queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.campaignId, input.workspaceId])) as any;
    if (!campaign) return null;
    const lead = (await queryOne(
        `SELECT * FROM leads WHERE id = ? AND workspace_id = ? AND (campaign_id = ? ${campaign.lead_sheet_id ? "OR lead_sheet_id = ?" : ""}) LIMIT 1`,
        campaign.lead_sheet_id ? [input.leadId, input.workspaceId, input.campaignId, campaign.lead_sheet_id] : [input.leadId, input.workspaceId, input.campaignId],
    )) as any;
    if (!lead) return null;
    let accountId: string | null = lead.assigned_account_id || null;
    if (!accountId) {
        try {
            const ids = JSON.parse(campaign.linkedin_account_ids || "[]");
            accountId = (Array.isArray(ids) && ids[0]) || campaign.linkedin_account_id || null;
        } catch {
            accountId = campaign.linkedin_account_id || null;
        }
    }
    const account = accountId ? ((await queryOne(`SELECT * FROM linkedin_accounts WHERE removed_at IS NULL AND (id = ? AND workspace_id = ?) LIMIT 1`, [accountId, input.workspaceId])) as any) : null;
    const listKey = channel === "email" ? "email_follow_up_messages" : "follow_up_messages";
    const total = Math.max(parseList(campaign[listKey]).length, input.stepIndex + 1);
    const step = readSopStep(input.step);
    const personalized = await personalizeForLead(step.template, lead, account);
    const personalizedSubject = channel === "email" ? await personalizeForLead(step.subject, lead, account) : null;
    const gen = await generateSopText({
        workspaceId: input.workspaceId, leadRow: lead, account, stepRaw: { ...input.step, mode: "ai_sop" }, stepNumber: input.stepIndex + 1, stepTotal: total, templateText: personalized,
        templateSubject: personalizedSubject ?? undefined, channel, llm: input.llm, log: input.log, recordUsage: false, extrasFetchers: input.extrasFetchers,
    });
    const base = { fallback_text: personalized, fallback_subject: personalizedSubject, lead: { id: String(lead.id), name: s(lead.name) }, sender_name: senderFactsOf(account)?.name ?? null, docs: gen.docs, model: gen.model, extras: gen.extrasStatus };
    if (gen.ok) return { source: "ai", text: gen.text, subject: gen.subject, reason: null, detail: null, facts: gen.facts, would_retry: false, ...base };
    return { source: "fallback", text: personalized, subject: personalizedSubject, reason: gen.reason, detail: gen.detail, facts: [], would_retry: gen.transient, ...base };
}

async function personalizeForLead(template: string, lead: any, account: any): Promise<string> {
    if (!template) return "";
    try {
        return await personalizeMessage({ template, skipAi: true, lead: leadContext(lead), account: account ? senderContext(account) : {} });
    } catch {
        return template;
    }
}

// ---------------------------------------------------------------------------
// Screens
// ---------------------------------------------------------------------------

/** The docs that are marked for the follow-ups job (what the AI will read), newest first. */
export async function listSopDocs(workspaceId: string): Promise<{ id: string; title: string; version: number; updated_at: string | null }[]> {
    const rows = (await query(
        `SELECT d.id, d.title, d.version, d.updated_at FROM docs d JOIN doc_ai_jobs j ON j.workspace_id = d.workspace_id AND j.doc_id = d.id AND j.job = 'follow_ups'
         WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.archived_at IS NULL AND d.visibility = 'workspace' AND d.agent_visible = 1 ORDER BY d.updated_at DESC LIMIT 50`,
        [workspaceId],
    )) as any[];
    return rows.map((r) => ({ id: String(r.id), title: s(r.title) || "Untitled", version: Number(r.version), updated_at: r.updated_at ? new Date(r.updated_at).toISOString() : null }));
}

/** Leads of the campaign's sheet to pick a preview from. People who accepted come first. */
export async function listSampleLeads(workspaceId: string, campaignId: string, q: string): Promise<{ id: string; name: string; headline: string; company: string; status: string }[] | null> {
    const campaign = (await queryOne(`SELECT id, lead_sheet_id FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [campaignId, workspaceId])) as any;
    if (!campaign) return null;
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = (await query(
        `SELECT id, name, headline, current_company, status FROM leads WHERE workspace_id = ? AND (campaign_id = ? ${campaign.lead_sheet_id ? "OR lead_sheet_id = ?" : ""}) ${q ? "AND name LIKE ?" : ""}
         ORDER BY (status IN ('accepted','messaged')) DESC, updated_at DESC LIMIT 20`,
        [workspaceId, campaignId, ...(campaign.lead_sheet_id ? [campaign.lead_sheet_id] : []), ...(q ? [like] : [])],
    )) as any[];
    return rows.map((r) => ({ id: String(r.id), name: s(r.name), headline: s(r.headline), company: s(r.current_company), status: s(r.status) }));
}
