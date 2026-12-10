/**
 * The review queue (migration 49, bot_drafts). In Suggest mode every reply the bot writes lands here and only a person's click sends it.
 *
 *   pending --claim (one winner)--> sending --> approved | edited_sent      (the send went out)
 *       |                              \--> pending again                   (cap reached, provider failed, checks failed: nothing went out)
 *       |                              \--> expired                         (the gate said no at send time: stop, takeover, newer message ...)
 *       +--> rejected (a person, with a reason) | expired (superseded, too old, stop request, kill switch)
 *
 * Approving never trusts the draft's age: it claims the draft with one conditional UPDATE (approve twice, or approve while someone else edits,
 * has exactly one winner), then re-runs the whole gate (kill switches, campaign, suppression, human takeover, account), re-reads the live thread
 * (a lead who wrote again or a person who answered in the chat expires the draft) and re-runs the audit on the exact text that will go out.
 * Only then does it send, through the capped safe path in reply-only mode. Every query carries the workspace id.
 *
 * Assist (phase B2) sends a low-risk draft through this same function with `ctx.auto` set: the claim, the gate (working hours included), the
 * live thread check and the audit run exactly as for a person, and the audit must be CLEAN (no warnings). The draft ends as `auto_sent`.
 *
 * Autopilot (phase B4) uses the same function with `ctx.autopilot` too (services/bot/autonomy/autopilot-send.service.ts runs its own recheck and
 * claims its caps first): the hourly slot of the account is taken under the bot's own, lower, hourly cap; the one not interested closing line may go
 * to a conversation that just closed; a nudge goes out only while the lead is silent and our last message is the only one after theirs.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { auditDraft, failedMessages, type AuditContext, type AuditResult } from "../../lib/bot-audit.js";
import { isSilentState } from "../../lib/bot-states.js";
import { recordActivity } from "../activity.service.js";
import { resolveUnipileAccountId } from "../lib/unipile-account-resolver.js";
import { evaluateBotGate } from "./bot-gate.service.js";
import { notifyOwners } from "./bot-notify.js";
import { getChatThread } from "./chat-thread.js";
import { freezeForHuman, recordBotTurn } from "./conversation-state.service.js";
import { claimCounter, releaseCounter, scopeLead } from "./autonomy/counters.service.js";
import { DRAFT_TTL_HOURS } from "./draft-expiry.js";
import { BotError, notFound } from "./errors.js";
import { isPlatformMessage } from "./outbound-log.service.js";
import { sendBotMessage } from "./send-bot-reply.service.js";
import { recordAutonomyEvent } from "./autonomy/events.service.js";
import { readStateRow, setSubstate } from "./state-machine.service.js";
import type { PassageRef } from "./pipeline.js";
import type { SchedulingDraftPayload } from "./scheduling/types.js";
import { isoOrNull, toDb as dbTime } from "../booking/common.js";
import { executeSchedulingAction, expireAfterConflict, isNonReplyKind } from "./scheduling/execute.js";

export type DraftKind = "reply" | "scheduling" | "reminder" | "rebook" | "followup";

export type DraftStatus = "pending" | "sending" | "approved" | "edited_sent" | "auto_sent" | "rejected" | "expired";
export type ContextMessage = { from: "lead" | "us"; text: string; at: string | null };

export type DraftView = {
    id: string;
    status: DraftStatus;
    lead: { id: string; name: string | null; headline: string | null; company: string | null; profile_url: string | null };
    campaign: { id: string; name: string } | null;
    intent: string | null;
    draft_text: string;
    final_text: string | null;
    disclosure_added: boolean;
    clean: boolean;
    context: ContextMessage[];
    sources: PassageRef[];
    audit: AuditResult | null;
    last_inbound_at: string | null;
    expires_at: string | null;
    decided_by: string | null;
    decided_at: string | null;
    reject_reason: string | null;
    expire_reason: string | null;
    last_error: string | null;
    /** Assist: the assessed risk of the draft and, for a draft Assist did not send, why */
    risk_level: "low" | "medium" | "high" | null;
    risk_reasons: { code: string; level: string; message: string }[];
    auto_note: string | null;
    created_at: string;
    kind: DraftKind;
    /** scheduling drafts (B3): what approving does on the server, the proposed slots and the email status */
    scheduling: SchedulingView | null;
};

