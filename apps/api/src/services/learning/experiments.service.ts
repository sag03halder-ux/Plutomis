/**
 * A/B experiments on message wording (migration 72). PROPOSALS and MEASUREMENT only, never sending:
 *
 *   propose        a person or Pluto writes variant B of a template, the metric (reply rate or acceptance rate), the minimum sample per arm and the stop rule.
 *                  Nothing is created besides the experiment row. The status is `proposed`.
 *   set up         an admin turns variant B into a template (a new template with its own version history). Still no campaign is touched.
 *   assign         a person (admin) names the campaign that uses each text. The server only checks that the campaign belongs to the workspace, that the two arms use
 *                  different campaigns, and whether the campaign's saved text really equals the arm's text (a warning when not). It never edits the campaign,
 *                  never starts it, never decides who is contacted: the person splits the audience in two equal lists.
 *   measure        reads the campaign counters the app already keeps (sent, accepted, messages sent, replies), minus the counters at the moment of assignment,
 *                  and compares the arms with lib/experiment-stats.ts. A winner is only named at the minimum sample with an interval that excludes 0.
 *   adopt          the result becomes an improvement proposal (a template edit that puts the winner's text into the original template). Only a person's Accept applies it.
 * Counters are per campaign, not per message; that is said on the screen. There is no "two steps in one campaign" mode because no per step counter exists.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { checkTemplate, templateErrors } from "../../lib/template-checks.js";
import { normaliseVariables } from "../../lib/normalise-variables.js";
import { matchingSteps } from "../../lib/template-match.js";
import { LEARNING_RANGES } from "../../lib/learning.js";
import { METRICS, armCounts, compareArms, type Comparison, type Counters, type MetricKey } from "../../lib/experiment-stats.js";
import { createMessageTemplate, templateInWorkspace } from "../template-library.service.js";
import { createExperimentProposal } from "./proposals.service.js";
import { conflict, invalid, iso, notFound, parseJson, requireAdmin, requireMember, type LearningCtx } from "./common.js";
import { getSettings } from "./signals.service.js";

export type ExperimentStatus = "proposed" | "ready" | "running" | "concluded" | "stopped" | "dismissed";
export type ArmView = {
    label: "A" | "B"; template_id: string | null; template_name: string | null; template_version: number | null; text: string | null; campaign_id: string | null; campaign_name: string | null;
    campaign_status: string | null; assigned_at: string | null; uses_text: boolean | null; trials: number; successes: number; rate: number | null; ci: [number, number] | null;
};
export type ExperimentView = {
    id: string; name: string; hypothesis: string | null; status: ExperimentStatus; metric: MetricKey; metric_label: string; trials_label: string; successes_label: string; split_rule: string;
    min_sample: number; stop_rule: "min_sample" | "manual"; source: string; ai_created: boolean; template_id: string; variant_template_id: string | null; variant_text: string;
    arms: ArmView[]; comparison: Comparison | null; result: Record<string, any> | null; adoption_proposal_id: string | null; created_at: string | null; started_at: string | null; concluded_at: string | null;
    next_step: string; note: string;
};

export const COUNTER_NOTE = "These are the counters of each whole campaign (not of one message), counted from the day it was assigned. Keep everything else equal: the same audience size and the same working hours.";

const NEXT: Record<ExperimentStatus, string> = {
    proposed: "An admin sets up variant B as a template, then you name the campaign that uses each text.",
    ready: "Assign the two texts to two campaigns that start from equal lists. Nothing is sent by this experiment.",
    running: "Counting. The result is only named once both arms reach the minimum sample.",
    concluded: "Done. If B won, adopt it as the default text with one click (you review the change first).",
    stopped: "Stopped without adopting anything.", dismissed: "Dismissed.",
};

const countersOf = (c: any): Counters => ({ sent: Number(c?.sent_count ?? 0), accepted: Number(c?.accepted_count ?? 0), messages: Number(c?.messages_sent_count ?? 0), replies: Number(c?.replies_received_count ?? 0) });
const CAMPAIGN_COLS = "id, name, status, sent_count, accepted_count, messages_sent_count, replies_received_count, message_template, follow_up_messages, inmail_body, inmail_message, email_follow_up_messages";

async function loadRow(ws: string, id: string) {
    const r = (await queryOne(`SELECT * FROM experiments WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, String(id).slice(0, 64)])) as any;
    if (!r) throw notFound("Experiment");
    return r;
}

async function measure(ws: string, e: any, arms: any[]): Promise<{ views: ArmView[]; comparison: Comparison | null }> {
    const metric = e.metric as MetricKey;
    const views: ArmView[] = [];
    const counts: Record<string, { trials: number; successes: number }> = {};
    for (const label of ["A", "B"] as const) {
        const a = arms.find((x) => x.label === label);
        const tpl = a?.template_id ? ((await queryOne(`SELECT id, name, message, current_version FROM message_templates WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, a.template_id])) as any) : null;
        const camp = a?.campaign_id ? ((await queryOne(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, a.campaign_id])) as any) : null;
        const text = label === "B" && !tpl ? String(e.variant_text) : tpl ? String(tpl.message) : null;
        const c = camp ? armCounts(metric, countersOf(camp), parseJson<Counters | null>(a.baseline_json, null)) : { trials: 0, successes: 0 };
        counts[label] = c;
        views.push({
            label, template_id: a?.template_id ?? null, template_name: tpl?.name ?? null, template_version: a?.template_version ?? null, text, campaign_id: a?.campaign_id ?? null, campaign_name: camp?.name ?? null,
            campaign_status: camp?.status ?? null, assigned_at: iso(a?.assigned_at), uses_text: camp && text ? matchingSteps(camp, text).length > 0 : null,
            trials: c.trials, successes: c.successes, rate: c.trials > 0 ? Math.min(c.successes, c.trials) / c.trials : null, ci: null,
        });
    }
    const assigned = views.every((v) => v.campaign_id);
    const comparison = assigned ? compareArms(counts.A!, counts.B!, Number(e.min_sample)) : null;
    if (comparison) { views[0]!.ci = comparison.a.ci; views[1]!.ci = comparison.b.ci; }
    return { views, comparison };
}

async function viewOf(ws: string, e: any): Promise<ExperimentView> {
    const arms = (await query(`SELECT * FROM experiment_arms WHERE workspace_id = ? AND experiment_id = ? ORDER BY label`, [ws, e.id])) as any[];
    const { views, comparison } = await measure(ws, e, arms);
    const m = METRICS[e.metric as MetricKey];
    const status = e.status as ExperimentStatus;
    return {
        id: String(e.id), name: String(e.name), hypothesis: e.hypothesis ?? null, status, metric: e.metric, metric_label: m.label, trials_label: m.trials, successes_label: m.successes, split_rule: String(e.split_rule),
        min_sample: Number(e.min_sample), stop_rule: e.stop_rule, source: e.source, ai_created: Number(e.ai_created) === 1, template_id: String(e.template_id), variant_template_id: e.variant_template_id ?? null, variant_text: String(e.variant_text),
        arms: views, comparison, result: parseJson(e.result_json, null), adoption_proposal_id: e.adoption_proposal_id ?? null, created_at: iso(e.created_at), started_at: iso(e.started_at), concluded_at: iso(e.concluded_at),
        next_step: NEXT[status], note: COUNTER_NOTE,
    };
}

/** Concludes a running experiment that reached its minimum sample with a clear answer (a winner or a tie). Directional results keep running. */
export async function refreshExperiment(ws: string, e: any): Promise<any> {
    if (e.status !== "running" || e.stop_rule !== "min_sample") return e;
    const arms = (await query(`SELECT * FROM experiment_arms WHERE workspace_id = ? AND experiment_id = ? ORDER BY label`, [ws, e.id])) as any[];
    const { comparison } = await measure(ws, e, arms);
    if (comparison && (comparison.state === "winner" || comparison.state === "no_clear_difference")) {
        await execute(`UPDATE experiments SET status = 'concluded', concluded_at = NOW(3), result_json = ? WHERE workspace_id = ? AND id = ? AND status = 'running'`, [JSON.stringify({ ...comparison, concluded_by: "min_sample" }), ws, e.id]);
        return loadRow(ws, e.id);
    }
    return e;
}

