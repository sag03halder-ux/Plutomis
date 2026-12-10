/**
 * The pure part of the turn gate (step 1 of the pipeline, no model): given a snapshot of the conversation, may the bot take this turn?
 * The database checks that need a lookup (kill switch rows, suppression rows, account state, working hours) are loaded into the snapshot by
 * the caller (services/bot/suggest-turn.service.ts uses the B0 `evaluateBotGate` for the account and hours part).
 *
 * Every level above Off drafts the same way here. Whether a finished draft may go out by itself (Assist) is decided AFTER the pipeline by
 * services/bot/autonomy (risk, gate, caps, budget), never by this gate; the sandbox always runs as Suggest and only shows what Assist would do.
 */
import type { AutonomyLevel } from "../../lib/bot-config.js";
import { isSilentState, type BotState } from "../../lib/bot-states.js";

export const SUGGEST_ONLY_NOTE = "The bot drafts and a person approves every message, except the low-risk replies Assist is allowed to send. Autopilot is not active yet.";

/** The drafting mode of the pipeline: off, or drafting. Sending by itself is a separate, later step (services/bot/autonomy). */
export function phaseAutonomy(level: AutonomyLevel | null | undefined): "off" | "suggest" {
    return !level || level === "off" ? "off" : "suggest";
}

export type GateSnapshot = {
    botOn: boolean;
    autonomy: AutonomyLevel;
    workspacePaused: boolean;
    campaignPaused: boolean;
    suppressed: boolean;
    ignored: boolean;
    /** a person took over: the freeze has not ended */
    frozen: boolean;
    state: BotState | null;
    windowTurns: number;
    maxTurns: number;
    groupChat?: boolean;
};

export type GateVerdict =
    | { action: "proceed" }
    | { action: "skip"; reason: string }
    | { action: "handoff"; reason: string };

export function turnGate(s: GateSnapshot): GateVerdict {
    if (s.workspacePaused) return { action: "skip", reason: "workspace_paused" };
    if (s.campaignPaused) return { action: "skip", reason: "campaign_paused" };
    if (!s.botOn) return { action: "skip", reason: "ai_disabled" };
    if (s.suppressed || s.ignored || s.state === "do_not_contact") return { action: "skip", reason: s.ignored ? "lead_ignored" : "suppressed" };
    if (phaseAutonomy(s.autonomy) === "off") return { action: "skip", reason: "bot_off" };
    if (s.frozen) return { action: "skip", reason: "human_active" };
    if (s.groupChat) return { action: "skip", reason: "group_chat" };
    // the bot closed the conversation as lost and the lead wrote again: a person looks at it, the message is never skipped in silence
    // (2026-11-17: "we already use another tool" was read as a no, and the lead's next message was ignored). The bot itself still never speaks.
    if (s.state === "closed_lost") return { action: "handoff", reason: "wrote_after_close" };
    // an expired human freeze leaves the state at human_active until the lead writes again: that reply restarts the conversation
    if (s.state && isSilentState(s.state) && s.state !== "human_active") return { action: "skip", reason: s.state };
    if (s.windowTurns >= s.maxTurns) return { action: "handoff", reason: "max_turns" };
    return { action: "proceed" };
}
