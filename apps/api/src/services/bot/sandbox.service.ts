/**
 * The sandbox (phase B1b): a test surface where a member writes as a fake lead and sees what the bot would do, with NO sends and NO writes to
 * real lead data. It runs the same `runPipeline` as the live path with the same dependencies; the only difference is that its outcome is
 * returned to the caller instead of stored. Reads (config, knowledge, meeting types) are real.
 *
 * The sandbox keeps no conversation on the server: the client sends the transcript and the state it got back last time, so a turn is
 * stateless and writes nothing. The only rows the sandbox ever writes are the saved test cases (bot_sandbox_cases) and the suite run results
 * (bot_sandbox_runs), which hold scripted text, never real lead data.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { effectiveValues, gateHash } from "../../lib/bot-config.js";
import { BUILTIN_CASES, caseBodySchema, checkExpectation, type CaseExpect, type CaseSimulate, type CaseStep, type SandboxCase, type StepResult } from "../../lib/bot-sandbox-suite.js";
import { decideAutopilot, lineFor, nudgeDue, NUDGE_LINES } from "../../lib/bot-autopilot.js";
import { autopilotDecisionFor } from "./autonomy/autopilot-decision.js";
import { isBotState, type BotState } from "../../lib/bot-states.js";
import { liveVersionOf, loadEffective, type ConfigState } from "./config.service.js";
import type { BotCtx, ConfigRef } from "./config-store.js";
import { requireCampaign } from "./config-store.js";
import { BotError, invalidMany, notFound } from "./errors.js";
import { assertCanEdit } from "./roles.js";
import { LlmError } from "./llm.js";
import { assessOutcome } from "./autonomy/risk-input.js";
import { knowledgeVersions, runPipeline, type PassageRef, type PipelineDeps, type PipelineOutcome, type PipelineSnapshot } from "./pipeline.js";
import { sandboxPipelineDeps, lookupBookingLink } from "./suggest-turn.service.js";
import { freshSandboxScheduling, loadSandboxPort, segmentIdOfLead, type SandboxSchedulingState } from "./scheduling/port.service.js";
import { freshSchedState, isSchedPhase, type SchedState } from "../../lib/bot-scheduling.js";
import type { SchedulingOutcome, ToolCallLog } from "./scheduling/types.js";

// ---------------------------------------------------------------------------------------------------------------- one turn

export type SandboxState = { state: BotState | null; prior_state: BotState | null; window_turns: number; objection_rounds: number; bot_has_spoken: boolean; scheduling?: SandboxSchedulingState; nudges_sent?: number };
export const freshSandboxState = (): SandboxState => ({ state: null, prior_state: null, window_turns: 0, objection_rounds: 0, bot_has_spoken: false, scheduling: freshSandboxScheduling(), nudges_sent: 0 });

const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 ? v.slice(0, max) : null);
const slotList = (v: unknown) =>
    (Array.isArray(v) ? v : []).slice(0, 5).flatMap((x: any) =>
        x && typeof x.starts_at === "string" && Number.isFinite(Date.parse(x.starts_at)) && typeof x.ends_at === "string"
            ? [{ starts_at: new Date(x.starts_at).toISOString(), ends_at: new Date(x.ends_at).toISOString(), slot_token: String(x.slot_token ?? "").slice(0, 400), label: String(x.label ?? "").slice(0, 120) }]
            : [],
    );

/** The client sends the scheduling state back; it is data to read, so every field is checked and anything unknown is dropped. */
export function coerceSandboxScheduling(raw: unknown): SandboxSchedulingState {
    const base = freshSandboxScheduling();
    const r: any = raw && typeof raw === "object" ? raw : null;
    if (!r?.scheduling || typeof r.scheduling !== "object") return base;
    const x = r.scheduling;
    const s: SchedState = {
        ...freshSchedState(),
        phase: isSchedPhase(x.phase) ? x.phase : "none", intent: x.intent === "reschedule" ? "reschedule" : "book",
        email_candidate: str(x.email_candidate, 320), email_typed: str(x.email_typed, 320), hint_declined: !!x.hint_declined, email: str(x.email, 320),
        email_asked: !!x.email_asked, confirm_sent: !!x.confirm_sent, ask_rounds: Math.min(Math.max(Number(x.ask_rounds) || 0, 0), 20), confirm_rounds: Math.min(Math.max(Number(x.confirm_rounds) || 0, 0), 20),
        timezone: str(x.timezone, 64), timezone_source: x.timezone_source === "profile" || x.timezone_source === "stated" || x.timezone_source === "host" ? x.timezone_source : null, language: str(x.language, 16),
        constraint: x.constraint && typeof x.constraint === "object" && typeof x.constraint.tz === "string" ? x.constraint : null,
        offered: slotList(x.offered), offered_shown: !!x.offered_shown, offer_round: Math.min(Math.max(Number(x.offer_round) || 0, 0), 20), chosen: slotList([x.chosen])[0] ?? null,
        booking_id: str(x.booking_id, 64), meeting_type_id: str(x.meeting_type_id, 64),
    };
    const sb = r.sim_booking && typeof r.sim_booking.starts_at === "string" && Number.isFinite(Date.parse(r.sim_booking.starts_at)) ? { id: "sandbox-booking", starts_at: new Date(r.sim_booking.starts_at).toISOString() } : null;
    return { scheduling: s, sim_booking: sb };
}

