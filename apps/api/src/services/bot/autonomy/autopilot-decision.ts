/**
 * Builds the Autopilot decision (lib/bot-autopilot.ts) from what the pipeline produced. Used by the live path and the sandbox, so the sandbox shows
 * exactly what Autopilot would do with a turn (with the runtime facts that only exist live, such as the account state, assumed fine). No I/O.
 */
import { auditDraft, type AuditContext, type AuditResult } from "../../../lib/bot-audit.js";
import { autopilotThresholds, CLOSE_LINES, decideAutopilot, lineFor, type AutopilotDecision } from "../../../lib/bot-autopilot.js";
import { isSilentState } from "../../../lib/bot-states.js";
import type { EffectiveValues, PipelineOutcome, PipelineSnapshot, PipelineThreadMessage } from "../pipeline.js";
import { buildRiskInput, type RiskFacts } from "./risk-input.js";

export type DecisionInput = {
    outcome: PipelineOutcome;
    thread: (PipelineThreadMessage & { at?: number | null })[];
    snapshot: PipelineSnapshot;
    config: Pick<EffectiveValues, "pricing_policy" | "autopilot">;
    facts?: RiskFacts;
    /** an anomaly signal in the last 24 hours raised the confidence threshold */
    raised: boolean;
    env?: NodeJS.ProcessEnv;
};

/** What Autopilot does with this outcome: a decision for a draft or a closing line, null when the turn has nothing Autopilot could send. */
export function autopilotDecisionFor(a: DecisionInput): AutopilotDecision | null {
    const s = a.snapshot;
    const facts = {
        leadFlagged: a.facts?.leadFlagged ?? (s.suppressed || s.ignored || s.state === "do_not_contact"),
        conversationBlocked: a.facts?.conversationBlocked ?? (s.frozen || (isSilentState(s.state) && s.state !== "human_active")),
        withinWorkingHours: a.facts?.withinWorkingHours ?? true,
        accountHealthy: a.facts?.accountHealthy ?? true,
    };
    const opts = { autoFirstReply: !!a.config.autopilot.auto_first_reply, thresholds: autopilotThresholds(a.env ?? process.env, a.raised) };
    const firstHeld = (): AutopilotDecision => ({
        action: "handoff", row: null, reason: "autopilot_not_low_risk", message: "The first bot message of a conversation goes to a person while the auto first reply is off.",
        reasons: [{ code: "first_message", level: "medium", message: "The first bot message of a conversation goes to a person while the auto first reply is off." }], softFlags: [], needsBookingCap: false,
    });

    // "not interested": one polite closing line (the pipeline already moved the conversation to closed_lost)
    if (a.outcome.decision === "no_reply" && a.outcome.reason === "declined") {
        if (!s.botHasSpoken && !opts.autoFirstReply) return null;
        return decideAutopilot({ kind: "close", facts: { ...facts, conversationBlocked: facts.conversationBlocked && s.state !== "closed_lost" } }, opts);
    }
    const d = a.outcome.draft;
    if (a.outcome.decision !== "draft" || !d) return null;
    if (d.kind === "scheduling") {
        const p = a.outcome.scheduling?.payload;
        if (!p) return { action: "handoff", row: null, reason: "not_in_matrix", message: "A scheduling message without its details is sent by a person.", reasons: [], softFlags: [], needsBookingCap: false };
        if (!s.botHasSpoken && !opts.autoFirstReply) return firstHeld();
        return decideAutopilot(
            { kind: "scheduling", message: p.kind, action: p.action, audit: { ok: d.audit.ok, clean: d.audit.clean }, flags: a.outcome.classification?.flags ?? [], facts, windowTurns: s.windowTurns, maxTurns: s.maxTurns },
            opts,
        );
    }
    const risk = buildRiskInput({ outcome: a.outcome, thread: a.thread, snapshot: s, config: a.config, facts });
    if (!risk) return null;
    return decideAutopilot(
        { kind: "reply", intent: a.outcome.classification!.intent, objectionRounds: s.objectionRounds, leadText: risk.leadText, risk, hasLink: /\bhttps?:\/\//i.test(d.resolved) },
        opts,
    );
}

/**
 * A fixed line (the not interested close, the nudge) as a draft text with its audit: the disclosure line is added to a first bot message when the
 * owner turned it on, and the same deterministic checks as for any draft run on it.
 */
export function fixedLineDraft(a: { text: string; disclosure: string | null; requireDisclosure: boolean; leadTexts: string[]; previousBotText: string | null }): { text: string; audit: AuditResult; auditContext: AuditContext } {
    const body = a.text.trim();
    const final = a.requireDisclosure && a.disclosure ? `${body}\n\n${a.disclosure}` : body;
    const auditContext: AuditContext = {
        mode: "bot", allowedUrls: [], quotableTexts: [], citedQuotable: 0, needsSource: false, priceIds: [], allowBookingLink: false, bannedTopics: [],
        disclosure: a.disclosure, requireDisclosure: a.requireDisclosure && !!a.disclosure, leadTexts: a.leadTexts, previousBotText: a.previousBotText, leadUsedEmoji: true,
    };
    return { text: final, audit: auditDraft({ raw: body, final, body }, auditContext), auditContext };
}

export const closeLineFor = (language: string | null | undefined) => lineFor(CLOSE_LINES, language);
