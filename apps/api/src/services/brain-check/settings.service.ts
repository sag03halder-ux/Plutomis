/**
 * Brain settings and the model budget (migration 68). The Brain Check and "Fill from your SOPs" call the model only through a meter:
 *   - a run (or a fill) may make at most `run_max_calls` (`fill_max_calls`) calls
 *   - the workspace may make at most `day_max_calls` calls and `day_max_tokens` tokens per UTC day, counted in brain_model_usage
 * When the day is used up the state is "exhausted": model checks and fills say so and do nothing; the deterministic checks keep running.
 * All limits have defaults and an allowed range (lib/brain-check.ts); they are not part of the limits registry of the LinkedIn protections.
 */
import { execute, queryOne } from "@plutomis/db";
import { BRAIN_BUDGET_RANGES, budgetState, resolveBudget, type BudgetLimits, type BudgetState } from "../../lib/brain-check.js";
import { BrainError, iso, requireAdmin, type BrainCtx } from "./common.js";

export type BrainSettings = {
    model_checks_enabled: boolean;
    weekly_enabled: boolean;
    budget: BudgetLimits;
    overrides: Partial<Record<keyof BudgetLimits, number | null>>;
    dirty_at: string | null;
    last_weekly_at: string | null;
};

const today = () => new Date().toISOString().slice(0, 10);

export async function getSettings(workspaceId: string): Promise<BrainSettings> {
    const r = (await queryOne(`SELECT * FROM brain_check_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId])) as any;
    const overrides = { run_max_calls: r?.run_max_calls ?? null, fill_max_calls: r?.fill_max_calls ?? null, day_max_calls: r?.day_max_calls ?? null, day_max_tokens: r?.day_max_tokens ?? null };
    return {
        model_checks_enabled: Boolean(r?.model_checks_enabled),
        weekly_enabled: r ? Boolean(r.weekly_enabled) : true,
        budget: resolveBudget(overrides),
        overrides,
        dirty_at: iso(r?.dirty_at),
        last_weekly_at: iso(r?.last_weekly_at),
    };
}

export async function updateSettings(ctx: BrainCtx, body: Partial<{ model_checks_enabled: boolean; weekly_enabled: boolean } & Record<keyof BudgetLimits, number | null>>) {
    requireAdmin(ctx, "change the Brain check settings");
    const violations: { field: string; message: string }[] = [];
    for (const k of Object.keys(BRAIN_BUDGET_RANGES) as (keyof BudgetLimits)[]) {
        const v = (body as any)[k];
        if (v === undefined || v === null) continue;
        const r = BRAIN_BUDGET_RANGES[k];
        if (!Number.isInteger(v) || v < r.min || v > r.max) violations.push({ field: k, message: `${k} must be a whole number from ${r.min} to ${r.max}` });
    }
    if (violations.length) throw new BrainError(400, "invalid_request", violations.map((v) => v.message).join("; "), { violations });
    const cur = await getSettings(ctx.workspaceId);
    const pick = (k: keyof BudgetLimits) => ((body as any)[k] === undefined ? cur.overrides[k] ?? null : (body as any)[k]);
    await execute(
        `INSERT INTO brain_check_settings (workspace_id, model_checks_enabled, weekly_enabled, run_max_calls, fill_max_calls, day_max_calls, day_max_tokens, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE model_checks_enabled = VALUES(model_checks_enabled), weekly_enabled = VALUES(weekly_enabled), run_max_calls = VALUES(run_max_calls),
           fill_max_calls = VALUES(fill_max_calls), day_max_calls = VALUES(day_max_calls), day_max_tokens = VALUES(day_max_tokens), updated_by = VALUES(updated_by)`,
        [
            ctx.workspaceId, (body.model_checks_enabled ?? cur.model_checks_enabled) ? 1 : 0, (body.weekly_enabled ?? cur.weekly_enabled) ? 1 : 0,
            pick("run_max_calls"), pick("fill_max_calls"), pick("day_max_calls"), pick("day_max_tokens"), ctx.userId,
        ],
    );
    return getSettings(ctx.workspaceId);
}

export async function usageToday(workspaceId: string): Promise<{ calls: number; tokens: number }> {
    const r = (await queryOne(`SELECT calls, tokens_in, tokens_out FROM brain_model_usage WHERE workspace_id = ? AND day = ? LIMIT 1`, [workspaceId, today()])) as any;
    return { calls: Number(r?.calls ?? 0), tokens: Number(r?.tokens_in ?? 0) + Number(r?.tokens_out ?? 0) };
}

export async function recordUsage(workspaceId: string, tokensIn: number, tokensOut: number): Promise<void> {
    await execute(
        `INSERT INTO brain_model_usage (workspace_id, day, calls, tokens_in, tokens_out) VALUES (?, ?, 1, ?, ?)
         ON DUPLICATE KEY UPDATE calls = calls + 1, tokens_in = tokens_in + VALUES(tokens_in), tokens_out = tokens_out + VALUES(tokens_out)`,
        [workspaceId, today(), Math.max(0, Math.floor(tokensIn)), Math.max(0, Math.floor(tokensOut))],
    );
}

export type BudgetView = { state: BudgetState; limits: BudgetLimits; used: { calls: number; tokens: number }; resets_at: string };
export async function budgetView(workspaceId: string): Promise<BudgetView> {
    const s = await getSettings(workspaceId);
    const used = await usageToday(workspaceId);
    const tomorrow = new Date(`${today()}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    return { state: budgetState(s.budget, used), limits: s.budget, used, resets_at: tomorrow.toISOString() };
}

export class BudgetError extends Error {
    kind: "run" | "day";
    constructor(kind: "run" | "day", message: string) {
        super(message);
        this.name = "BudgetError";
        this.kind = kind;
    }
}

/** Counts the calls of one run and refuses the next one when the run's or the day's budget is used up. */
export type Meter = {
    calls: number;
    tokensIn: number;
    tokensOut: number;
    before(): Promise<void>;
    after(tokensIn: number, tokensOut: number): Promise<void>;
};

export async function createMeter(workspaceId: string, maxCalls: number): Promise<Meter> {
    const settings = await getSettings(workspaceId);
    const m: Meter = {
        calls: 0, tokensIn: 0, tokensOut: 0,
        async before() {
            if (m.calls >= maxCalls) throw new BudgetError("run", `This run already made its ${maxCalls} model calls`);
            if (budgetState(settings.budget, await usageToday(workspaceId)) === "exhausted") throw new BudgetError("day", "The daily model budget for the Brain is used up");
        },
        async after(tin, tout) {
            m.calls += 1;
            m.tokensIn += Math.max(0, tin);
            m.tokensOut += Math.max(0, tout);
            await recordUsage(workspaceId, tin, tout);
        },
    };
    return m;
}

