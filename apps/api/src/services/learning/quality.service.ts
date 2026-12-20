/**
 * The AI quality view (migration 72): one read-only summary of how the AI parts of the app are doing, from tables that already exist.
 *
 *   bot safety suite     the last runs of the customer's saved test conversations (the built-in suite is the platform's own check, not shown)
 *   copilot scenarios    the last runs of the golden scenarios (ai_quality_runs)
 *   SOP health           the Brain Check score per run (brain_check_runs)
 *   proposals            how many proposals people accepted and dismissed (improvement_proposals)
 *   draft edit rate      how often people changed a bot draft before sending it (bot_drafts)
 *   handoff rate         bot turns that ended in a handoff (bot_turns)
 *   stop rate            bot turns that were a stop or complaint (bot_turns)
 *   assist sampling      the share of sampled auto-sent replies a reviewer marked good (bot_review_samples)
 *   cost                 model calls and tokens per day (bot_budget_daily, brain_model_usage, copilot_usage); hidden from viewers
 * Rates are by week. A week with under 5 events has no point, under 20 is marked directional; a block with too little data says so and shows no verdict.
 * Every query filters by the verified workspace.
 */
import { query } from "@plutomis/db";
import { dayKey, iso, num, type LearningCtx } from "./common.js";
import { listGoldenRuns } from "./golden.service.js";
import { proposalCounts } from "./proposals.service.js";

export const MIN_POINT = 5;
export const DIRECTIONAL_UNDER = 20;
export const MIN_BLOCK = 10;

export type RatePoint = { week: string; numerator: number; denominator: number; rate: number | null; directional: boolean };
export type RateBlock = { enough_data: boolean; numerator: number; denominator: number; rate: number | null; points: RatePoint[]; note: string | null };

const weekStart = (d: Date) => {
    const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7));
    return x.toISOString().slice(0, 10);
};
const weeksBack = (now: number, days: number) => {
    const out: string[] = [];
    for (let t = now - days * 86_400_000; t <= now; t += 7 * 86_400_000) out.push(weekStart(new Date(t)));
    const last = weekStart(new Date(now));
    if (!out.includes(last)) out.push(last);
    return [...new Set(out)].sort();
};

/** Pure: turns per week numerator/denominator pairs into a rate block with the funnel's sample rules. */
export function rateBlock(weeks: string[], by: Map<string, { n: number; d: number }>, what: string): RateBlock {
    let n = 0;
    let d = 0;
    const points: RatePoint[] = weeks.map((w) => {
        const x = by.get(w) ?? { n: 0, d: 0 };
        n += x.n;
        d += x.d;
        return { week: w, numerator: x.n, denominator: x.d, rate: x.d >= MIN_POINT ? x.n / x.d : null, directional: x.d < DIRECTIONAL_UNDER };
    });
    const enough = d >= MIN_BLOCK;
    return { enough_data: enough, numerator: n, denominator: d, rate: enough ? n / d : null, points, note: enough ? null : `Not enough data yet: ${d} ${what} in this period, at least ${MIN_BLOCK} are needed.` };
}

