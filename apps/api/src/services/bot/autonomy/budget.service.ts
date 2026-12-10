/**
 * The workspace's daily model budget (migration 54, bot_budget_daily). Usage is added after every turn that called a model (live turns
 * only: the sandbox is the owner's own testing and has its own per-turn budget). `checkBudget` is read before a turn:
 *
 *   ok         nothing changes
 *   exhausted  drafts only (no auto-send); the owner is told once per day
 *   blocked    the turn does not call a model: it becomes a handoff so a person answers
 */
import { execute, queryOne } from "@plutomis/db";
import { budgetState, budgetUsedShare, type BudgetState, type WorkspaceBudgetLimits, type WorkspaceBudgetUsage } from "../../../lib/bot-budget.js";
import { notifyOwners } from "../bot-notify.js";
import { recordAutonomyEvent } from "./events.service.js";
import { budgetLimitsOf, getAssistSettings } from "./settings.service.js";

export type BudgetStatus = {
    state: BudgetState;
    usage: WorkspaceBudgetUsage & { turns: number };
    limits: WorkspaceBudgetLimits;
    used_share: number;
    resets_at: string;
    notified: boolean;
};

const tomorrowUtc = () => {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
};

export async function checkBudget(workspaceId: string): Promise<BudgetStatus> {
    const settings = await getAssistSettings(workspaceId);
    const limits = budgetLimitsOf(settings);
    const row = (await queryOne(`SELECT calls, tokens_in, tokens_out, turns, exhausted_notified_at FROM bot_budget_daily WHERE workspace_id = ? AND day = UTC_DATE() LIMIT 1`, [workspaceId])) as any;
    const usage = { calls: Number(row?.calls ?? 0), tokensIn: Number(row?.tokens_in ?? 0), tokensOut: Number(row?.tokens_out ?? 0), turns: Number(row?.turns ?? 0) };
    return { state: budgetState(usage, limits), usage, limits, used_share: budgetUsedShare(usage, limits), resets_at: tomorrowUtc(), notified: !!row?.exhausted_notified_at };
}

/** Adds the usage of one turn. Atomic (one upsert). */
export async function recordUsage(workspaceId: string, u: { calls: number; tokensIn: number; tokensOut: number }): Promise<void> {
    if (u.calls <= 0 && u.tokensIn <= 0 && u.tokensOut <= 0) return;
    await execute(
        `INSERT INTO bot_budget_daily (workspace_id, day, calls, tokens_in, tokens_out, turns) VALUES (?, UTC_DATE(), ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE calls = calls + VALUES(calls), tokens_in = tokens_in + VALUES(tokens_in), tokens_out = tokens_out + VALUES(tokens_out), turns = turns + 1`,
        [workspaceId, Math.max(0, Math.trunc(u.calls)), Math.max(0, Math.trunc(u.tokensIn)), Math.max(0, Math.trunc(u.tokensOut))],
    );
}

/** Tells the owners the budget is used up, once per day. Returns true only for the caller that sent it. Never throws. */
export async function notifyExhaustedOnce(workspaceId: string, status: BudgetStatus, log?: any): Promise<boolean> {
    try {
        const res = await execute(`UPDATE bot_budget_daily SET exhausted_notified_at = NOW(3) WHERE workspace_id = ? AND day = UTC_DATE() AND exhausted_notified_at IS NULL`, [workspaceId]);
        if ((res?.affectedRows ?? 0) !== 1) return false;
        await recordAutonomyEvent({ workspaceId, kind: "budget_exhausted", detail: { calls: status.usage.calls, tokens: status.usage.tokensIn + status.usage.tokensOut, limits: status.limits } });
        await notifyOwners(
            workspaceId,
            {
                type: "bot_budget_exhausted",
                title: "The bot's daily model budget is used up",
                body: "Replies are drafts only until tomorrow (UTC): nothing is sent by itself. You can raise the budget on the Bot page.",
                actionUrl: "/bot",
            },
            log,
        );
        return true;
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[BOT] budget notice failed");
        return false;
    }
}