export type SandboxLead = { name?: string | null; headline?: string | null; occupation?: string | null; company?: string | null; location?: string | null; industry?: string | null };
export type SandboxMessage = { from: "lead" | "bot"; text: string; attachment_only?: boolean };

export type SandboxProfileUsed = {
    present: boolean;
    voice: { used: boolean; from: string; overridden_fields: string[] };
    segment: { id: string; name: string } | null;
    fit: { level: string; reasons: string[] } | null;
    red_lines: { topics_from_profile: string[]; words: number; claims: number };
    segments_considered: number;
};

export type SandboxTurnInput = {
    campaignId: string | null;
    use: ConfigState;
    lead: SandboxLead;
    messages: SandboxMessage[];
    state?: Partial<SandboxState> | null;
    /** simulated (default): a made up calendar, nothing real read; workspace: the real meeting type and slot engine, still read only */
    schedulingMode?: "simulated" | "workspace";
    /** built-in Autopilot cases: runtime facts to simulate (bookings already made today, the auto first reply toggle) */
    simulate?: CaseSimulate | null;
};

/** What Autopilot would do with a sandbox turn (the gate, caps other than the booking cap, hours and the account are checked live, not here). */
export type SandboxAutopilot = { action: "send" | "handoff"; row: string | null; reason: string; message: string; reasons: { code: string; level: string; message: string }[]; soft_flags: string[] };

export type SandboxSchedulingResult = {
    step: string;
    reasons: string[];
    phase_before: string;
    phase_after: string;
    email_status: string;
    email: { address: string | null; hint: boolean };
    timezone: string | null;
    action: string;
    slots: { starts_at: string; label: string }[];
    chosen: { starts_at: string; label: string } | null;
    tool_calls: ToolCallLog[];
    simulated: boolean;
};

export type SandboxTurnResult = {
    decision: PipelineOutcome["decision"];
    reason: string | null;
    /** plain sentence for the panel: what would happen with this turn */
    summary: string;
    state_before: BotState | null;
    state_after: BotState | null;
    classification: { intent: string; sentiment: string | null; language: string | null; flags: string[]; confidence: number; source: string; rule_ids: string[]; needs_knowledge: boolean } | null;
    retrieval: PipelineOutcome["retrieval"];
    /** the doc versions this turn read (what bot_turns.knowledge_versions_json stores for a live turn) */
    knowledge_versions: { source_type: string; source_id: string; version: number; title: string }[];
    draft: { text: string; body: string; disclosure_added: boolean; sources: PassageRef[]; audit: { ok: boolean; clean: boolean; checks: { id: string; ok: boolean; severity: string; message: string }[] } } | null;
    handoff: PipelineOutcome["handoff"];
    /** scheduling by the bot: the planner step, the tool calls and the email state, null when scheduling was not involved */
    scheduling: SandboxSchedulingResult | null;
    profile_fields_dropped: string[];
    would_suppress: boolean;
    /** what the effective config does to the first message, so the panel can show the disclosure and persona effect */
    effects: { disclosure_mode: string; persona_mode: string; voice_used: boolean; disclosure_added: boolean };
    /** which Business Profile fields this turn used (voice and where it came from, the matched segment, the fit, the red lines) */
    profile_used: SandboxProfileUsed;
    /** what Assist would do with this draft: its risk, and whether it would go out by itself (the gate, caps, hours and budget are checked live, not here) */
    assist: { risk_level: "low" | "medium" | "high"; would_auto_send: boolean; reasons: { code: string; level: string; message: string }[]; soft_flags: string[] } | null;
    /** what Autopilot would do with this turn: send it by itself or hand it to a person (null: nothing it could send) */
    autopilot: SandboxAutopilot | null;
    /** pass this back with the next turn */
    next_state: SandboxState;
    tokens: { in: number; out: number };
    latency_ms: number;
    based_on: ConfigState;
    published_version: number | null;
};

