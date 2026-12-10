/**
 * The live path of the bot in Suggest mode: the cron (or the manual route) hands one inbound message of a campaign that has a saved bot
 * configuration to `runSuggestTurn`. It loads the published effective config and the conversation state, runs the shared pipeline, and
 * stores the outcome: a draft in the review queue, a handoff, a suppression (stop), or just a recorded turn. It NEVER sends.
 *
 * Campaigns with no saved bot row never reach this file: handle-ai-conversation keeps their legacy behaviour exactly.
 *
 * Assist (B2) and Autopilot (B4) add one step after the pipeline: what runs is resolved first (autonomy/effective-autonomy.ts), and
 *   assist     a low-risk draft goes out by itself (autonomy/auto-send.service.ts), everything else waits for a person;
 *   autopilot  the decision step (lib/bot-autopilot.ts, the Autopilot column of the 6.2 matrix) says send or hand off: a send goes through the
 *              recheck, the caps and the capped send path (autonomy/autopilot-send.service.ts), a handoff gives a person the conversation with the
 *              draft attached. Autopilot never leaves a silent draft. Every decision is an `autopilot_decision` event with its reasons.
 * With the Autopilot engine switch off (BOT_AUTOPILOT, the default) none of the Autopilot branches can run.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { effectiveHash, effectiveValues } from "../../lib/bot-config.js";
import { HISTORY_MAX_MESSAGES } from "./bot-constants.js";
import type { ThreadMessage } from "../../lib/chat-history.js";
import type { StopDetection, StopLanguage } from "../../lib/stop-detector.js";
import type { HandleAIResult } from "../handle-ai-conversation.service.js";
import { loadEffective } from "./config.service.js";
import { freezeForHuman, getConversationState, turnsInWindow } from "./conversation-state.service.js";
import { createHandoff } from "./handoffs.service.js";
import { insertDraft, notifyDraftWaiting, type ContextMessage } from "./drafts.service.js";
import { isPlatformMessage } from "./outbound-log.service.js";
import { LlmError, groqLlm } from "./llm.js";
import { knowledgeVersions, runPipeline, type PipelineDeps, type PipelineOutcome, type PipelineSnapshot } from "./pipeline.js";
import { retrieveKnowledge } from "./retrieval.service.js";
import { applyStateEvent, countObjectionRounds, readStateRow, setSubstate, touchInbound } from "./state-machine.service.js";
import { findActiveSuppression } from "./suppression.service.js";
import { getCampaignPause, getWorkspacePause } from "./bot-switches.service.js";
import { applyContactStop } from "./stop-handling.service.js";
import { loadLivePort, segmentIdOfLead } from "./scheduling/port.service.js";
import { parseSegmentIds } from "../booking/meeting-types.service.js";
import { patchSchedulingState, recordConfirmedEmail } from "./scheduling/state.service.js";
import type { SchedulingPort } from "./scheduling/types.js";
import { auditDraft } from "../../lib/bot-audit.js";
import { isIgnoredLead } from "../../lib/lead-ignore.js";
import { isWithinWorkingHours } from "../../lib/working-hours.js";
import { riskSummary, type RiskAssessment } from "../../lib/bot-risk.js";
import { assessOutcome } from "./autonomy/risk-input.js";
import { resolveEffectiveAutonomy } from "./autonomy/effective-autonomy.js";
import { notifyExhaustedOnce, checkBudget, recordUsage } from "./autonomy/budget.service.js";
import { reserveCredits, withUsageScope } from "../ai-credits/meter.js";
import { tryAutoSend } from "./autonomy/auto-send.service.js";
import { checkCampaignAnomalies, recordAnomalySignal, thresholdRaisedUntil } from "./autonomy/anomaly.service.js";
import { autopilotDecisionFor, closeLineFor, fixedLineDraft } from "./autonomy/autopilot-decision.js";
import { tryAutopilotSend } from "./autonomy/autopilot-send.service.js";
import { recordAutonomyEvent } from "./autonomy/events.service.js";
import type { AutopilotDecision } from "../../lib/bot-autopilot.js";

export const defaultPipelineDeps: PipelineDeps = { llm: groqLlm, retrieve: (input) => retrieveKnowledge({ ...input, recordUsage: true }) };
/** The sandbox and previews read the same knowledge but do not note "last used" on the docs. */
export const sandboxPipelineDeps: PipelineDeps = { llm: groqLlm, retrieve: retrieveKnowledge };

