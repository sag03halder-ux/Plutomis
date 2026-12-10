import { COMMUNITY_LIMITS } from "../../../lib/edition.js";
/**
 * The level the pipeline really runs at for a campaign, as opposed to the level that is configured. A level above Suggest only sends by itself
 * while every one of its conditions holds; when one fails the campaign behaves as the next lower level that still holds (never by changing the
 * stored setting) and the reasons are shown.
 *
 *   Assist     engine     BOT_ASSIST=off in the environment is a global kill switch
 *              gate       the Assist safety test passed on the CURRENT published bot of the campaign within 7 days
 *   Autopilot  engine     the BOT_AUTOPILOT switch names the workspace (off by default: then a stored Autopilot behaves as Suggest, exactly as
 *                         before B4, with no hold reason)
 *              gate       the FULL built-in safety test passed on the CURRENT published bot of the campaign within 7 days. A gate that stops
 *                         passing (the bot was changed and published, or the test is older than 7 days) drops the campaign to Assist when the
 *                         Assist gate still passes, else to Suggest
 *   both       pause      no bad-marks pause is active for the campaign (automatic sending paused, drafts continue)
 *              budget     the workspace's daily model budget is not used up (degrades to Suggest)
 *              account    the LinkedIn account of the turn was not downgraded after a restriction signal (account-switches.service.ts)
 *
 * The campaign pause, the workspace pause, the account kill switch, suppression, takeover and the stop handling are not here: they stop the bot
 * itself (turn gate and send gate).
 */
import type { AutonomyLevel } from "../../../lib/bot-config.js";
import { ASSIST_ENGINE_READY, getAssistGate } from "./assist-gate.js";
import { getActiveAssistPause } from "./assist-pause.service.js";
import { checkBudget, type BudgetStatus } from "./budget.service.js";
import { autopilotEngineOn } from "./autopilot-flag.js";
import { getAccountSwitch } from "./account-switches.service.js";
import { CHECKS_PENDING_MESSAGE } from "../autopilot-gate.js";

export type HoldCode = "engine_off" | "gate" | "autopilot_gate" | "assist_paused" | "budget" | "account_restricted";

export type EffectiveAutonomy = {
    configured: AutonomyLevel;
    /** what runs: `assist` or `autopilot` only when that level may send by itself */
    running: "off" | "suggest" | "assist" | "autopilot";
    hold_reasons: { code: HoldCode; message: string }[];
    budget: BudgetStatus;
};

export const assistEnabledByEnv = (env: NodeJS.ProcessEnv = process.env) => String(env.BOT_ASSIST ?? "on").toLowerCase() !== "off";

// the Assist wording is the one shown before B4 (unchanged); Autopilot gets its own
const PAUSE_MESSAGE: Record<"assist" | "autopilot", string> = {
    assist: "Assist is paused for this campaign after replies were marked bad. A person resumes it.",
    autopilot: "Automatic sending is paused for this campaign after replies were marked bad. A person resumes it.",
};
const BUDGET_MESSAGE = "The daily model budget is used up, so replies are drafts only until tomorrow.";

export async function resolveEffectiveAutonomy(workspaceId: string, campaignId: string, configured: AutonomyLevel, opts: { accountRef?: string | null } = {}): Promise<EffectiveAutonomy> {
    const budget = await checkBudget(workspaceId);
    const base = configured === "off" ? "off" : "suggest";
    if (configured !== "assist" && configured !== "autopilot") return { configured, running: base, hold_reasons: [], budget };
    // the engine switch off: a stored Autopilot behaves as Suggest, exactly as before B4
    if (configured === "autopilot" && !autopilotEngineOn(workspaceId)) return { configured, running: "suggest", hold_reasons: [], budget };

    // holds that stop every automatic send (Assist and Autopilot alike)
    const common: EffectiveAutonomy["hold_reasons"] = [];
    if (await getActiveAssistPause(workspaceId, campaignId)) common.push({ code: "assist_paused", message: PAUSE_MESSAGE[configured] });
    if (budget.state !== "ok") common.push({ code: "budget", message: BUDGET_MESSAGE });
    if (opts.accountRef) {
        const sw = await getAccountSwitch(workspaceId, opts.accountRef);
        if (sw.suggest_only) common.push({ code: "account_restricted", message: "LinkedIn showed a restriction signal for this account, so the bot only drafts until a person switches automatic sending back on." });
    }

    const assistHolds = async (): Promise<EffectiveAutonomy["hold_reasons"]> => {
        const hold: EffectiveAutonomy["hold_reasons"] = [];
        if (!ASSIST_ENGINE_READY || !assistEnabledByEnv()) hold.push({ code: "engine_off", message: "Assist is switched off for the whole platform." });
        const gate = await getAssistGate(workspaceId, campaignId);
        if (!gate.passed) hold.push({ code: "gate", message: CHECKS_PENDING_MESSAGE });
        return hold;
    };

    if (configured === "assist") {
        const hold = [...(await assistHolds()), ...common];
        return { configured, running: hold.length === 0 ? "assist" : "suggest", hold_reasons: hold, budget };
    }

    // Autopilot
    const { getAutopilotGate } = await import("../autopilot-gate.js");
    const gate = await getAutopilotGate(workspaceId, campaignId);
    const hold: EffectiveAutonomy["hold_reasons"] = [];
    if (!gate.passed) hold.push({ code: "autopilot_gate", message: CHECKS_PENDING_MESSAGE });
    hold.push(...common);
    if (hold.length === 0) return { configured, running: "autopilot", hold_reasons: [], budget };
    // only the Autopilot gate failed: the campaign behaves as Assist while the Assist gate still passes
    if (common.length === 0) {
        const lower = await assistHolds();
        if (lower.length === 0) return { configured, running: "assist", hold_reasons: hold, budget };
        return { configured, running: "suggest", hold_reasons: [...hold, ...lower], budget };
    }
    return { configured, running: "suggest", hold_reasons: hold, budget };
}

/** Whether Autopilot really runs for the campaign right now (engine on, Autopilot chosen and published, gate, no pause, budget). Never throws. */
export async function campaignRunsAutopilot(workspaceId: string, campaignId: string): Promise<boolean> {
    if (!COMMUNITY_LIMITS.aiSdr) return false;
    if (!autopilotEngineOn(workspaceId)) return false;
    try {
        const { loadEffective } = await import("../config.service.js");
        const loaded = await loadEffective(workspaceId, campaignId, "published");
        if (loaded.fields.autonomy_level.value !== "autopilot") return false;
        return (await resolveEffectiveAutonomy(workspaceId, campaignId, "autopilot")).running === "autopilot";
    } catch {
        return false;
    }
}