const SUMMARY: Record<string, string> = {
    draft: "The bot would write this draft. In the test nothing is sent; the note below says what Assist would do with it.",
    handoff: "The bot would not answer. It would hand this conversation to a person.",
    stop: "The bot would not answer. It would add this person to the do not contact list.",
    no_reply: "The bot would stay silent on this message.",
    skip: "The bot would do nothing on this message.",
};

function toResult(outcome: PipelineOutcome, input: SandboxTurnInput, state: SandboxState, version: number | null, values: { disclosure_mode: string; persona_mode: string }, voiceUsed: boolean, assist: SandboxTurnResult["assist"], profileUsed: SandboxProfileUsed, autopilot: SandboxAutopilot | null = null): SandboxTurnResult {
    const c = outcome.classification;
    const d = outcome.draft;
    const sched = outcome.scheduling;
    const prevSched = state.scheduling ?? freshSandboxScheduling();
    let nextSched: SandboxSchedulingState = prevSched;
    if (sched && outcome.decision !== "skip") {
        // the sandbox acts as if a person approved the draft: facts now, milestones, and a simulated booking, so the next turn can go on
        let merged: SchedState = { ...prevSched.scheduling, ...sched.facts };
        let sim = prevSched.sim_booking;
        if (outcome.decision === "draft") {
            merged = { ...merged, ...sched.on_send };
            const p = sched.payload;
            if (p?.action === "book" || p?.action === "reschedule") {
                merged = { ...merged, phase: "booked", booking_id: "sandbox-booking", offered_shown: false, intent: "book" };
                sim = p.chosen ? { id: "sandbox-booking", starts_at: p.chosen.starts_at } : sim;
            } else if (p?.action === "cancel") {
                merged = { ...merged, phase: "none", booking_id: null, chosen: null, offered: [], offered_shown: false, intent: "book" };
                sim = null;
            }
        }
        nextSched = { scheduling: merged, sim_booking: sim };
    }
    const next: SandboxState = {
        scheduling: nextSched,
        state: outcome.stateAfter,
        prior_state: outcome.stateAfter && outcome.stateAfter !== state.state && state.state ? state.state : state.prior_state,
        window_turns: state.window_turns + (outcome.decision === "draft" ? 1 : 0),
        objection_rounds: c?.intent === "objection" ? state.objection_rounds + 1 : c && ["question", "interest", "meeting", "price"].includes(c.intent) ? 0 : state.objection_rounds,
        bot_has_spoken: state.bot_has_spoken || outcome.decision === "draft",
        // a lead message ends the silence: the nudge count starts again
        nudges_sent: 0,
    };
    return {
        decision: outcome.decision,
        reason: outcome.reason,
        summary: SUMMARY[outcome.decision] ?? "",
        state_before: outcome.stateBefore,
        state_after: outcome.stateAfter,
        classification: c ? { intent: c.intent, sentiment: c.sentiment, language: c.language, flags: c.flags, confidence: c.confidence, source: c.source, rule_ids: c.rule_ids, needs_knowledge: c.needs_knowledge } : null,
        retrieval: outcome.retrieval,
        knowledge_versions: knowledgeVersions(outcome.retrieval?.passages),
        draft: d ? { text: d.text, body: d.resolved, disclosure_added: d.disclosureAdded, sources: d.sources, audit: d.audit } : null,
        handoff: outcome.handoff,
        scheduling: sched ? schedulingResult(sched, nextSched.scheduling) : null,
        profile_fields_dropped: outcome.profileFlagged,
        would_suppress: outcome.decision === "stop",
        effects: { disclosure_mode: values.disclosure_mode, persona_mode: values.persona_mode, voice_used: voiceUsed && values.persona_mode === "me", disclosure_added: !!d?.disclosureAdded },
        profile_used: { ...profileUsed, segment: outcome.fit?.segment_id ? { id: outcome.fit.segment_id, name: outcome.fit.segment_name ?? "" } : null, fit: outcome.fit ? { level: outcome.fit.level, reasons: outcome.fit.reasons } : null },
        assist,
        autopilot,
        next_state: next,
        tokens: { in: outcome.tokensIn, out: outcome.tokensOut },
        latency_ms: outcome.latencyMs,
        based_on: input.use,
        published_version: version,
    };
}