const STOP_LANGS = new Set<string>(["en", "de", "fr", "es", "nl", "pt", "it"]);

/** The booking link the bot may share: a link-only meeting type (the interim booking mode), the workspace bot default first. */
export async function lookupBookingLink(workspaceId: string, meetingTypeIds: string[], segmentId: string | null = null): Promise<string | null> {
    const ids = meetingTypeIds.filter(Boolean).slice(0, 20);
    const rows = (await query(
        `SELECT link_only_url, segment_ids FROM meeting_types WHERE workspace_id = ? AND is_active = 1 AND deleted_at IS NULL AND link_only_url IS NOT NULL AND link_only_url <> ''
          ${ids.length ? `AND id IN (${ids.map(() => "?").join(",")})` : ""} ORDER BY is_bot_default DESC, created_at ASC LIMIT ${segmentId ? 50 : 1}`,
        ids.length ? [workspaceId, ...ids] : [workspaceId],
    )) as any[];
    // the link of the meeting type made for the lead's segment first (Business Profile), else the bot default's
    const row = (segmentId ? rows.find((r) => parseSegmentIds(r.segment_ids).includes(segmentId)) : null) ?? rows[0];
    const url = String(row?.link_only_url ?? "").trim();
    return /^https?:\/\//i.test(url) ? url : null;
}

export async function recordTurn(a: {
    id: string; workspaceId: string; leadId: string; campaignId: string; triggerMessageId: string | null; outcome: PipelineOutcome; autonomy: string;
    configHash: string; workspaceVersion: number | null; campaignVersion: number | null; draftId?: string | null; handoffId?: string | null; log?: any; riskLevel?: string | null;
    /** the level the turn really ran at (null: not resolved, e.g. the sandbox) */
    running?: string | null;
}): Promise<void> {
    const o = a.outcome;
    const decision = o.decision === "draft" ? "queued" : o.decision === "skip" ? "skipped" : o.decision;
    try {
        await execute(
            `INSERT INTO bot_turns (id, workspace_id, lead_id, campaign_id, trigger_message_id, config_version, workspace_version, config_hash, autonomy_level, state_before, state_after,
                intent, language, decision, skip_reason, draft_id, handoff_id, classification_json, retrieval_json, audit_json, models_json, tokens_in, tokens_out, latency_ms, risk_level, tools_json, knowledge_versions_json${a.running ? ", autonomy_running" : ""})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${a.running ? ", ?" : ""})`,
            [
                a.id, a.workspaceId, a.leadId, a.campaignId, a.triggerMessageId, a.campaignVersion, a.workspaceVersion, a.configHash, a.autonomy, o.stateBefore, o.stateAfter,
                o.classification?.intent ?? null, o.classification?.language ?? null, decision, o.reason?.slice(0, 64) ?? null, a.draftId ?? null, a.handoffId ?? null,
                o.classification ? JSON.stringify({ intent: o.classification.intent, flags: o.classification.flags, confidence: o.classification.confidence, source: o.classification.source, rule_ids: o.classification.rule_ids, sentiment: o.classification.sentiment, needs_knowledge: o.classification.needs_knowledge, profile_flagged: o.profileFlagged, fit: o.fit ? { level: o.fit.level, segment_id: o.fit.segment_id, reasons: o.fit.reasons } : undefined }) : null,
                o.retrieval ? JSON.stringify({ ran: o.retrieval.ran, query_chars: o.retrieval.query.length, unknown: o.retrieval.unknown, warnings: o.retrieval.warnings, passages: o.retrieval.passages }) : null,
                o.draft ? JSON.stringify(o.draft.audit) : null,
                JSON.stringify(o.models), o.tokensIn, o.tokensOut, o.latencyMs, a.riskLevel ?? null,
                o.scheduling?.payload?.tool_calls?.length ? JSON.stringify(o.scheduling.payload.tool_calls) : null,
                (() => { const v = knowledgeVersions(o.retrieval?.passages); return v.length ? JSON.stringify(v) : null; })(),
                ...(a.running ? [a.running] : []),
            ],
        );
    } catch (err: any) {
        a.log?.warn?.({ err: err?.message }, "[BOT] turn record not written");
    }
}