export async function listExperiments(ctx: LearningCtx): Promise<ExperimentView[]> {
    const rows = (await query(`SELECT * FROM experiments WHERE workspace_id = ? ORDER BY FIELD(status, 'running', 'ready', 'proposed', 'concluded', 'stopped', 'dismissed'), created_at DESC LIMIT 100`, [ctx.workspaceId])) as any[];
    const out: ExperimentView[] = [];
    for (const r of rows) out.push(await viewOf(ctx.workspaceId, await refreshExperiment(ctx.workspaceId, r)));
    return out;
}
export async function getExperiment(ctx: LearningCtx, id: string): Promise<ExperimentView> {
    return viewOf(ctx.workspaceId, await refreshExperiment(ctx.workspaceId, await loadRow(ctx.workspaceId, id)));
}

export type ExperimentInput = { name: string; hypothesis?: string | null; template_id: string; variant_text: string; metric: MetricKey; min_sample?: number; stop_rule?: "min_sample" | "manual" };

export async function createExperiment(ctx: LearningCtx, input: ExperimentInput, opts: { source?: "manual" | "agent" | "learning" } = {}): Promise<ExperimentView> {
    requireMember(ctx, "propose an experiment");
    const ws = ctx.workspaceId;
    const name = String(input.name ?? "").trim();
    if (!name || name.length > 160) throw invalid("name", "Give the experiment a name of up to 160 characters");
    if (!(input.metric in METRICS)) throw invalid("metric", "metric must be reply_rate or acceptance_rate");
    const tpl = await templateInWorkspace(ws, String(input.template_id));
    if (!tpl) throw notFound("Template");
    const text = normaliseVariables(String(input.variant_text ?? "").trim());
    if (!text) throw invalid("variant_text", "Write variant B");
    if (text === String(tpl.message).trim()) throw invalid("variant_text", "Variant B is the same as the current text");
    const errors = templateErrors(checkTemplate({ message: text, subject: tpl.subject ?? null, type: String(tpl.type) }));
    if (errors.length) throw invalid("variant_text", errors[0]!.message);
    const settings = await getSettings(ws);
    const min = input.min_sample ?? settings.experiment_min_sample;
    const r = LEARNING_RANGES.experiment_min_sample;
    if (!Number.isInteger(min) || min < r.min || min > r.max) throw invalid("min_sample", `min_sample must be a whole number from ${r.min} to ${r.max}`);
    if (input.metric === "acceptance_rate" && String(tpl.type) !== "connection_request") throw invalid("metric", "The acceptance rate can only be measured on a connection request text");
    if (input.metric === "reply_rate" && String(tpl.type) === "connection_request") throw invalid("metric", "Use the acceptance rate for a connection request text, or pick a follow up template for the reply rate");
    const id = randomUUID();
    await execute(
        `INSERT INTO experiments (id, workspace_id, name, hypothesis, template_id, variant_text, metric, split_rule, min_sample, stop_rule, status, source, ai_created, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'two_campaigns', ?, ?, 'proposed', ?, ?, ?)`,
        [id, ws, name, input.hypothesis ? String(input.hypothesis).slice(0, 500) : null, tpl.id, text, input.metric, min, input.stop_rule ?? "min_sample", opts.source ?? "manual", opts.source === "agent" ? 1 : 0, ctx.userId],
    );
    await execute(`INSERT INTO experiment_arms (id, workspace_id, experiment_id, label, template_id, template_version) VALUES (?, ?, ?, 'A', ?, ?)`, [randomUUID(), ws, id, tpl.id, Number(tpl.current_version ?? 1)]);
    await execute(`INSERT INTO experiment_arms (id, workspace_id, experiment_id, label) VALUES (?, ?, ?, 'B')`, [randomUUID(), ws, id]);
    return getExperiment(ctx, id);
}