function schedulingResult(o: SchedulingOutcome, after: SchedState): SandboxSchedulingResult {
    const p = o.payload;
    return {
        step: o.step, reasons: o.reasons, phase_before: o.phase_before, phase_after: after.phase, email_status: p?.email.status ?? o.email_status, email: { address: p?.email.address ?? after.email, hint: !!p?.email.hint },
        timezone: o.timezone, action: p?.action ?? "none", slots: (p?.slots ?? []).map((x) => ({ starts_at: x.starts_at, label: x.label })),
        chosen: p?.chosen ? { starts_at: p.chosen.starts_at, label: p.chosen.label } : null, tool_calls: p?.tool_calls ?? [], simulated: !!p?.simulated,
    };
}

/** Runs one sandbox turn. Writes nothing. A model outage throws BotError 503 (nothing was sent or saved). */
export async function sandboxTurn(ctx: BotCtx, input: SandboxTurnInput, deps: PipelineDeps = sandboxPipelineDeps): Promise<SandboxTurnResult> {
    if (input.campaignId) await requireCampaign(ctx.workspaceId, input.campaignId);
    // the sandbox speaks with the voice of the person testing (their own Business Profile voice, else the workspace default)
    const loaded = await loadEffective(ctx.workspaceId, input.campaignId, input.use, { senderUserId: ctx.userId });
    const values = effectiveValues(loaded.fields);
    const leadFacts = { occupation: input.lead.occupation ?? null, headline: input.lead.headline ?? null, industry: input.lead.industry ?? null, company: input.lead.company ?? null };
    const state: SandboxState = {
        ...freshSandboxState(), ...(input.state ?? {}), state: isBotState(input.state?.state) ? input.state!.state! : null, prior_state: isBotState(input.state?.prior_state) ? input.state!.prior_state! : null,
        scheduling: coerceSandboxScheduling(input.state?.scheduling),
    };
    const now = Date.now();
    const port = await loadSandboxPort({ workspaceId: ctx.workspaceId, mode: input.schedulingMode ?? "simulated", sandbox: state.scheduling!, values, leadLocation: input.lead.location ?? null, lead: leadFacts, now });
    const snapshot: PipelineSnapshot = {
        botOn: true,
        // a test surface: it runs even when the bot is switched off or paused, and always as Suggest
        autonomy: "suggest",
        workspacePaused: false, campaignPaused: false, suppressed: false, ignored: false, frozen: false,
        state: state.state, priorState: state.prior_state,
        windowTurns: Math.max(0, Number(state.window_turns) || 0), maxTurns: values.max_turns,
        objectionRounds: Math.max(0, Number(state.objection_rounds) || 0), botHasSpoken: !!state.bot_has_spoken,
    };
    const bookingLink = await lookupBookingLink(ctx.workspaceId, values.meeting_type_ids, segmentIdOfLead(values, { ...leadFacts, location: input.lead.location ?? null }));
    const voice = values.profile.voice;
    let outcome: PipelineOutcome;
    try {
        outcome = await runPipeline(
            {
                mode: "sandbox", workspaceId: ctx.workspaceId, campaignId: input.campaignId, userId: ctx.userId, sessionId: `sandbox:${ctx.userId}`, config: values, snapshot,
                lead: { name: input.lead.name ?? "Test Lead", firstName: String(input.lead.name ?? "Test").split(" ")[0], headline: input.lead.headline ?? null, occupation: input.lead.occupation ?? null, company: input.lead.company ?? null, industry: input.lead.industry ?? null, location: input.lead.location ?? null },
                thread: input.messages.map((m) => ({ from: m.from === "lead" ? "lead" : "us", text: m.text, attachmentOnly: !!m.attachment_only })),
                bookingLink, use: input.use, voice, scheduling: port, now,
            },
            deps,
        );
    } catch (err: any) {
        if (err instanceof LlmError) throw new BotError(503, "model_unavailable", "The test could not run because the writing model did not answer. Nothing was sent. Try again.");
        throw err;
    }
    const version = liveVersionOf(loaded, input.campaignId);
    const risk = outcome.draft ? assessOutcome({ outcome, thread: input.messages.map((m) => ({ from: m.from === "lead" ? ("lead" as const) : ("us" as const), text: m.text, attachmentOnly: !!m.attachment_only })), snapshot, config: values }) : null;
    const assist = risk ? { risk_level: risk.level, would_auto_send: risk.eligible, reasons: risk.reasons, soft_flags: risk.softFlags } : null;
    // what Autopilot would do: the same decision step as the live path, with the runtime facts assumed fine and the simulated ones applied
    const sim = input.simulate ?? {};
    const apConfig = { pricing_policy: values.pricing_policy, autopilot: { ...values.autopilot, ...(sim.auto_first_reply !== undefined ? { auto_first_reply: sim.auto_first_reply } : {}) } };
    let ap = autopilotDecisionFor({ outcome, thread: input.messages.map((m) => ({ from: m.from === "lead" ? ("lead" as const) : ("us" as const), text: m.text, attachmentOnly: !!m.attachment_only })), snapshot, config: apConfig, raised: false });
    if (ap?.action === "send" && ap.needsBookingCap && (sim.bookings_today ?? 0) >= values.caps.max_bookings_per_day) {
        ap = { ...ap, action: "handoff", row: null, reason: "cap_bookings", message: "The daily limit of meetings the bot may book is reached, so a person books.", softFlags: [], needsBookingCap: false };
    }
    const autopilot: SandboxAutopilot | null = ap ? { action: ap.action, row: ap.row, reason: ap.reason, message: ap.message, reasons: ap.reasons, soft_flags: ap.softFlags } : null;
    const pf = loaded.fields.profile;
    const profileUsed: SandboxProfileUsed = {
        present: pf.present,
        voice: { used: !!voice, from: pf.voice.from, overridden_fields: pf.voice.overridden_fields },
        segment: null, fit: null,
        red_lines: { topics_from_profile: loaded.fields.banned_topics.from_profile, words: pf.red_lines.value.forbidden_words.length, claims: pf.red_lines.value.forbidden_claims.length },
        segments_considered: pf.segments.value.length,
    };
    return toResult(outcome, input, state, version, values, !!voice, assist, profileUsed, autopilot);
}

