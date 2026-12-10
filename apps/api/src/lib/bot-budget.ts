/**
 * Model budgets of the bot (phase B2). Pure functions, no I/O.
 *
 * Per turn: at most N model calls and a token ceiling in and out (a turn that would go over is handed to a person instead of looping).
 * Per workspace per day: a call budget and a token budget with three states.
 *
 *   ok          under the budget: the bot works as configured
 *   exhausted   the daily budget is used up: drafts only (nothing is sent by itself) and the owner is told once
 *   blocked     twice the budget: no more model calls today, new replies go to a person as handoffs
 *
 * The first step down never leaves a lead unanswered without anyone knowing: a person still gets a draft to approve. The hard stop only
 * exists so a runaway campaign cannot spend without limit.
 */
import { resolveLimit } from "@plutomis/shared-constants";

export const HARD_STOP_FACTOR = 2;

export type TurnBudget = { maxCalls: number; maxTokensIn: number; maxTokensOut: number };

export function defaultTurnBudget(env: NodeJS.ProcessEnv = process.env): TurnBudget {
    const n = (v: string | undefined) => (v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
    return {
        maxCalls: resolveLimit("bot.calls_per_turn", n(env.BOT_TURN_MAX_CALLS)).value,
        // about 10,000 tokens is a typical grounded turn (research/ai-sales-bot-design.md section 9.3): the ceilings leave room for one retry
        maxTokensIn: n(env.BOT_TURN_MAX_TOKENS_IN) ?? 24_000,
        maxTokensOut: n(env.BOT_TURN_MAX_TOKENS_OUT) ?? 5_000,
    };
}

export class TurnBudgetError extends Error {
    kind: "calls" | "tokens_in" | "tokens_out";
    constructor(kind: TurnBudgetError["kind"], message: string) {
        super(message);
        this.name = "TurnBudgetError";
        this.kind = kind;
    }
}

export type TurnMeter = {
    calls: number;
    tokensIn: number;
    tokensOut: number;
    /** throws TurnBudgetError when another call may not start */
    beforeCall(estimatedTokensIn: number): void;
    /** the output ceiling the next call may use */
    outputRoom(wanted: number): number;
    afterCall(tokensIn: number, tokensOut: number): void;
};

/** Rough token estimate of a message list (4 characters a token): only used to refuse a call that cannot fit, usage comes from the provider. */
export const estimateTokens = (messages: { content: string }[]) => Math.ceil(messages.reduce((n, m) => n + String(m.content ?? "").length, 0) / 4);

export function createTurnMeter(budget: TurnBudget): TurnMeter {
    const meter: TurnMeter = {
        calls: 0,
        tokensIn: 0,
        tokensOut: 0,
        beforeCall(estimatedTokensIn) {
            if (meter.calls >= budget.maxCalls) throw new TurnBudgetError("calls", `The turn used its ${budget.maxCalls} model calls`);
            if (meter.tokensIn + estimatedTokensIn > budget.maxTokensIn) throw new TurnBudgetError("tokens_in", "The turn would read more than its token budget");
            if (meter.tokensOut >= budget.maxTokensOut) throw new TurnBudgetError("tokens_out", "The turn wrote as much as its token budget allows");
        },
        outputRoom(wanted) {
            return Math.max(1, Math.min(wanted, budget.maxTokensOut - meter.tokensOut));
        },
        afterCall(tokensIn, tokensOut) {
            meter.calls += 1;
            meter.tokensIn += Math.max(0, tokensIn);
            meter.tokensOut += Math.max(0, tokensOut);
            // a call that already went over is reported on the next beforeCall; nothing is thrown after the fact so its answer is not lost
        },
    };
    return meter;
}

export type WorkspaceBudgetLimits = { dailyCalls: number; dailyTokens: number };
export type WorkspaceBudgetUsage = { calls: number; tokensIn: number; tokensOut: number };
export type BudgetState = "ok" | "exhausted" | "blocked";

/** Limits of a workspace: its own setting clamped into the registry range, or the registry default. */
export function workspaceBudgetLimits(own: { dailyCalls?: number | null; dailyTokens?: number | null } = {}): WorkspaceBudgetLimits {
    return {
        dailyCalls: resolveLimit("bot.daily_calls_per_workspace", own.dailyCalls ?? null).value,
        dailyTokens: resolveLimit("bot.daily_tokens_per_workspace", own.dailyTokens ?? null).value,
    };
}

export function budgetState(usage: WorkspaceBudgetUsage, limits: WorkspaceBudgetLimits): BudgetState {
    const tokens = usage.tokensIn + usage.tokensOut;
    if (usage.calls >= limits.dailyCalls * HARD_STOP_FACTOR || tokens >= limits.dailyTokens * HARD_STOP_FACTOR) return "blocked";
    if (usage.calls >= limits.dailyCalls || tokens >= limits.dailyTokens) return "exhausted";
    return "ok";
}

/** Share of the budget used, 0 to 1+ (the larger of calls and tokens), for the Bot page. */
export function budgetUsedShare(usage: WorkspaceBudgetUsage, limits: WorkspaceBudgetLimits): number {
    return Math.max(usage.calls / limits.dailyCalls, (usage.tokensIn + usage.tokensOut) / limits.dailyTokens);
}
