/**
 * Workspace level knobs of Assist and the guard rails (migration 54, bot_assist_settings): the share of auto-sent replies that is also
 * copied to the sampled list, how many bad marks pause Assist for a campaign, the daily model budget and the anomaly thresholds.
 * A missing row or a null column means the default (limits registry, lib/bot-anomaly.ts). Owners and admins change them.
 */
import { execute, queryOne } from "@plutomis/db";
import { z } from "zod";
import { forbidden, invalidMany } from "../errors.js";
import { zodViolations } from "../../../lib/limits-zod.js";
import type { BotCtx } from "../config-store.js";
import { isAdmin } from "../roles.js";
import { anomalyThresholds, type AnomalyThresholds } from "../../../lib/bot-anomaly.js";
import { workspaceBudgetLimits, type WorkspaceBudgetLimits } from "../../../lib/bot-budget.js";

export const DEFAULT_SAMPLE_PERCENT = 20;
export const DEFAULT_BAD_MARKS_TO_PAUSE = 3;

export type AssistSettings = {
    sample_percent: number;
    bad_marks_to_pause: number;
    daily_call_budget: number | null;
    daily_token_budget: number | null;
    spike_auto_sends_per_hour: number | null;
    stop_rate_percent: number | null;
    audit_failure_percent: number | null;
    updated_by: string | null;
    updated_at: string | null;
};

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export async function getAssistSettings(workspaceId: string): Promise<AssistSettings> {
    const r = (await queryOne(`SELECT * FROM bot_assist_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId])) as any;
    return {
        sample_percent: r ? Number(r.sample_percent) : DEFAULT_SAMPLE_PERCENT,
        bad_marks_to_pause: r ? Number(r.bad_marks_to_pause) : DEFAULT_BAD_MARKS_TO_PAUSE,
        daily_call_budget: nn(r?.daily_call_budget),
        daily_token_budget: nn(r?.daily_token_budget),
        spike_auto_sends_per_hour: nn(r?.spike_auto_sends_per_hour),
        stop_rate_percent: nn(r?.stop_rate_percent),
        audit_failure_percent: nn(r?.audit_failure_percent),
        updated_by: r?.updated_by ?? null,
        updated_at: iso(r?.updated_at),
    };
}

export const budgetLimitsOf = (s: AssistSettings): WorkspaceBudgetLimits => workspaceBudgetLimits({ dailyCalls: s.daily_call_budget, dailyTokens: s.daily_token_budget });
export const thresholdsOf = (s: AssistSettings): AnomalyThresholds =>
    anomalyThresholds({ spikeAutoSendsPerHour: s.spike_auto_sends_per_hour, stopRatePercent: s.stop_rate_percent, auditFailurePercent: s.audit_failure_percent });

const patchSchema = z
    .object({
        sample_percent: z.number({ invalid_type_error: "must be a whole number from 0 to 100" }).int("must be a whole number from 0 to 100").min(0, "must be from 0 to 100").max(100, "must be from 0 to 100"),
        bad_marks_to_pause: z.number().int("must be a whole number from 1 to 20").min(1, "must be from 1 to 20").max(20, "must be from 1 to 20"),
        daily_call_budget: z.number().int().min(20, "must be at least 20").max(20000, "must be at most 20000").nullable(),
        daily_token_budget: z.number().int().min(20000, "must be at least 20000").max(20000000, "must be at most 20000000").nullable(),
        spike_auto_sends_per_hour: z.number().int().min(1, "must be from 1 to 500").max(500, "must be from 1 to 500").nullable(),
        stop_rate_percent: z.number().int().min(1, "must be from 1 to 100").max(100, "must be from 1 to 100").nullable(),
        audit_failure_percent: z.number().int().min(1, "must be from 1 to 100").max(100, "must be from 1 to 100").nullable(),
    })
    .partial()
    .strict();

/** Owner or admin only. Unknown keys and out-of-range numbers are a 400 with violations. */
export async function putAssistSettings(ctx: BotCtx, raw: unknown): Promise<AssistSettings> {
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can change the Assist settings");
    const parsed = patchSchema.safeParse(raw ?? {});
    if (!parsed.success) throw invalidMany(zodViolations(parsed.error));
    const current = await getAssistSettings(ctx.workspaceId);
    const next = { ...current, ...parsed.data };
    await execute(
        `INSERT INTO bot_assist_settings (workspace_id, sample_percent, bad_marks_to_pause, daily_call_budget, daily_token_budget, spike_auto_sends_per_hour, stop_rate_percent, audit_failure_percent, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE sample_percent = VALUES(sample_percent), bad_marks_to_pause = VALUES(bad_marks_to_pause), daily_call_budget = VALUES(daily_call_budget),
           daily_token_budget = VALUES(daily_token_budget), spike_auto_sends_per_hour = VALUES(spike_auto_sends_per_hour), stop_rate_percent = VALUES(stop_rate_percent),
           audit_failure_percent = VALUES(audit_failure_percent), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, next.sample_percent, next.bad_marks_to_pause, next.daily_call_budget, next.daily_token_budget, next.spike_auto_sends_per_hour, next.stop_rate_percent, next.audit_failure_percent, ctx.userId],
    );
    return getAssistSettings(ctx.workspaceId);
}