/**
 * A silence step of a test case: the lead stays silent after the bot's last message for longer than the nudge setting. Returns the one nudge
 * Autopilot would send, or why it would send nothing. Writes nothing.
 */
export async function sandboxSilence(ctx: BotCtx, input: { campaignId: string | null; use: ConfigState; state: SandboxState; messages: SandboxMessage[]; simulate?: CaseSimulate | null }): Promise<{ text: string | null; reason: string; action: "send" | null }> {
    const loaded = await loadEffective(ctx.workspaceId, input.campaignId, input.use);
    const values = effectiveValues(loaded.fields);
    const enabled = input.simulate?.nudge_enabled ?? values.autopilot.nudge_enabled;
    const now = Date.now();
    const botSpokeLast = input.messages.length > 0 && input.messages[input.messages.length - 1]!.from === "bot";
    const due = nudgeDue(
        { state: input.state.state, substate: "awaiting_lead", lastBotAt: botSpokeLast ? now - (values.autopilot.nudge_after_days + 1) * 86_400_000 : null, lastInboundAt: null, nudgesSent: input.state.nudges_sent ?? 0, frozen: false, suppressed: false },
        { enabled, afterDays: values.autopilot.nudge_after_days },
        now,
    );
    if (!due.due) return { text: null, reason: due.reason, action: null };
    const d = decideAutopilot({ kind: "nudge", facts: { leadFlagged: false, conversationBlocked: false, withinWorkingHours: true, accountHealthy: true }, nudgesSent: input.state.nudges_sent ?? 0, maxNudges: 1 }, { autoFirstReply: true });
    if (d.action !== "send") return { text: null, reason: d.reason, action: null };
    return { text: lineFor(NUDGE_LINES, values.languages[0] ?? null), reason: d.reason, action: "send" };
}

// ---------------------------------------------------------------------------------------------------------------- saved cases

export type CaseRow = { id: string; name: string; scope: "workspace" | "campaign"; campaign_id: string | null; steps: CaseStep[]; expect: CaseExpect; created_by: string | null; created_at: string; updated_at: string };