export type SchedulingView = {
    kind: string;
    action: "none" | "book" | "reschedule" | "cancel";
    timezone: string;
    language: string | null;
    email: { status: string; address: string | null; hint: boolean };
    slots: { starts_at: string; ends_at: string; label: string }[];
    chosen: { starts_at: string; ends_at: string; label: string } | null;
    invite: boolean;
    booking_id: string | null;
    booking: { id: string; starts_at: string; offset_min: number | null } | null;
    tool_calls: { tool: string; ok: boolean; params: Record<string, unknown>; result: Record<string, unknown> }[];
    simulated: boolean;
};

function schedulingView(json: unknown): SchedulingView | null {
    const p = parse<SchedulingDraftPayload | null>(json, null);
    if (!p) return null;
    const slim = (x: { starts_at: string; ends_at: string; label: string }) => ({ starts_at: x.starts_at, ends_at: x.ends_at, label: x.label });
    return {
        kind: p.kind, action: p.action, timezone: p.timezone, language: p.language, email: p.email, slots: (p.slots ?? []).map(slim), chosen: p.chosen ? slim(p.chosen) : null,
        invite: !!p.invite, booking_id: p.booking_id ?? null, booking: p.booking ? { id: p.booking.id, starts_at: p.booking.starts_at, offset_min: p.booking.offset_min ?? null } : null,
        tool_calls: (p.tool_calls ?? []).map((t) => ({ tool: t.tool, ok: t.ok, params: t.params, result: t.result })), simulated: !!p.simulated,
    };
}

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const parse = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try {
        return JSON.parse(v) as T;
    } catch {
        return fallback;
    }
};

const SELECT = `SELECT d.*, l.name AS lead_name, l.headline AS lead_headline, l.current_company AS lead_company, l.profile_url AS lead_profile_url,
    c.name AS campaign_name, s.last_inbound_at AS state_last_inbound_at
  FROM bot_drafts d
  LEFT JOIN leads l ON l.id = d.lead_id AND l.workspace_id = d.workspace_id
  LEFT JOIN campaigns c ON c.id = d.campaign_id AND c.workspace_id = d.workspace_id
  LEFT JOIN bot_conversation_state s ON s.workspace_id = d.workspace_id AND s.lead_id = d.lead_id`;

function toView(r: any): DraftView {
    return {
        id: r.id,
        status: r.status,
        lead: { id: r.lead_id, name: r.lead_name ?? null, headline: r.lead_headline ?? null, company: r.lead_company ?? null, profile_url: r.lead_profile_url ?? null },
        campaign: r.campaign_id ? { id: r.campaign_id, name: r.campaign_name ?? "Campaign" } : null,
        intent: r.intent ?? null,
        draft_text: r.draft_text,
        final_text: r.final_text ?? null,
        disclosure_added: !!Number(r.disclosure_added ?? 0),
        clean: !!Number(r.clean ?? 0),
        context: parse<ContextMessage[]>(r.context_json, []),
        sources: parse<PassageRef[]>(r.sources_json, []),
        audit: parse<AuditResult | null>(r.audit_json, null),
        last_inbound_at: iso(r.state_last_inbound_at),
        expires_at: iso(r.expires_at),
        decided_by: r.decided_by ?? null,
        decided_at: iso(r.decided_at),
        reject_reason: r.reject_reason ?? null,
        expire_reason: r.expire_reason ?? null,
        last_error: r.last_error ?? null,
        risk_level: r.risk_level ?? null,
        risk_reasons: parse<{ reasons?: DraftView["risk_reasons"] } | null>(r.risk_json, null)?.reasons ?? [],
        auto_note: r.auto_note ?? null,
        created_at: iso(r.created_at)!,
        kind: (r.kind as DraftKind) ?? "reply",
        scheduling: schedulingView(r.scheduling_json),
    };
}

// ---------------------------------------------------------------------------------------------------------------- create