const grouped = (rows: any[], weekCol = "week") => {
    const m = new Map<string, { n: number; d: number }>();
    for (const r of rows) m.set(String(r[weekCol]), { n: num(r.n), d: num(r.d) });
    return m;
};
const sinceDb = (now: number, days: number) => new Date(now - days * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
const WEEK_SQL = (col: string) => `DATE_FORMAT(DATE_SUB(DATE(${col}), INTERVAL WEEKDAY(${col}) DAY), '%Y-%m-%d')`;
const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => { try { return await fn(); } catch { return fallback; } };

export async function qualitySummary(ctx: LearningCtx, opts: { days?: number; now?: number } = {}) {
    const ws = ctx.workspaceId;
    const now = opts.now ?? Date.now();
    const days = Math.min(Math.max(Math.trunc(opts.days ?? 56), 14), 180);
    const from = sinceDb(now, days);
    const weeks = weeksBack(now, days);

    const edits = await safe(() => query(`SELECT ${WEEK_SQL("decided_at")} AS week, SUM(status = 'edited_sent') AS n, COUNT(*) AS d FROM bot_drafts WHERE workspace_id = ? AND status IN ('approved','edited_sent') AND decided_at >= ? GROUP BY week`, [ws, from]), [] as any[]);
    const handoffs = await safe(() => query(`SELECT ${WEEK_SQL("created_at")} AS week, SUM(decision = 'handoff') AS n, COUNT(*) AS d FROM bot_turns WHERE workspace_id = ? AND created_at >= ? GROUP BY week`, [ws, from]), [] as any[]);
    const stops = await safe(() => query(`SELECT ${WEEK_SQL("created_at")} AS week, SUM(decision = 'stop') AS n, COUNT(*) AS d FROM bot_turns WHERE workspace_id = ? AND created_at >= ? GROUP BY week`, [ws, from]), [] as any[]);
    const samples = await safe(() => query(`SELECT ${WEEK_SQL("reviewed_at")} AS week, SUM(verdict = 'good') AS n, COUNT(*) AS d FROM bot_review_samples WHERE workspace_id = ? AND verdict IN ('good','bad') AND reviewed_at >= ? GROUP BY week`, [ws, from]), [] as any[]);
    const decided = await safe(() => query(`SELECT ${WEEK_SQL("decided_at")} AS week, SUM(status = 'accepted') AS n, COUNT(*) AS d FROM improvement_proposals WHERE workspace_id = ? AND status IN ('accepted','dismissed') AND decided_at >= ? GROUP BY week`, [ws, from]), [] as any[]);

    const health = await safe(() => query(`SELECT id, score, finished_at, model_state FROM brain_check_runs WHERE workspace_id = ? AND status = 'done' AND score IS NOT NULL AND finished_at >= ? ORDER BY finished_at ASC LIMIT 120`, [ws, from]), [] as any[]);
    const sandbox = await safe(() => query(`SELECT scope_key, suite, passed, total, failed, config_version, created_at FROM bot_sandbox_runs WHERE workspace_id = ? AND suite = 'saved' ORDER BY created_at DESC LIMIT 12`, [ws]), [] as any[]);
    const golden = await listGoldenRuns(ws, 8).catch(() => []);

    let cost: any = null;
    if (ctx.role !== "viewer") {
        const since30 = sinceDb(now, 30);
        const bot = await safe(() => query(`SELECT day, calls, tokens_in, tokens_out FROM bot_budget_daily WHERE workspace_id = ? AND day >= ? ORDER BY day`, [ws, since30.slice(0, 10)]), [] as any[]);
        const brain = await safe(() => query(`SELECT day, calls, tokens_in, tokens_out FROM brain_model_usage WHERE workspace_id = ? AND day >= ? ORDER BY day`, [ws, since30.slice(0, 10)]), [] as any[]);
        const copilot = await safe(() => query(`SELECT day, calls FROM copilot_usage WHERE workspace_id = ? AND day >= ? ORDER BY day`, [ws, since30.slice(0, 10)]), [] as any[]);
        const byDay = new Map<string, { day: string; bot_calls: number; brain_calls: number; copilot_calls: number; tokens: number }>();
        const slot = (d: string) => { if (!byDay.has(d)) byDay.set(d, { day: d, bot_calls: 0, brain_calls: 0, copilot_calls: 0, tokens: 0 }); return byDay.get(d)!; };
        for (const r of bot) { const s = slot(dayKey(r.day)); s.bot_calls += num(r.calls); s.tokens += num(r.tokens_in) + num(r.tokens_out); }
        for (const r of brain) { const s = slot(dayKey(r.day)); s.brain_calls += num(r.calls); s.tokens += num(r.tokens_in) + num(r.tokens_out); }
        for (const r of copilot) slot(dayKey(r.day)).copilot_calls += num(r.calls);
        const series = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
        const total = series.reduce((t, s) => ({ calls: t.calls + s.bot_calls + s.brain_calls + s.copilot_calls, tokens: t.tokens + s.tokens }), { calls: 0, tokens: 0 });
        cost = { enough_data: series.length > 0, series, total_calls: total.calls, total_tokens: total.tokens, note: "Pluto calls are counted as calls only: its tokens are not metered.", window_days: 30 };
    }

    const counts = await proposalCounts(ws).catch(() => ({ proposed: 0, accepted: 0, dismissed: 0, stale: 0 }));
    const acceptance = rateBlock(weeks, grouped(decided), "decided proposals");
    const lastHealth = health[health.length - 1];
    const firstHealth = health[0];
    return {
        generated_at: new Date(now).toISOString(), window_days: days, weeks,
        permissions: { can_run_golden: ctx.role === "owner" || ctx.role === "admin", sees_cost: ctx.role !== "viewer" },
        bot_safety: {
            enough_data: sandbox.length > 0,
            runs: sandbox.map((r) => ({ scope: r.scope_key === "workspace" ? "Workspace" : "Campaign", suite: r.suite as string, passed: Number(r.passed) === 1, total: Number(r.total), failed: Number(r.failed), at: iso(r.created_at) })),
            note: sandbox.length ? null : "No results yet.",
        },
        copilot_scenarios: { enough_data: golden.length > 0, runs: golden, note: golden.length ? null : "Pluto scenarios have not been run yet." },
        sop_health: {
            enough_data: health.length >= 2, latest: lastHealth ? Number(lastHealth.score) : null, change: health.length >= 2 ? Number(lastHealth.score) - Number(firstHealth.score) : null,
            points: health.map((r) => ({ at: iso(r.finished_at), score: Number(r.score), basis: r.model_state === "used" ? "complete" : "deterministic_only" })),
            note: health.length >= 2 ? null : health.length === 1 ? "One Brain check so far. The trend needs at least two." : "No Brain check has run yet.",
        },
        proposals: { ...counts, acceptance, enough_data: acceptance.enough_data },
        draft_edit_rate: rateBlock(weeks, grouped(edits), "sent drafts"),
        handoff_rate: rateBlock(weeks, grouped(handoffs), "bot turns"),
        stop_rate: rateBlock(weeks, grouped(stops), "bot turns"),
        assist_sampling: rateBlock(weeks, grouped(samples), "reviewed samples"),
        cost,
    };
}
export type QualitySummary = Awaited<ReturnType<typeof qualitySummary>>;
