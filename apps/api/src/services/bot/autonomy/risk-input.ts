/**
 * Builds the facts lib/bot-risk.ts judges from what the pipeline produced. Used by the live path and the sandbox, so the sandbox shows
 * exactly what Assist would do with a turn (with the runtime facts that only exist live, such as the account state, assumed fine).
 */
import { assessRisk, riskThresholdsFromEnv, type RiskAssessment, type RiskInput } from "../../../lib/bot-risk.js";
import type { PipelineOutcome, PipelineSnapshot, PipelineThreadMessage, EffectiveValues } from "../pipeline.js";
import { trailingLeadText } from "../pipeline.js";
import { isSilentState } from "../../../lib/bot-states.js";

export type RiskFacts = Partial<RiskInput["facts"]>;

/** Days between the lead's newest burst and the message before it (null: no earlier message, or no timestamps). */
export function silenceDaysBefore(thread: (PipelineThreadMessage & { at?: number | null })[]): number | null {
    let i = thread.length - 1;
    while (i >= 0 && thread[i]!.from === "lead") i--;
    const prev = thread[i];
    const first = thread[i + 1];
    if (!prev || !first || !prev.at || !first.at) return null;
    return Math.max(0, (first.at - prev.at) / 86_400_000);
}

export function buildRiskInput(a: {
    outcome: PipelineOutcome;
    thread: (PipelineThreadMessage & { at?: number | null })[];
    snapshot: PipelineSnapshot;
    config: Pick<EffectiveValues, "pricing_policy">;
    facts?: RiskFacts;
}): RiskInput | null {
    const d = a.outcome.draft;
    const c = a.outcome.classification;
    if (!d || !c) return null;
    const s = a.snapshot;
    return {
        intent: c.intent,
        sentiment: c.sentiment,
        flags: c.flags,
        classifierConfidence: c.source === "model" || c.source === "rules" ? c.confidence : null,
        writerConfidence: d.confidence,
        leadText: trailingLeadText(a.thread).text,
        draftBody: d.resolved,
        audit: { ok: d.audit.ok, clean: d.audit.clean },
        needsKnowledge: c.needs_knowledge,
        citedQuotable: d.sources.filter((p) => p.quotable).map((p) => ({ score: p.score, source_type: p.source_type })),
        priceQuoted: /\{\{\s*price:/.test(d.raw),
        pricingPolicy: a.config.pricing_policy,
        bookingLinkInDraft: /\{\{\s*booking_link/.test(d.raw),
        botHasSpoken: s.botHasSpoken,
        windowTurns: s.windowTurns,
        maxTurns: s.maxTurns,
        silenceDays: silenceDaysBefore(a.thread),
        facts: {
            leadFlagged: a.facts?.leadFlagged ?? (s.suppressed || s.ignored || s.state === "do_not_contact"),
            conversationBlocked: a.facts?.conversationBlocked ?? (s.frozen || (isSilentState(s.state) && s.state !== "human_active")),
            withinWorkingHours: a.facts?.withinWorkingHours ?? true,
            accountHealthy: a.facts?.accountHealthy ?? true,
        },
    };
}

export function assessOutcome(a: Parameters<typeof buildRiskInput>[0]): RiskAssessment | null {
    const input = buildRiskInput(a);
    return input ? assessRisk(input, riskThresholdsFromEnv()) : null;
}