export type NewDraft = {
    workspaceId: string;
    leadId: string;
    campaignId: string | null;
    turnId: string | null;
    chatId: string;
    accountRef: string;
    intent: string | null;
    draftText: string;
    rawText: string | null;
    disclosureAdded: boolean;
    clean: boolean;
    context: ContextMessage[];
    sources: PassageRef[];
    audit: AuditResult;
    auditContext: AuditContext;
    triggerMessageId: string | null;
    configVersion: number | null;
    configHash: string | null;
    /** reply (default), scheduling (a meeting proposal, B3), reminder or rebook (never superseded by a reply) */
    kind?: DraftKind;
    scheduling?: SchedulingDraftPayload | null;
    /** reminder and rebook drafts stop being useful when the meeting starts */
    expiresAt?: Date | null;
    /** Assist: the assessed risk (lib/bot-risk.ts), stored with the draft so the card can say why a person is asked */
    risk?: { level: "low" | "medium" | "high"; reasons: { code: string; level: string; message: string }[]; softFlags: string[] } | null;
    autoNote?: string | null;
};

/**
 * Stores a draft for review. Older pending drafts of the same lead are superseded (a newer inbound makes them stale), and a draft for the
 * same trigger message is never stored twice (a retried turn finds the first one). Returns the id and whether it is new.
 */
export async function insertDraft(d: NewDraft): Promise<{ id: string; created: boolean }> {
    if (d.triggerMessageId) {
        const dup = (await queryOne(`SELECT id FROM bot_drafts WHERE workspace_id = ? AND lead_id = ? AND trigger_message_id = ? AND status IN ('pending','sending','approved','edited_sent') LIMIT 1`, [d.workspaceId, d.leadId, d.triggerMessageId])) as any;
        if (dup) return { id: dup.id, created: false };
    }
    const kind: DraftKind = d.kind ?? "reply";
    // a newer reply makes older reply and scheduling drafts stale; reminders and rebooking drafts are their own thing and neither supersede nor are superseded
    if (kind === "reply" || kind === "scheduling") {
        await execute(`UPDATE bot_drafts SET status = 'expired', expire_reason = 'superseded', updated_at = NOW(3) WHERE workspace_id = ? AND lead_id = ? AND status = 'pending' AND kind IN ('reply','scheduling')`, [d.workspaceId, d.leadId]);
    }
    const id = randomUUID();
    await execute(
        `INSERT INTO bot_drafts (id, workspace_id, lead_id, campaign_id, turn_id, chat_id, account_ref, status, intent, draft_text, raw_text, disclosure_added, clean,
            context_json, sources_json, audit_json, audit_context_json, trigger_message_id, config_version, config_hash, risk_level, risk_json, auto_note, kind, scheduling_json, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${d.expiresAt ? "?" : `DATE_ADD(NOW(3), INTERVAL ${DRAFT_TTL_HOURS} HOUR)`})`,
        [
            id, d.workspaceId, d.leadId, d.campaignId, d.turnId, d.chatId, d.accountRef, d.intent, d.draftText, d.rawText, d.disclosureAdded ? 1 : 0, d.clean ? 1 : 0,
            JSON.stringify(d.context), JSON.stringify(d.sources), JSON.stringify(d.audit), JSON.stringify(d.auditContext), d.triggerMessageId, d.configVersion, d.configHash,
            d.risk?.level ?? null, d.risk ? JSON.stringify(d.risk) : null, d.autoNote?.slice(0, 200) ?? null,
            kind, d.scheduling ? JSON.stringify(d.scheduling) : null, ...(d.expiresAt ? [dbTime(d.expiresAt)] : []),
        ],
    );
    return { id, created: true };
}

// ---------------------------------------------------------------------------------------------------------------- read

export type ListOptions = { status?: DraftStatus | "decided" | "all"; campaignId?: string | null; leadId?: string | null; limit?: number };