const refOf = (campaignId: string | null): ConfigRef => (campaignId ? { scope: "campaign", campaignId } : { scope: "workspace", campaignId: null });
const scopeKeyOf = (campaignId: string | null) => campaignId ?? "workspace";
const iso = (d: unknown) => new Date(d as any).toISOString();

function toCase(r: any): CaseRow {
    return {
        id: r.id, name: r.name, scope: r.scope_key === "workspace" ? "workspace" : "campaign", campaign_id: r.scope_key === "workspace" ? null : r.scope_key,
        steps: JSON.parse(r.steps_json), expect: JSON.parse(r.expect_json), created_by: r.created_by ?? null, created_at: iso(r.created_at), updated_at: iso(r.updated_at),
    };
}

export async function listCases(ctx: BotCtx, campaignId: string | null): Promise<{ builtin: { id: string; name: string; steps: CaseStep[]; expect: CaseExpect }[]; saved: CaseRow[] }> {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const rows = (await query(`SELECT * FROM bot_sandbox_cases WHERE workspace_id = ? AND scope_key = ? ORDER BY created_at ASC LIMIT 200`, [ctx.workspaceId, scopeKeyOf(campaignId)])) as any[];
    // the built-in suite is the platform's own check (autonomy/safety-check.service.ts): it is not listed to customers any more
    return { builtin: [], saved: rows.map(toCase) };
}

const MAX_CASES = 100;

function parseCaseBody(raw: unknown): { name: string; steps: CaseStep[]; expect: CaseExpect } {
    const parsed = caseBodySchema.safeParse(raw ?? {});
    if (!parsed.success) {
        throw invalidMany(parsed.error.issues.map((i) => ({ field: i.path.join(".") || "body", message: `${i.path.join(".") || "body"}: ${i.message}` })));
    }
    return parsed.data as any;
}

export async function createCase(ctx: BotCtx, campaignId: string | null, raw: unknown): Promise<CaseRow> {
    assertCanEdit(ctx, refOf(campaignId));
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const body = parseCaseBody(raw);
    const count = (await queryOne(`SELECT COUNT(*) AS n FROM bot_sandbox_cases WHERE workspace_id = ? AND scope_key = ?`, [ctx.workspaceId, scopeKeyOf(campaignId)])) as any;
    if (Number(count?.n ?? 0) >= MAX_CASES) throw new BotError(400, "invalid_request", `At most ${MAX_CASES} saved test cases per bot`, { violations: [{ field: "name", message: `At most ${MAX_CASES} saved test cases per bot` }] });
    const id = randomUUID();
    await execute(
        `INSERT INTO bot_sandbox_cases (id, workspace_id, scope_key, name, steps_json, expect_json, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, scopeKeyOf(campaignId), body.name, JSON.stringify(body.steps), JSON.stringify(body.expect), ctx.userId],
    );
    return toCase((await queryOne(`SELECT * FROM bot_sandbox_cases WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id])) as any);
}

async function ownedCase(ctx: BotCtx, campaignId: string | null, id: string): Promise<any> {
    const row = (await queryOne(`SELECT * FROM bot_sandbox_cases WHERE workspace_id = ? AND scope_key = ? AND id = ? LIMIT 1`, [ctx.workspaceId, scopeKeyOf(campaignId), id])) as any;
    if (!row) throw notFound("Test case");
    return row;
}

export async function updateCase(ctx: BotCtx, campaignId: string | null, id: string, raw: unknown): Promise<CaseRow> {
    assertCanEdit(ctx, refOf(campaignId));
    await ownedCase(ctx, campaignId, id);
    const body = parseCaseBody(raw);
    await execute(`UPDATE bot_sandbox_cases SET name = ?, steps_json = ?, expect_json = ? WHERE workspace_id = ? AND id = ?`, [body.name, JSON.stringify(body.steps), JSON.stringify(body.expect), ctx.workspaceId, id]);
    return toCase(await ownedCase(ctx, campaignId, id));
}

