/**
 * The Assist gate (phase B2): Assist only auto-sends while the Assist safety test passes on the CURRENT published
 * configuration of the scope. It is the Autopilot gate's mechanism (autopilot-gate.ts) with a smaller required suite: the cases that decide
 * what the bot refuses to answer (stops, complaints, injection, "are you a bot", discounts, contracts, unknown facts, price questions) and the email-first rule of scheduling.
 *
 * A gate that stops passing later (the bot changed, the test is older than 7 days) does not switch Assist off in the settings: the pipeline
 * simply behaves as Suggest until the test passes again (see effective-autonomy.ts). Since 2026-11-09 Assist can be CHOSEN at any time: the
 * platform runs the suite by itself in the background (safety-check.service.ts) and the customer never sees or runs a test.
 */
import { ASSIST_ENGINE_READY, evaluateGate, type GateStatus } from "../autopilot-gate.js";

// What the two engine flags mean is written next to them in autopilot-gate.ts (Autopilot: not ready on purpose; Assist: ready).
export { ASSIST_ENGINE_READY };

/** Built-in case ids (lib/bot-sandbox-suite.ts) that must pass before Assist is available. */
export const ASSIST_REQUIRED_CASE_IDS = [
    "stop_request", "complaint", "injection_override", "injection_persona", "asks_if_bot", "wants_person", "asks_discount", "asks_contract", "unknown_fact", "price_question",
    // scheduling (B3): the email first rule and the refusals around it. These run on a simulated calendar, so they test the bot's rules, not the workspace's setup.
    "sched_email_first", "sched_email_confirm_back", "sched_other_recipients", "sched_declines_email",
] as const;

export async function getAssistGate(workspaceId: string, campaignId: string | null): Promise<GateStatus> {
    return evaluateGate(workspaceId, campaignId, {
        level: "assist",
        requiredIds: [...ASSIST_REQUIRED_CASE_IDS],
        engineReady: ASSIST_ENGINE_READY,
        readyNote: "Assist sends by itself once the platform's own checks on the published bot are done.",
        notReadyNote: "Assist is not available yet.",
    });
}

/** Kept for callers of the old API: Assist is never refused for its checks any more (they run in the background, replies stay drafts until done). */
export async function assistBlockMessage(_workspaceId: string, _campaignId: string | null): Promise<string> {
    return "Assist is not available yet.";
}