/** Admin: turns variant B into its own template. Campaigns are not touched. */
export async function setupVariants(ctx: LearningCtx, id: string): Promise<ExperimentView> {
    requireAdmin(ctx, "set up the variants");
    const ws = ctx.workspaceId;
    const e = await loadRow(ws, id);
    if (e.status !== "proposed") throw conflict("wrong_state", e.status === "dismissed" ? "This experiment was dismissed" : "The variants are already set up");
    const tpl = await templateInWorkspace(ws, String(e.template_id));
    if (!tpl) throw notFound("Template");
    const claim: any = await execute(`UPDATE experiments SET status = 'ready' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [ws, e.id]);
    if (Number(claim?.affectedRows ?? 0) === 0) throw conflict("wrong_state", "The variants are already set up");
    try {
        const b = await createMessageTemplate(ws, ctx.userId, { name: `${String(tpl.name).slice(0, 100)} (variant B)`, type: tpl.type, subject: tpl.subject ?? null, message: e.variant_text }, ctx.log);
        await execute(`UPDATE experiments SET variant_template_id = ? WHERE workspace_id = ? AND id = ?`, [b.id, ws, e.id]);
        await execute(`UPDATE experiment_arms SET template_id = ?, template_version = ? WHERE workspace_id = ? AND experiment_id = ? AND label = 'B'`, [b.id, Number(b.current_version ?? 1), ws, e.id]);
    } catch (err) {
        await execute(`UPDATE experiments SET status = 'proposed' WHERE workspace_id = ? AND id = ? AND status = 'ready'`, [ws, e.id]);
        throw err;
    }
    return getExperiment(ctx, id);
}

/** Admin: names the campaign that uses an arm's text. Records the counters now so only later activity counts. Starts nothing. */
export async function assignArm(ctx: LearningCtx, id: string, label: string, campaignId: string): Promise<ExperimentView> {
    requireAdmin(ctx, "assign a campaign to an experiment");
    const ws = ctx.workspaceId;
    if (label !== "A" && label !== "B") throw invalid("label", "label must be A or B");
    const e = await loadRow(ws, id);
    if (e.status !== "ready" && e.status !== "running") throw conflict("wrong_state", e.status === "proposed" ? "Set up the variants first" : `This experiment is ${e.status}`);
    const camp = (await queryOne(`SELECT ${CAMPAIGN_COLS} FROM campaigns WHERE workspace_id = ? AND id = ? LIMIT 1`, [ws, String(campaignId).slice(0, 64)])) as any;
    if (!camp) throw notFound("Campaign");
    const arms = (await query(`SELECT * FROM experiment_arms WHERE workspace_id = ? AND experiment_id = ?`, [ws, e.id])) as any[];
    const mine = arms.find((a) => a.label === label);
    if (!mine) throw notFound("Arm");
    if (mine.campaign_id && e.status === "running") throw conflict("already_assigned", "This arm is already counting. Stop the experiment and start a new one to change it.");
    const other = arms.find((a) => a.label !== label);
    if (other?.campaign_id === camp.id) throw invalid("campaign_id", "The two arms need two different campaigns");
    const busy = (await queryOne(`SELECT x.name FROM experiment_arms a JOIN experiments x ON x.workspace_id = a.workspace_id AND x.id = a.experiment_id WHERE a.workspace_id = ? AND a.campaign_id = ? AND x.id <> ? AND x.status IN ('ready','running') LIMIT 1`, [ws, camp.id, e.id])) as any;
    if (busy) throw conflict("campaign_busy", `That campaign is already part of the experiment "${busy.name}"`);
    await execute(`UPDATE experiment_arms SET campaign_id = ?, baseline_json = ?, assigned_by = ?, assigned_at = NOW(3) WHERE workspace_id = ? AND id = ?`, [camp.id, JSON.stringify(countersOf(camp)), ctx.userId, ws, mine.id]);
    const fresh = (await query(`SELECT campaign_id FROM experiment_arms WHERE workspace_id = ? AND experiment_id = ?`, [ws, e.id])) as any[];
    if (fresh.length === 2 && fresh.every((a) => a.campaign_id)) await execute(`UPDATE experiments SET status = 'running', started_at = COALESCE(started_at, NOW(3)) WHERE workspace_id = ? AND id = ? AND status = 'ready'`, [ws, e.id]);
    return getExperiment(ctx, id);
}

/** Stops counting and keeps the numbers. A stopped experiment never names a winner. */
export async function stopExperiment(ctx: LearningCtx, id: string): Promise<ExperimentView> {
    requireAdmin(ctx, "stop an experiment");
    const e = await loadRow(ctx.workspaceId, id);
    if (e.status === "concluded" || e.status === "stopped" || e.status === "dismissed") throw conflict("wrong_state", `This experiment is already ${e.status}`);
    const arms = (await query(`SELECT * FROM experiment_arms WHERE workspace_id = ? AND experiment_id = ?`, [ctx.workspaceId, e.id])) as any[];
    const { comparison } = await measure(ctx.workspaceId, e, arms);
    await execute(`UPDATE experiments SET status = 'stopped', concluded_at = NOW(3), result_json = ? WHERE workspace_id = ? AND id = ?`, [comparison ? JSON.stringify({ ...comparison, concluded_by: "manual", winner: null }) : null, ctx.workspaceId, e.id]);
    return getExperiment(ctx, id);
}

export async function dismissExperiment(ctx: LearningCtx, id: string): Promise<ExperimentView> {
    requireMember(ctx, "dismiss an experiment");
    const e = await loadRow(ctx.workspaceId, id);
    if (e.status !== "proposed") throw conflict("wrong_state", "Only a proposed experiment can be dismissed. Stop a running one instead.");
    await execute(`UPDATE experiments SET status = 'dismissed' WHERE workspace_id = ? AND id = ? AND status = 'proposed'`, [ctx.workspaceId, e.id]);
    return getExperiment(ctx, id);
}

/** The result becomes an improvement proposal: put the winner's text into the original template. Nothing is applied until a person accepts it. */
export async function proposeAdoption(ctx: LearningCtx, id: string): Promise<{ experiment: ExperimentView; proposal: Awaited<ReturnType<typeof createExperimentProposal>> | null; message: string }> {
    requireMember(ctx, "propose adopting a result");
    const ws = ctx.workspaceId;
    const e = await refreshExperiment(ws, await loadRow(ws, id));
    const view = await viewOf(ws, e);
    if (e.status !== "concluded" || !view.comparison) throw conflict("not_concluded", "There is no result to adopt yet");
    if (view.comparison.state !== "winner") return { experiment: view, proposal: null, message: "The data could not tell the two texts apart, so there is nothing to adopt." };
    if (view.comparison.winner !== "B") return { experiment: view, proposal: null, message: "The current text (A) did better, so nothing changes." };
    const a = view.arms[0]!;
    const b = view.arms[1]!;
    const cmp = view.comparison;
    const proposal = await createExperimentProposal(ctx, {
        experimentId: e.id, templateId: String(e.template_id), before: String(a.text ?? ""), after: String(b.text ?? e.variant_text),
        title: `Adopt the winner of "${view.name}" as the default text`,
        rationale: `${view.metric_label}: B ${((cmp.b.rate ?? 0) * 100).toFixed(1)}% (${cmp.b.successes} of ${cmp.b.trials}) against A ${((cmp.a.rate ?? 0) * 100).toFixed(1)}% (${cmp.a.successes} of ${cmp.a.trials}), 95% interval of the difference ${((cmp.diff_ci?.[0] ?? 0) * 100).toFixed(1)} to ${((cmp.diff_ci?.[1] ?? 0) * 100).toFixed(1)} points.`,
    });
    await execute(`UPDATE experiments SET adoption_proposal_id = ? WHERE workspace_id = ? AND id = ?`, [proposal.id, ws, e.id]);
    return { experiment: await viewOf(ws, await loadRow(ws, e.id)), proposal, message: "A template change was proposed. Review and accept it in Proposals." };
}

/** Runs from the weekly sweep and the lists: concludes what reached its sample. */
export async function refreshRunning(ws: string): Promise<number> {
    const rows = (await query(`SELECT * FROM experiments WHERE workspace_id = ? AND status = 'running' LIMIT 50`, [ws])) as any[];
    let n = 0;
    for (const r of rows) if ((await refreshExperiment(ws, r)).status === "concluded") n++;
    return n;
}