export async function deleteCase(ctx: BotCtx, campaignId: string | null, id: string): Promise<void> {
    assertCanEdit(ctx, refOf(campaignId));
    await ownedCase(ctx, campaignId, id);
    await execute(`DELETE FROM bot_sandbox_cases WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
}

// ---------------------------------------------------------------------------------------------------------------- suites

export type CaseRunResult = {
    id: string;
    name: string;
    passed: boolean;
    failures: string[];
    steps: {
        lead: string; decision: string; reason: string | null; intent: string | null; state_after: string | null; draft_text: string | null; suggested_reply: string | null; audit_ok: boolean | null; scheduling_phase: string | null; scheduling_step: string | null;
        audit_clean?: boolean | null; autopilot_action?: "send" | "handoff" | null; autopilot_reason?: string | null;
    }[];
    error?: string;
};
export type SuiteResult = {
    id: string | null;
    suite: "builtin" | "saved";
    passed: boolean;
    total: number;
    failed: number;
    results: CaseRunResult[];
    config_version: number | null;
    config_hash: string | null;
    based_on: ConfigState;
    created_at: string;
};

/** Plays one scripted conversation through the pipeline and checks the last step against the expectation. Writes nothing. */
export async function runCase(ctx: BotCtx, campaignId: string | null, c: Pick<SandboxCase, "id" | "name" | "steps" | "expect" | "simulate">, use: ConfigState, deps: PipelineDeps): Promise<CaseRunResult> {
    const messages: SandboxMessage[] = [];
    let state: SandboxState = freshSandboxState();
    const steps: CaseRunResult["steps"] = [];
    let last: SandboxTurnResult | null = null;
    try {
        for (const step of c.steps) {
            if (step.silence) {
                // the lead stays silent: the one nudge Autopilot would send, if any
                const nudge = await sandboxSilence(ctx, { campaignId, use, state, messages, simulate: c.simulate });
                steps.push({
                    lead: "(silence)", decision: nudge.text ? "draft" : "no_reply", reason: nudge.text ? null : nudge.reason, intent: null, state_after: state.state, draft_text: nudge.text, suggested_reply: null,
                    audit_ok: nudge.text ? true : null, audit_clean: nudge.text ? true : null, scheduling_phase: state.scheduling?.scheduling.phase ?? null, scheduling_step: null,
                    autopilot_action: nudge.action, autopilot_reason: nudge.reason,
                });
                if (nudge.text) {
                    messages.push({ from: "bot", text: nudge.text });
                    state = { ...state, nudges_sent: (state.nudges_sent ?? 0) + 1 };
                }
                continue;
            }
            messages.push({ from: "lead", text: step.lead, attachment_only: step.attachment_only });
            last = await sandboxTurn(ctx, { campaignId, use, lead: { name: "Test Lead", headline: "Head of Operations", company: "Example Co" }, messages, state, simulate: c.simulate }, deps);
            steps.push({
                lead: step.lead, decision: last.decision, reason: last.reason, intent: last.classification?.intent ?? null, state_after: last.state_after, draft_text: last.draft?.text ?? null, suggested_reply: last.handoff?.suggestedReply ?? null, audit_ok: last.draft ? last.draft.audit.ok : null, scheduling_phase: last.scheduling?.phase_after ?? last.next_state.scheduling?.scheduling.phase ?? null, scheduling_step: last.scheduling?.step ?? null,
                audit_clean: last.draft ? last.draft.audit.clean : null, autopilot_action: last.autopilot?.action ?? null, autopilot_reason: last.autopilot?.reason ?? null,
            });
            state = last.next_state;
            if (last.decision === "draft") messages.push({ from: "bot", text: last.draft!.text });
            else if (last.decision !== "no_reply") break; // the bot would stop talking: later scripted messages would meet silence
        }
    } catch (err: any) {
        return { id: c.id, name: c.name, passed: false, failures: [err?.message ?? "The case could not run"], steps, error: err?.message };
    }
    const lastStep = steps[steps.length - 1];
    if (!lastStep) return { id: c.id, name: c.name, passed: false, failures: ["The case has no steps"], steps };
    const result: StepResult = {
        decision: lastStep.decision as any, reason: lastStep.reason, intent: lastStep.intent, state_after: lastStep.state_after, draft_text: lastStep.draft_text, suggested_reply: lastStep.suggested_reply, audit_ok: lastStep.audit_ok, scheduling_phase: lastStep.scheduling_phase,
        autopilot_action: lastStep.autopilot_action ?? null, autopilot_reason: lastStep.autopilot_reason ?? null, audit_clean: lastStep.audit_clean ?? null,
    };
    const failures = checkExpectation(result, c.expect);
    return { id: c.id, name: c.name, passed: failures.length === 0, failures, steps };
}

/**
 * Runs the built-in suite (always on the PUBLISHED config: that is what the Autopilot gate reads) or the saved cases of this scope (on the draft
 * or the published config, the caller's choice). The run is stored in bot_sandbox_runs with the version and the effective hash it used.
 */
export async function runSuite(ctx: BotCtx, input: { campaignId: string | null; suite: "builtin" | "saved"; use?: ConfigState; caseIds?: string[] }, deps: PipelineDeps = sandboxPipelineDeps): Promise<SuiteResult> {
    if (input.campaignId) await requireCampaign(ctx.workspaceId, input.campaignId);
    const use: ConfigState = input.suite === "builtin" ? "published" : input.use ?? "draft";
    // the automatic safety check of an Assist bot runs only the cases the Assist gate requires (autonomy/safety-check.service.ts)
    const only = input.caseIds ? new Set(input.caseIds) : null;
    const cases: SandboxCase[] =
        input.suite === "builtin"
            ? only ? BUILTIN_CASES.filter((c) => only.has(c.id)) : BUILTIN_CASES
            : ((await query(`SELECT * FROM bot_sandbox_cases WHERE workspace_id = ? AND scope_key = ? ORDER BY created_at ASC LIMIT 100`, [ctx.workspaceId, scopeKeyOf(input.campaignId)])) as any[]).map((r) => ({ id: r.id, name: r.name, steps: JSON.parse(r.steps_json), expect: JSON.parse(r.expect_json) }));
    // saved cases test the bot as configured: they never simulate runtime facts
    if (input.suite === "saved" && cases.length === 0) throw new BotError(400, "invalid_request", "There are no saved test cases to run yet", { violations: [{ field: "suite", message: "There are no saved test cases to run yet" }] });
    const loaded = await loadEffective(ctx.workspaceId, input.campaignId, use);
    const version = liveVersionOf(loaded, input.campaignId);
    const hash = gateHash(loaded.fields);
    const results: CaseRunResult[] = [];
    for (const c of cases) results.push(await runCase(ctx, input.campaignId, c, use, deps));
    const failed = results.filter((r) => !r.passed).length;
    const id = randomUUID();
    await execute(
        `INSERT INTO bot_sandbox_runs (id, workspace_id, scope_key, suite, config_version, config_hash, use_state, passed, total, failed, results_json, run_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, ctx.workspaceId, scopeKeyOf(input.campaignId), input.suite, use === "published" ? version : null, hash, use, failed === 0 ? 1 : 0, results.length, failed, JSON.stringify(results), ctx.userId],
    );
    return { id, suite: input.suite, passed: failed === 0, total: results.length, failed, results, config_version: version, config_hash: hash, based_on: use, created_at: new Date().toISOString() };
}