export async function listDrafts(workspaceId: string, opts: ListOptions = {}): Promise<{ items: DraftView[]; counts: Record<string, number> }> {
    const where = ["d.workspace_id = ?"];
    const params: any[] = [workspaceId];
    const status = opts.status ?? "pending";
    if (status === "decided") where.push("d.status IN ('approved','edited_sent','auto_sent','rejected','expired')");
    else if (status !== "all") {
        where.push("d.status = ?");
        params.push(status);
    }
    if (opts.campaignId) {
        where.push("d.campaign_id = ?");
        params.push(opts.campaignId);
    }
    if (opts.leadId) {
        where.push("d.lead_id = ?");
        params.push(opts.leadId);
    }
    const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50), 1), 200);
    const rows = (await query(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY d.created_at ${status === "pending" ? "ASC" : "DESC"} LIMIT ${limit}`, params)) as any[];
    const countRows = (await query(
        `SELECT status, COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ?${opts.campaignId ? " AND campaign_id = ?" : ""} GROUP BY status`,
        opts.campaignId ? [workspaceId, opts.campaignId] : [workspaceId],
    )) as any[];
    const counts: Record<string, number> = { pending: 0, sending: 0, approved: 0, edited_sent: 0, auto_sent: 0, rejected: 0, expired: 0 };
    for (const r of countRows) counts[r.status] = Number(r.n);
    return { items: rows.map(toView), counts };
}

export async function getDraft(workspaceId: string, id: string): Promise<DraftView> {
    const row = (await queryOne(`${SELECT} WHERE d.workspace_id = ? AND d.id = ? LIMIT 1`, [workspaceId, id])) as any;
    if (!row) throw notFound("Draft");
    return toView(row);
}

/** Waiting drafts and open handoffs, for the sidebar badge and the campaign tab. */
export async function waitingCounts(workspaceId: string, campaignId?: string | null): Promise<{ drafts: number; handoffs: number }> {
    const extra = campaignId ? " AND campaign_id = ?" : "";
    const p = campaignId ? [workspaceId, campaignId] : [workspaceId];
    const d = (await queryOne(`SELECT COUNT(*) AS n FROM bot_drafts WHERE workspace_id = ? AND status = 'pending'${extra}`, p)) as any;
    const h = (await queryOne(`SELECT COUNT(*) AS n FROM bot_handoffs WHERE workspace_id = ? AND status = 'open'${extra}`, p)) as any;
    return { drafts: Number(d?.n ?? 0), handoffs: Number(h?.n ?? 0) };
}

// ---------------------------------------------------------------------------------------------------------------- decide

export type DraftCtx = {
    workspaceId: string; userId: string; role: string; log?: any;
    /** Assist or Autopilot sends this draft by itself: working hours apply and the audit must be clean */
    auto?: boolean;
    /** Autopilot: the send is recorded as such, and the hourly slot is taken under this lower cap (the registry cap stays the ceiling) */
    autopilot?: { hourCap: number } | null;
};

/** Who is recorded as the decider of an automatic send. */
export const AUTO_ACTOR = "auto";

async function revertToPending(workspaceId: string, id: string, error: string): Promise<void> {
    await execute(
        `UPDATE bot_drafts SET status = 'pending', decided_by = NULL, decided_at = NULL, last_error = ?, updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'sending'`,
        [error.slice(0, 500), workspaceId, id],
    );
}

async function expireClaimed(workspaceId: string, id: string, reason: string): Promise<void> {
    await execute(
        `UPDATE bot_drafts SET status = 'expired', expire_reason = ?, updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'sending'`,
        [reason.slice(0, 80), workspaceId, id],
    );
}

const REASON_TEXT: Record<string, string> = {
    stop_request: "This person asked to stop, so nothing was sent.",
    suppressed: "This person is on your do not contact list, so nothing was sent.",
    lead_ignored: "This lead is ignored, so nothing was sent.",
    human_active: "A person already took over this chat, so the draft was dropped.",
    superseded: "The lead wrote again after this draft. A fresh draft is on its way.",
    already_answered: "This chat was already answered, so the draft was dropped.",
    workspace_paused: "Bot replies are paused for the workspace.",
    campaign_paused: "Bot replies are paused for this campaign.",
    ai_disabled: "AI replies are switched off for this campaign.",
    campaign_not_active: "The campaign is not active.",
    account_not_found: "The LinkedIn account for this chat was not found.",
    lead_not_assigned_to_account: "This lead belongs to a different LinkedIn account.",
    lead_missing: "The lead no longer exists.",
    account_paused: "Bot replies are paused for this LinkedIn account.",
    lead_spoke_last: "The lead wrote again, so the nudge was dropped.",
    consecutive_cap: "The bot already sent its one message after the lead's last one.",
};

function dropMessage(reason: string): string {
    const key = reason.replace(/^(gate|state):/, "");
    return REASON_TEXT[key] ?? `The draft can no longer be sent (${key.replace(/_/g, " ")}).`;
}

function contextOf(json: unknown): AuditContext | null {
    return parse<AuditContext | null>(json, null);
}

/**
 * The shared send path of "approve" and "edit and send". `text` is the edited text, or undefined to send the draft as it is.
 * Throws BotError with a status the route returns: 404 unknown draft, 409 not pending or no longer sendable, 422 the checks failed, 429 a cap
 * is full, 503 the provider failed (code send_failed) or the thread could not be read (code thread_unavailable). On every non-send exit the draft is left pending (nothing went out and
 * the person may try again) or expired (it can never be sent).
 */
export async function deliverDraft(ctx: DraftCtx, id: string, text?: string): Promise<DraftView> {
    if (!ctx.auto) return deliverDraftUnlocked(ctx, id, text);
    // An automatic send holds a per-person lock for the length of the send (there is no daily per-person cap): two automatic
    // messages to the same person can never be in flight at once, and the one that goes second sees the first in the outbound log
    // and is dropped as already answered. A draft that finds the lock taken stays pending for a person.
    const lead = (await queryOne(`SELECT lead_id FROM bot_drafts WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
    if (!lead) throw notFound("Draft");
    const lock = { kind: "auto_send_lock" as const, scopeKey: scopeLead(String(lead.lead_id)), cap: 1 };
    if (!(await claimCounter(ctx.workspaceId, lock))) throw new BotError(409, "lead_busy", "Another automatic message to this person is going out right now.");
    try {
        return await deliverDraftUnlocked(ctx, id, text);
    } finally {
        await releaseCounter(ctx.workspaceId, lock).catch(() => undefined);
    }
}

async function deliverDraftUnlocked(ctx: DraftCtx, id: string, text?: string): Promise<DraftView> {
    const { workspaceId } = ctx;
    const row = (await queryOne(`SELECT * FROM bot_drafts WHERE workspace_id = ? AND id = ? LIMIT 1`, [workspaceId, id])) as any;
    if (!row) throw notFound("Draft");
    const notPending = (status: string) => new BotError(409, "draft_not_pending", status === "expired" ? "This draft expired and can no longer be sent" : `This draft was already ${status.replace("_", " ")}`, { data: { status } });
    if (row.status !== "pending") throw notPending(row.status);

    // exactly one caller wins the claim
    const claim = await execute(
        `UPDATE bot_drafts SET status = 'sending', decided_by = ?, decided_at = NOW(3), last_error = NULL, updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'pending'`,
        [ctx.userId, workspaceId, id],
    );
    if ((claim?.affectedRows ?? 0) !== 1) {
        const now = (await queryOne(`SELECT status FROM bot_drafts WHERE workspace_id = ? AND id = ? LIMIT 1`, [workspaceId, id])) as any;
        throw notPending(now?.status ?? "decided");
    }

    const drop = async (reason: string): Promise<never> => {
        await expireClaimed(workspaceId, id, reason);
        throw new BotError(409, "not_sendable", dropMessage(reason), { data: { reason: reason.replace(/^(gate|state):/, "") } });
    };
    const back = async (code: string, status: number, message: string, providerError: string | null = null): Promise<never> => {
        await revertToPending(workspaceId, id, message);
        throw new BotError(status, code, message, providerError ? { data: { provider_error: providerError.slice(0, 300) } } : undefined);
    };
    try {
        const lead = (await queryOne(`SELECT * FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [row.lead_id, workspaceId])) as any;
        const campaign = row.campaign_id ? ((await queryOne(`SELECT * FROM campaigns WHERE id = ? AND workspace_id = ? LIMIT 1`, [row.campaign_id, workspaceId])) as any) : null;
        if (!lead || !campaign) return await drop("lead_missing");

        // 1. the whole gate again: a person is approving, so working hours do not apply, everything else does (an automatic send keeps them)
        const gate = await evaluateBotGate({ workspaceId, lead, campaign, accountId: row.account_ref ?? "", manual: !ctx.auto });
        if (!gate.ok) {
            if (gate.kind === "skip") return await drop(`gate:${gate.reason}`);
            return await back("not_sendable_now", 409, `The draft cannot go out right now (${gate.reason.replace(/_/g, " ")}). Try again later.`);
        }
        const account = gate.account;

        // 2. the conversation state: a stop, a takeover or a close since the draft was written
        const state = await readStateRow(workspaceId, row.lead_id);
        // a handed-off conversation is silent for the bot, but the owner's own click on the honest "are you an AI?" line is the point of that handoff
        const ownerLine = state.state === "handed_off" && row.intent === "asked_if_ai";
        // Autopilot's one polite closing line goes to a conversation that the lead's "not interested" just closed, and only there
        const closingLine = !!ctx.autopilot && state.state === "closed_lost" && row.intent === "not_interested_close";
        if (state.state && isSilentState(state.state) && !ownerLine && !closingLine) return await drop(`state:${state.state === "do_not_contact" ? "stop_request" : state.state}`);

        const kind = (row.kind as DraftKind) ?? "reply";
        const nonReply = isNonReplyKind(kind);
        const payload = parse<SchedulingDraftPayload | null>(row.scheduling_json, null);
        // a reminder or a rebooking nudge is only worth sending while the meeting it is about is still what it was
        if (nonReply && payload?.booking) {
            const b = (await queryOne(`SELECT status, starts_at FROM bookings WHERE workspace_id = ? AND id = ? AND lead_id = ? LIMIT 1`, [workspaceId, payload.booking.id, row.lead_id])) as any;
            const unchanged = b && isoOrNull(b.starts_at) === payload.booking.starts_at;
            if (kind === "reminder" && !(b && ["confirmed", "needs_attention"].includes(b.status) && unchanged && Date.parse(payload.booking.starts_at) > Date.now())) return await drop("meeting_changed");
            if (kind === "rebook" && !(b && b.status === "no_show")) return await drop("meeting_changed");
        }

        // 3. a newer message in our own queue, then the live thread
        const newer = (await queryOne(
            `SELECT id FROM pending_ai_replies WHERE workspace_id = ? AND lead_id = ? AND kind = 'reply' AND status IN ('pending','processing') AND created_at_datetime > ? LIMIT 1`,
            [workspaceId, row.lead_id, row.created_at],
        )) as any;
        if (newer) return await drop("superseded");
        // an automatic reply goes out once per message from the lead: a bot message logged after this draft was written answered it already
        if (ctx.auto && !nonReply) {
            const answered = (await queryOne(
                `SELECT id FROM outbound_message_log WHERE workspace_id = ? AND lead_id = ? AND origin IN ('bot','closing') AND created_at > ? LIMIT 1`,
                [workspaceId, row.lead_id, row.created_at],
            )) as any;
            if (answered) return await drop("already_answered");
        }
        const chatId: string = row.chat_id || lead.chat_id || "";
        if (!chatId) return await back("no_chat", 409, "There is no chat to send this reply into.");
        let thread;
        try {
            const unipileAccountId: string = account.account_id || (await resolveUnipileAccountId(account.id)).unipileAccountId;
            thread = await getChatThread(chatId, unipileAccountId);
        } catch (err: any) {
            ctx.log?.warn?.({ err: err?.message, draftId: id }, "[BOT_DRAFT] could not read the chat thread before sending");
            return await back("thread_unavailable", 503, "We could not read the chat from LinkedIn, so nothing was sent. Try again in a moment.");
        }
        const last = thread[thread.length - 1];
        if (last && last.from === "us") {
            const ours = await isPlatformMessage({ workspaceId, providerMessageId: last.id, leadIds: [row.lead_id], text: last.text });
            if (!ours) {
                await freezeForHuman(workspaceId, row.lead_id, chatId);
                return await drop("human_active");
            }
            // a reminder follows our own earlier message by design; a reply to the lead must not
            if (!nonReply) return await drop("already_answered");
        }
        if (nonReply && last && last.from === "lead" && last.at && last.at > Date.parse(String(row.created_at))) return await drop("superseded");
        // the nudge after silence: the lead must still be silent, and our last message must be the only one after theirs (at most one nudge)
        if (row.intent === "nudge") {
            if (!last || last.from === "lead") return await drop("lead_spoke_last");
            let ours = 0;
            for (let i = thread.length - 1; i >= 0 && thread[i]!.from === "us"; i--) ours++;
            if (ours > 1) return await drop("consecutive_cap");
        }
        if (last && last.from === "lead" && last.id && row.trigger_message_id && last.id !== row.trigger_message_id) return await drop("superseded");

        // 4. the audit again, on the exact text that goes out
        const edited = text !== undefined && text.trim() !== String(row.draft_text).trim();
        const finalText = (text !== undefined ? text : row.draft_text).trim();
        if (finalText.length < 2) return await back("empty_text", 422, "The reply is empty.");
        const stored = contextOf(row.audit_context_json);
        let audit: AuditResult;
        if (stored) {
            if (edited) {
                audit = auditDraft({ raw: finalText, final: finalText }, { ...stored, mode: "human_edit", internalTexts: undefined, requireDisclosure: false });
            } else {
                const disclosure = stored.disclosure && row.disclosure_added ? stored.disclosure : null;
                const body = disclosure && finalText.endsWith(disclosure) ? finalText.slice(0, finalText.length - disclosure.length).trim() : finalText;
                audit = auditDraft({ raw: row.raw_text ?? body, final: finalText, body }, { ...stored, internalTexts: undefined });
            }
        } else {
            audit = { ok: true, clean: true, checks: [] };
        }
        if (!audit.ok) {
            await revertToPending(workspaceId, id, failedMessages(audit, "block")[0] ?? "The checks failed");
            if (ctx.auto) await recordAutonomyEvent({ workspaceId, campaignId: row.campaign_id, leadId: row.lead_id, draftId: id, kind: "audit_failed_at_send", detail: { failed: failedMessages(audit, "block").slice(0, 3), checks: audit.checks.filter((c) => !c.ok && c.severity === "block").map((c) => c.id) } });
            throw new BotError(422, "audit_failed", `The reply did not pass the safety checks: ${failedMessages(audit, "block").slice(0, 2).join(" ")}`, { data: { checks: audit.checks.filter((c) => !c.ok) } });
        }
        // an automatic send needs a spotless audit: a warning means a person looks first
        if (ctx.auto && !audit.clean) {
            const warn = failedMessages(audit, "warn")[0] ?? "A safety check has a warning";
            await revertToPending(workspaceId, id, warn);
            throw new BotError(422, "audit_warnings", `A person should look at this reply first: ${warn}`, { data: { checks: audit.checks.filter((c) => !c.ok) } });
        }

        // 4b. a scheduling draft carries out its server side action first (book, move, cancel); a conflict re-offers fresh times instead of sending
        let afterSend: (() => Promise<void>) | null = null;
        if (kind === "scheduling" && payload && payload.action !== "none") {
            const done = await executeSchedulingAction({ workspaceId, userId: ctx.userId, row, payload, lead, campaign, chatId, log: ctx.log });
            if (done.outcome !== "ok" && payload.action !== "cancel") {
                // a booking that could not be completed: the graduation report and the Autopilot guard rails count these
                await recordAutonomyEvent({ workspaceId, campaignId: row.campaign_id, leadId: row.lead_id, draftId: id, kind: "booking_failed", detail: { outcome: done.outcome, code: done.outcome === "blocked" ? done.code : "slot_taken", auto: !!ctx.auto } });
            }
            if (done.outcome === "conflict") {
                await expireAfterConflict(workspaceId, id);
                throw new BotError(409, "slot_taken", "That time was just taken. A new draft with fresh times is waiting in the queue.", { data: { reason: "slot_taken", new_draft_id: done.newDraftId } });
            }
            if (done.outcome === "blocked") return await back(done.code, 409, done.message);
            afterSend = done.afterSend;
        } else if (kind === "scheduling" && payload) {
            afterSend = async () => {
                const { applySchedulingMilestones } = await import("./scheduling/execute.js");
                await applySchedulingMilestones(workspaceId, row.lead_id, payload);
            };
        }

        // 5. send through the capped safe path
        const sent = await sendBotMessage(null, { workspaceId, leadId: row.lead_id, account, chatId, text: finalText, origin: "bot", hourCap: ctx.autopilot?.hourCap }, ctx.log ?? { info() {}, warn() {}, error() {} });
        if (!sent.sent) {
            if (sent.reason === "hourly_cap") return await back("cap_reached", 429, "This LinkedIn account reached its hourly limit for bot replies. Try again later.");
            if (sent.reason === "daily_cap") return await back("cap_reached", 429, "This LinkedIn account reached its daily message limit. Try again tomorrow.");
            return await back("send_failed", 503, "LinkedIn did not accept the message, so nothing was sent. Try again.", ctx.auto ? sent.error ?? null : null);
        }
        await execute(
            `UPDATE bot_drafts SET status = ?, final_text = ?, sent_message_id = ?, decided_at = NOW(3), updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'sending'`,
            [ctx.auto ? "auto_sent" : edited ? "edited_sent" : "approved", finalText, sent.messageId, workspaceId, id],
        );
        if (kind === "scheduling" && payload && (payload.action === "book" || payload.action === "reschedule")) {
            await recordAutonomyEvent({ workspaceId, campaignId: row.campaign_id, leadId: row.lead_id, draftId: id, kind: "booking_done", detail: { action: payload.action, auto: !!ctx.auto } });
        }
        if (afterSend) {
            try {
                await afterSend();
            } catch (err: any) {
                ctx.log?.warn?.({ err: err?.message, draftId: id }, "[BOT_DRAFT] the scheduling state could not be updated after the send");
            }
        }
        if (!nonReply) {
            await recordBotTurn(workspaceId, row.lead_id, chatId, 0);
            await setSubstate(workspaceId, row.lead_id, "awaiting_lead");
        }
        try {
            await recordActivity(null, {
                workspace_id: workspaceId, ...(ctx.auto ? { actor_type: "system" as const, actor_id: null } : { actor_type: "user" as const, actor_id: ctx.userId }), entity: { type: "lead", id: row.lead_id }, action: "linkedin_message_sent",
                payload: { by: ctx.autopilot ? "bot_autopilot_auto" : ctx.auto ? "bot_assist_auto" : "bot_draft_approved", edited }, source: "bot_draft", source_ref: `draft:${id}`,
            });
        } catch {
            /* the draft row holds who approved and when */
        }
        return await getDraft(workspaceId, id);
    } catch (err) {
        if (err instanceof BotError) throw err;
        // an unexpected failure before the send: give the draft back, nothing went out
        await revertToPending(workspaceId, id, "Something went wrong before sending");
        throw err;
    }
}

export const approveDraft = (ctx: DraftCtx, id: string) => deliverDraft(ctx, id);
export const editAndSendDraft = (ctx: DraftCtx, id: string, text: string) => deliverDraft(ctx, id, text);

export async function rejectDraft(ctx: DraftCtx, id: string, reason: string | null): Promise<DraftView> {
    const row = (await queryOne(`SELECT id, lead_id, status FROM bot_drafts WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
    if (!row) throw notFound("Draft");
    const res = await execute(
        `UPDATE bot_drafts SET status = 'rejected', reject_reason = ?, decided_by = ?, decided_at = NOW(3), updated_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status = 'pending'`,
        [reason?.trim().slice(0, 500) || null, ctx.userId, ctx.workspaceId, id],
    );
    if ((res?.affectedRows ?? 0) !== 1) {
        const now = (await queryOne(`SELECT status FROM bot_drafts WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id])) as any;
        throw new BotError(409, "draft_not_pending", `This draft was already ${String(now?.status ?? "decided").replace("_", " ")}`, { data: { status: now?.status } });
    }
    await setSubstate(ctx.workspaceId, row.lead_id, null).catch(() => undefined);
    return getDraft(ctx.workspaceId, id);
}

/** Rejects many drafts in one call. Ids that are not pending drafts of this workspace are reported as skipped, never as an error. */
export async function bulkRejectDrafts(ctx: DraftCtx, ids: string[], reason: string | null): Promise<{ rejected: number; skipped: number }> {
    const unique = [...new Set(ids)].slice(0, 100);
    if (unique.length === 0) return { rejected: 0, skipped: 0 };
    const res = await execute(
        `UPDATE bot_drafts SET status = 'rejected', reject_reason = ?, decided_by = ?, decided_at = NOW(3), updated_at = NOW(3)
          WHERE workspace_id = ? AND status = 'pending' AND id IN (${unique.map(() => "?").join(",")})`,
        [reason?.trim().slice(0, 500) || null, ctx.userId, ctx.workspaceId, ...unique],
    );
    const rejected = res?.affectedRows ?? 0;
    return { rejected, skipped: unique.length - rejected };
}

/** Notification for a waiting draft. Never throws. */
export async function notifyDraftWaiting(a: { workspaceId: string; leadId: string; leadName: string | null; draftId: string; campaignUserId?: string | null; handoffOpen?: boolean; log?: any }): Promise<void> {
    await notifyOwners(
        a.workspaceId,
        {
            type: "bot_draft_waiting",
            title: `Draft reply waiting for ${a.leadName || "a lead"}`,
            body: "The bot wrote a reply. Nothing is sent until you approve it.",
            entityType: "lead", entityId: a.leadId, actionUrl: `/bot/review?draft=${a.draftId}`, alsoUserIds: [a.campaignUserId],
        },
        a.log,
    );
}