export type SuggestTurnInput = {
    lead: any;
    campaign: any;
    workspaceId: string;
    account: any;
    chatId: string;
    unipileAccountId: string;
    /** the queued message text (used when the provider has not listed it yet) */
    message?: string;
    manual?: boolean;
    userId?: string | null;
    senderName?: string;
    senderOccupation?: string;
    log: any;
    getThread: (chatId: string, unipileAccountId: string) => Promise<ThreadMessage[]>;
};

export async function runSuggestTurn(a: SuggestTurnInput, deps: PipelineDeps = defaultPipelineDeps): Promise<HandleAIResult> {
    const { lead, campaign, workspaceId, log } = a;
    const leadId: string = lead.id;

    // ---- the thread, and the takeover check B0 does for every reply
    let thread: ThreadMessage[];
    try {
        thread = await a.getThread(a.chatId, a.unipileAccountId);
    } catch (err: any) {
        log.warn({ err: err?.message, leadId }, "[BOT] could not read the chat thread");
        return { success: false, retry: true, error: `Could not read the chat thread: ${err?.message ?? err}` };
    }
    const lastItem = thread[thread.length - 1];
    if (!a.manual && lastItem && lastItem.from === "us") {
        const ours = await isPlatformMessage({ workspaceId, providerMessageId: lastItem.id, leadIds: [leadId], text: lastItem.text });
        if (!ours) {
            await freezeForHuman(workspaceId, leadId, a.chatId);
            return { success: false, skipped: true, reason: "human_active" };
        }
        return { success: false, skipped: true, reason: "already_answered" };
    }
    const queued = String(a.message ?? "").trim();
    const lastLead = [...thread].reverse().find((m) => m.from === "lead");
    if (queued && (!lastLead || lastLead.text.trim() !== queued) && (!lastItem || lastItem.from === "us")) {
        thread = [...thread, { id: null, from: "lead", text: queued, at: Date.now(), attachmentOnly: false }];
    }
    const trimmed = thread.slice(-HISTORY_MAX_MESSAGES);

    // ---- config, state, switches
    // the Business Profile tier speaks with the SENDER's voice: the owner of the LinkedIn account that sends the reply (the campaign owner without one)
    const senderUserId: string | null = a.account?.user_id ?? campaign.user_id ?? a.userId ?? null;
    const loaded = await loadEffective(workspaceId, campaign.id, "published", { senderUserId });
    const values = effectiveValues(loaded.fields);
    const configHash = effectiveHash(loaded.fields);
    const state = await getConversationState(workspaceId, leadId);
    const stateRow = await readStateRow(workspaceId, leadId);
    const suppressed = !!(await findActiveSuppression(workspaceId, { providerId: lead.profile_id, leadIds: [leadId] }));
    const snapshot: PipelineSnapshot = {
        botOn: true, // the B0 gate in handleAIConversation already checked the bot's mode (campaign-bot-route.ts)
        autonomy: values.autonomy_level,
        workspacePaused: (await getWorkspacePause(workspaceId)).paused,
        campaignPaused: !!Number(campaign.bot_paused ?? 0) || !!(await getCampaignPause(workspaceId, campaign.id))?.paused,
        suppressed,
        ignored: isIgnoredLead(lead),
        frozen: !!state?.frozen,
        state: stateRow.state,
        priorState: stateRow.prior_state,
        windowTurns: turnsInWindow(state, lead.conversation_state),
        maxTurns: values.max_turns,
        objectionRounds: await countObjectionRounds(workspaceId, leadId),
        botHasSpoken: !!state?.last_bot_message_at || turnsInWindow(state, lead.conversation_state) > 0,
    };
    const leadFacts = { occupation: a.senderOccupation || lead.occupation, headline: lead.headline, industry: lead.industry, company: lead.current_company, location: lead.location ?? null };
    const bookingLink = await lookupBookingLink(workspaceId, values.meeting_type_ids, segmentIdOfLead(values, leadFacts));
    // the sender's own voice (workspace default, then the legacy voice, as the fallback), with the bot's "different here" override applied
    const voice = values.profile.voice;
    // scheduling by the bot (B3): a failure to read the calendar setup must never stop a reply, the legacy behaviour then applies
    let scheduling: SchedulingPort | null = null;
    try {
        scheduling = await loadLivePort({ workspaceId, lead: { id: leadId, location: lead.location ?? null, occupation: a.senderOccupation || lead.occupation, headline: lead.headline, industry: lead.industry, company: lead.current_company }, values });
    } catch (err: any) {
        log.warn({ err: err?.message, leadId }, "[BOT] scheduling port not available");
    }
    const leadMessage = [...trimmed].reverse().find((m) => m.from === "lead");
    const triggerMessageId = leadMessage?.id ?? null;

    // ---- what runs: Assist only sends by itself while its gate, pause and budget allow it; a hard-stopped budget gives the turn no model calls
    const eff = await resolveEffectiveAutonomy(workspaceId, campaign.id, values.autonomy_level, { accountRef: a.account?.id ?? null });
    const autopilot = eff.running === "autopilot";
    // AI credits (off unless switched on): one reply is one charge. In enforce mode with no credits left the turn gets no model call and ends as a handoff to a
    // person, exactly like a hard-stopped budget, so an inbound lead is never ignored. A turn that made no model call is refunded.
    const credit = await reserveCredits({ workspaceId, userId: a.userId, action: "bot.reply", idempotencyKey: `bot:${leadId}:${triggerMessageId ?? leadMessage?.at ?? ""}${a.manual ? `:manual:${randomUUID()}` : ""}`, entity: { type: "lead", id: leadId } }, { log });
    const creditsBlocked = credit.blocked;
    const budgetBlocked = eff.budget.state === "blocked" || creditsBlocked;

    // ---- run
    let outcome: PipelineOutcome;
    try {
        outcome = await withUsageScope(credit, { workspaceId, action: "bot.reply" }, () => runPipeline(
            {
                mode: "live", workspaceId, campaignId: campaign.id, userId: a.userId, sessionId: a.chatId, config: values, snapshot,
                // a hard-stopped workspace budget: rules still run (stop, injection, legal ...), anything that needs a model becomes a handoff
                turnBudget: budgetBlocked ? { maxCalls: 0, maxTokensIn: 0, maxTokensOut: 0 } : undefined,
                lead: {
                    name: a.senderName || lead.name || `${lead.first_name || ""} ${lead.last_name || ""}`.trim(),
                    firstName: lead.first_name, occupation: a.senderOccupation || lead.occupation, headline: lead.headline, company: lead.current_company,
                    industry: lead.industry ?? null, location: lead.location ?? null,
                },
                thread: trimmed.map((m) => ({ from: m.from, text: m.text, attachmentOnly: m.attachmentOnly })),
                bookingLink, use: "published", voice, scheduling, now: Date.now(),
            },
            deps,
        ));
    } catch (err: any) {
        await credit.refund("The reply was not produced");
        if (err instanceof LlmError) return { success: false, retry: true, error: err.message };
        throw err;
    }
    if (outcome.calls === 0) await credit.refund("No model call was needed");
    if (budgetBlocked && outcome.decision === "handoff" && outcome.reason === "turn_budget" && outcome.handoff) {
        outcome.reason = "budget_exhausted";
        const why = creditsBlocked ? "The workspace has used its AI credits, so the bot could not write this reply." : "Today's model budget for bot replies is used up.";
        outcome.handoff = { ...outcome.handoff, reason: "budget_exhausted", summary: outcome.handoff.summary.replace(/^[^.]*\./, why) };
    }
    // ---- usage of this turn goes onto the workspace's daily budget; the owner hears once when it runs out
    await recordUsage(workspaceId, { calls: outcome.calls, tokensIn: outcome.tokensIn, tokensOut: outcome.tokensOut }).catch(() => undefined);
    {
        const after = await checkBudget(workspaceId).catch(() => null);
        if (after && after.state !== "ok") await notifyExhaustedOnce(workspaceId, after, log);
    }
    const watch = () =>
        autopilot ? checkCampaignAnomalies(workspaceId, campaign.id, log, { v2: true })
        : values.autonomy_level === "assist" ? checkCampaignAnomalies(workspaceId, campaign.id, log) : Promise.resolve(null);

    // ---- store
    const turnId = randomUUID();
    const turnBase = {
        id: turnId, workspaceId, leadId, campaignId: campaign.id as string, triggerMessageId, outcome, autonomy: values.autonomy_level, configHash,
        workspaceVersion: loaded.workspace.published_version, campaignVersion: loaded.campaign?.published_version ?? null, log,
        // the level is stored only when it is Autopilot, so turns of the other levels are written exactly as before
        running: autopilot ? "autopilot" : null,
    };
    const threadForRisk = trimmed.map((m) => ({ from: m.from, text: m.text, attachmentOnly: m.attachmentOnly, at: m.at }));
    const runtimeFacts = { withinWorkingHours: isWithinWorkingHours(campaign), accountHealthy: a.account?.status === "active" };
    // Autopilot: what the decision step says about this turn (a draft, or the not interested close), with the confidence threshold raised after a signal
    let apDecision: AutopilotDecision | null = null;
    if (autopilot) {
        const raised = !!(await thresholdRaisedUntil(workspaceId, campaign.id).catch(() => null));
        apDecision = autopilotDecisionFor({ outcome, thread: threadForRisk, snapshot, config: values, facts: runtimeFacts, raised });
        await recordAutonomyEvent({
            workspaceId, campaignId: campaign.id, leadId, kind: "autopilot_decision",
            detail: {
                turn_id: turnId, pipeline: outcome.decision, pipeline_reason: outcome.reason, intent: outcome.classification?.intent ?? null, raised,
                ...(apDecision ? { action: apDecision.action, row: apDecision.row, reason: apDecision.reason, reasons: apDecision.reasons.map((r) => r.code), soft_flags: apDecision.softFlags } : { action: "none" }),
            },
        });
    }
    const autopilotCaps = () => ({
        max_messages_per_day: values.caps.max_messages_per_day, max_new_conversations_per_day: values.caps.max_new_conversations_per_day,
        max_bookings_per_day: values.caps.max_bookings_per_day, workspace_max_bookings_per_day: loaded.fields.caps.max_bookings_per_day.workspace_value,
        max_messages_per_hour: values.autopilot.max_messages_per_hour,
    });
    if (outcome.decision === "skip") {
        await recordTurn(turnBase);
        return { success: false, skipped: true, reason: outcome.reason ?? "skipped" };
    }
    for (const e of outcome.events) {
        await applyStateEvent({ workspaceId, leadId, campaignId: campaign.id, chatId: a.chatId, event: e.event, reason: e.reason ?? null, actor: { type: "bot" }, turnId });
    }
    await touchInbound({ workspaceId, leadId, campaignId: campaign.id, chatId: a.chatId, language: outcome.classification?.language ?? null, configHash });

    // facts the scheduling planner established this turn (an address typed, a yes, a slot chosen) are stored whatever the turn ends in; the lead's
    // confirmed address goes onto the lead and person records only now
    const schedFacts = outcome.scheduling?.facts ?? null;
    const applySchedulingFacts = async () => {
        if (!schedFacts || Object.keys(schedFacts).length === 0) return;
        const before = scheduling?.state.email ?? null;
        await patchSchedulingState(workspaceId, leadId, campaign.id, { ...schedFacts, ...(scheduling?.capability.meetingType ? { meeting_type_id: scheduling.capability.meetingType.id } : {}) });
        if (schedFacts.email && schedFacts.email !== before) await recordConfirmedEmail(workspaceId, leadId, schedFacts.email);
    };

    if (outcome.decision === "stop") {
        const cls = outcome.reason === "abuse" ? "abuse" : outcome.reason === "complaint" ? "complaint" : "stop";
        const lang = outcome.classification?.language && STOP_LANGS.has(outcome.classification.language) ? (outcome.classification.language as StopLanguage) : null;
        const detection: StopDetection = { class: cls, language: lang, rule_id: "pipeline", asked_to_stop: cls === "stop" };
        await applyContactStop({
            workspaceId, providerId: lead.profile_id ?? null, leads: [lead], primaryLead: { id: leadId, name: lead.name, campaign_id: campaign.id, status: lead.status, chat_id: a.chatId },
            detection, messageId: triggerMessageId, chatId: a.chatId, accountId: a.account.account_id || a.account.id, log,
        });
        await recordTurn(turnBase);
        if (autopilot && snapshot.botHasSpoken) await recordAnomalySignal(workspaceId, campaign.id, "stop_after_bot", { lead_id: leadId });
        await watch();
        return { success: false, skipped: true, reason: "stop_request" };
    }
    if (outcome.decision === "no_reply") {
        await applySchedulingFacts().catch(() => undefined);
        await recordTurn(turnBase);
        // Autopilot: "not interested" gets one polite closing line (fixed, localised, never a rebuttal), inside the caps
        if (autopilot && apDecision?.action === "send" && apDecision.row === "not_interested_close") {
            const showDisc = values.disclosure_mode !== "off" && !snapshot.botHasSpoken && !!values.disclosure?.trim();
            const line = fixedLineDraft({
                text: closeLineFor(outcome.classification?.language ?? values.languages[0] ?? null), disclosure: values.disclosure?.trim() || null, requireDisclosure: showDisc,
                leadTexts: trimmed.filter((m) => m.from === "lead").slice(-4).map((m) => m.text), previousBotText: [...trimmed].reverse().find((m) => m.from === "us")?.text ?? null,
            });
            if (line.audit.ok && line.audit.clean) {
                const context: ContextMessage[] = trimmed.slice(-4).map((m) => ({ from: m.from, text: m.text.slice(0, 1200) || "[attachment]", at: m.at ? new Date(m.at).toISOString() : null }));
                const ins = await insertDraft({
                    workspaceId, leadId, campaignId: campaign.id, turnId, chatId: a.chatId, accountRef: a.account.id, intent: "not_interested_close", draftText: line.text, rawText: line.text,
                    disclosureAdded: showDisc, clean: true, context, sources: [], audit: line.audit, auditContext: line.auditContext, triggerMessageId,
                    configVersion: loaded.campaign?.published_version ?? null, configHash, risk: { level: "low", reasons: [], softFlags: apDecision.softFlags },
                });
                if (ins.created) {
                    const sent = await tryAutopilotSend({
                        workspaceId, campaignId: campaign.id, campaignUserId: campaign.user_id, leadId, draftId: ins.id, turnId, accountRef: a.account.id, firstBotMessage: !snapshot.botHasSpoken,
                        decision: apDecision, caps: autopilotCaps(), configHash, kind: "close", log,
                    });
                    if (sent.sent) return { success: true, autoSent: true, draftId: ins.id, message: "closing line sent automatically" };
                }
            }
        }
        return { success: false, skipped: true, reason: outcome.reason ?? "no_reply" };
    }
    if (outcome.decision === "handoff" && outcome.handoff) {
        const h = await createHandoff({
            workspaceId, leadId, campaignId: campaign.id, turnId, reason: outcome.handoff.reason, priority: outcome.handoff.priority, summary: outcome.handoff.summary,
            suggestedReply: outcome.handoff.suggestedReply, notifyUserId: campaign.user_id, log,
        });
        await applySchedulingFacts().catch((e: any) => log.warn({ err: e?.message }, "[BOT] scheduling facts not stored"));
        // "are you an AI?": the owner also gets the honest one line as a pending draft, so Approve or Edit and send works as for any draft;
        // a degraded calendar likewise gets the "I will confirm a time shortly" line
        let draftId: string | null = null;
        if ((outcome.handoff.reason === "asked_if_ai" || outcome.handoff.reason === "calendar_degraded") && outcome.handoff.suggestedReply) {
            const text = outcome.handoff.suggestedReply;
            const auditContext = {
                mode: "human_edit" as const, allowedUrls: [], quotableTexts: [], citedQuotable: 0, needsSource: false, priceIds: [], allowBookingLink: false, bannedTopics: [],
                disclosure: null, requireDisclosure: false, leadTexts: [], previousBotText: null, leadUsedEmoji: true,
            };
            const audit = auditDraft({ raw: text, final: text }, auditContext);
            const context: ContextMessage[] = trimmed.slice(-4).map((m) => ({ from: m.from, text: m.text.slice(0, 1200) || "[attachment]", at: m.at ? new Date(m.at).toISOString() : null }));
            const inserted = await insertDraft({
                workspaceId, leadId, campaignId: campaign.id, turnId, chatId: a.chatId, accountRef: a.account.id, intent: outcome.handoff.reason === "calendar_degraded" ? "meeting" : "asked_if_ai", draftText: text, rawText: text,
                disclosureAdded: false, clean: audit.clean, context, sources: [], audit, auditContext, triggerMessageId,
                configVersion: loaded.campaign?.published_version ?? null, configHash,
                kind: outcome.handoff.reason === "calendar_degraded" ? "scheduling" : "reply",
                scheduling: outcome.handoff.reason === "calendar_degraded" ? outcome.scheduling?.payload ?? null : null,
            });
            draftId = inserted.id;
            await execute(`UPDATE bot_handoffs SET draft_id = ? WHERE workspace_id = ? AND id = ?`, [draftId, workspaceId, h.id]);
        }
        await recordTurn({ ...turnBase, handoffId: h.id, draftId });
        if (autopilot && (outcome.handoff.reason === "injection" || (outcome.classification?.flags ?? []).includes("injection"))) await recordAnomalySignal(workspaceId, campaign.id, "injection", { lead_id: leadId });
        if (outcome.handoff.reason === "audit_failed" || autopilot) await watch();
        return { success: false, skipped: true, reason: `handoff:${outcome.handoff.reason}`, needsAttention: true, draftId: draftId ?? undefined };
    }

    // a draft: for a person to approve, or (Assist, low risk, every condition holding) to go out by itself
    const d = outcome.draft!;
    const context: ContextMessage[] = trimmed.slice(-4).map((m) => ({ from: m.from, text: m.text.slice(0, 1200) || "[attachment]", at: m.at ? new Date(m.at).toISOString() : null }));

    // ---- Autopilot: send (recheck, caps, capped send path) or hand the conversation to a person with the draft attached. Never a silent draft.
    if (autopilot && apDecision) {
        if (apDecision.action === "handoff") {
            const h = await createHandoff({
                workspaceId, leadId, campaignId: campaign.id, turnId, reason: apDecision.reason, priority: apDecision.reasons.some((r) => r.level === "high") ? "high" : "normal",
                summary: `${apDecision.message} Last message: "${(trimmed.filter((m) => m.from === "lead").slice(-1)[0]?.text ?? "").replace(/\s+/g, " ").slice(0, 280)}"`,
                suggestedReply: d.text, notifyUserId: campaign.user_id, log,
            });
            await applySchedulingFacts().catch((e: any) => log.warn({ err: e?.message }, "[BOT] scheduling facts not stored"));
            await recordTurn({ ...turnBase, outcome: { ...outcome, decision: "handoff", reason: apDecision.reason }, handoffId: h.id, riskLevel: apDecision.reasons.some((r) => r.level === "high") ? "high" : "medium" });
            await watch();
            return { success: false, skipped: true, reason: `handoff:${apDecision.reason}`, needsAttention: true };
        }
        const insertedAp = await insertDraft({
            workspaceId, leadId, campaignId: campaign.id, turnId, chatId: a.chatId, accountRef: a.account.id, intent: d.intent, draftText: d.text, rawText: d.raw,
            disclosureAdded: d.disclosureAdded, clean: d.audit.clean, context, sources: d.sources, audit: d.audit, auditContext: d.auditContext, triggerMessageId,
            configVersion: loaded.campaign?.published_version ?? null, configHash,
            risk: { level: "low", reasons: [], softFlags: apDecision.softFlags },
            kind: d.kind === "scheduling" ? "scheduling" : "reply", scheduling: d.kind === "scheduling" ? outcome.scheduling?.payload ?? null : null,
        });
        await applySchedulingFacts().catch((e: any) => log.warn({ err: e?.message }, "[BOT] scheduling facts not stored"));
        await recordTurn({ ...turnBase, draftId: insertedAp.id, riskLevel: "low" });
        if (!insertedAp.created) return { success: true, drafted: true, draftId: insertedAp.id, message: "draft already queued" };
        await setSubstate(workspaceId, leadId, "awaiting_approval");
        await execute(`UPDATE bot_conversation_state SET turn_count = turn_count + 1 WHERE workspace_id = ? AND lead_id = ?`, [workspaceId, leadId]);
        const sent = await tryAutopilotSend({
            workspaceId, campaignId: campaign.id, campaignUserId: campaign.user_id, leadId, draftId: insertedAp.id, turnId, accountRef: a.account.id, firstBotMessage: !snapshot.botHasSpoken,
            decision: apDecision, caps: autopilotCaps(), configHash, kind: "turn", suggestedReply: d.text, log,
        });
        if (sent.sent) return { success: true, autoSent: true, draftId: insertedAp.id, message: "reply sent automatically" };
        if (sent.outcome === "handed_off") return { success: false, skipped: true, reason: `handoff:${sent.reason}`, needsAttention: true, draftId: insertedAp.id };
        if (sent.outcome === "pending") await notifyDraftWaiting({ workspaceId, leadId, leadName: lead.name ?? null, draftId: insertedAp.id, campaignUserId: campaign.user_id, log });
        return { success: true, drafted: sent.outcome === "pending", draftId: insertedAp.id, message: sent.note };
    }

    let risk: RiskAssessment | null = null;
    // a meeting proposal (asking for the email, offering times, booking, moving, cancelling) is always approved by a person, whatever the autonomy level
    const schedulingDraft = d.kind === "scheduling";
    // Assist configured, or Autopilot configured and running as Assist because its own gate does not pass (the Assist gate still does)
    if ((values.autonomy_level === "assist" || eff.running === "assist") && !schedulingDraft) {
        risk = assessOutcome({ outcome, thread: threadForRisk, snapshot, config: values, facts: runtimeFacts });
    }
    const wouldSend = !schedulingDraft && !!risk?.eligible && eff.running === "assist";
    const autoNote = schedulingDraft
        ? "Meeting proposals always need a person's approval: nothing is booked and no invite is sent until you approve."
        : !risk || wouldSend ? null : !risk.eligible ? riskSummary(risk) : eff.hold_reasons[0]?.message ?? null;
    const inserted = await insertDraft({
        workspaceId, leadId, campaignId: campaign.id, turnId, chatId: a.chatId, accountRef: a.account.id, intent: d.intent, draftText: d.text, rawText: d.raw,
        disclosureAdded: d.disclosureAdded, clean: d.audit.clean, context, sources: d.sources, audit: d.audit, auditContext: d.auditContext, triggerMessageId,
        configVersion: loaded.campaign?.published_version ?? null, configHash,
        risk: risk ? { level: risk.level, reasons: risk.reasons, softFlags: risk.softFlags } : null, autoNote,
        kind: d.kind === "scheduling" ? "scheduling" : "reply", scheduling: d.kind === "scheduling" ? outcome.scheduling?.payload ?? null : null,
    });
    await applySchedulingFacts().catch((e: any) => log.warn({ err: e?.message }, "[BOT] scheduling facts not stored"));
    await recordTurn({ ...turnBase, draftId: inserted.id, riskLevel: risk?.level ?? null });
    if (inserted.created) {
        await setSubstate(workspaceId, leadId, "awaiting_approval");
        await execute(`UPDATE bot_conversation_state SET turn_count = turn_count + 1 WHERE workspace_id = ? AND lead_id = ?`, [workspaceId, leadId]);
        if (wouldSend) {
            const sent = await tryAutoSend({
                workspaceId, campaignId: campaign.id, leadId, draftId: inserted.id, turnId, firstBotMessage: !snapshot.botHasSpoken,
                caps: { max_messages_per_day: values.caps.max_messages_per_day, max_new_conversations_per_day: values.caps.max_new_conversations_per_day },
                softFlags: risk!.softFlags, log,
            });
            if (sent.sent) return { success: true, autoSent: true, draftId: inserted.id, message: "reply sent automatically" };
        }
        await notifyDraftWaiting({ workspaceId, leadId, leadName: lead.name ?? null, draftId: inserted.id, campaignUserId: campaign.user_id, log });
    }
    return { success: true, drafted: true, draftId: inserted.id, message: "draft queued for review" };
}

/** Does this campaign run the new bot (a saved bot row) or the legacy reply? */
export async function campaignHasBotRow(workspaceId: string, campaignId: string): Promise<boolean> {
    const row = await queryOne(`SELECT id FROM bot_configs WHERE workspace_id = ? AND scope_key = ? LIMIT 1`, [workspaceId, campaignId]);
    return !!row;
}