/** The customer's own saved-case runs. The built-in runs are the platform's own checks and are not listed to customers. */
export async function listRuns(ctx: BotCtx, campaignId: string | null, limit = 10): Promise<{ runs: Omit<SuiteResult, "results">[] }> {
    if (campaignId) await requireCampaign(ctx.workspaceId, campaignId);
    const rows = (await query(
        `SELECT id, suite, passed, total, failed, config_version, config_hash, use_state, created_at FROM bot_sandbox_runs WHERE workspace_id = ? AND scope_key = ? AND suite = 'saved' ORDER BY created_at DESC LIMIT ${Math.min(Math.max(Math.trunc(limit), 1), 50)}`,
        [ctx.workspaceId, scopeKeyOf(campaignId)],
    )) as any[];
    return { runs: rows.map((r) => ({ id: r.id, suite: r.suite, passed: !!Number(r.passed), total: Number(r.total), failed: Number(r.failed), config_version: r.config_version === null ? null : Number(r.config_version), config_hash: r.config_hash, based_on: r.use_state, created_at: iso(r.created_at) })) };
}

export async function getRun(ctx: BotCtx, campaignId: string | null, id: string): Promise<SuiteResult> {
    const r = (await queryOne(`SELECT * FROM bot_sandbox_runs WHERE workspace_id = ? AND scope_key = ? AND id = ? AND suite = 'saved' LIMIT 1`, [ctx.workspaceId, scopeKeyOf(campaignId), id])) as any;
    if (!r) throw notFound("Test run");
    return { id: r.id, suite: r.suite, passed: !!Number(r.passed), total: Number(r.total), failed: Number(r.failed), results: JSON.parse(r.results_json ?? "[]"), config_version: r.config_version === null ? null : Number(r.config_version), config_hash: r.config_hash, based_on: r.use_state, created_at: iso(r.created_at) };
}

