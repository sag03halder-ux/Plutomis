/**
 * Agent tools for the learning loop and the AI quality view (migration 72). None of them applies a change, sends, starts or touches a limit:
 *   list_improvement_proposals  T0 read: the proposals waiting for a decision, each with the evidence it cites and the exact change.
 *   get_ai_quality_summary      T0 read: the AI quality numbers (edit rate of drafts, handoffs, stops, SOP health trend, proposal acceptance, safety suites).
 *   propose_experiment          T0 draft: records a proposed A/B comparison of two message texts. It creates nothing else: a person sets up the variants and
 *                               assigns the two texts to two campaigns, and the tracker only measures.
 *   run_learning_scan           T0: collects the learning signals and, within the workspace's model budget, writes improvement proposals. Proposals only: a person
 *                               accepts each one. It is on the guard's exception list for the same reason as run_brain_check (it reads and proposes, it runs nothing).
 * Signals, drafts and proposals quote text from conversations and documents, so they come back inside an untrusted_data block.
 */
import { z } from "zod";
import { getBrainLlm } from "../../brain-check/sweep.js";
import { LearningError } from "../../learning/common.js";
import { createExperiment } from "../../learning/experiments.service.js";
import { generateProposals, listProposals } from "../../learning/proposals.service.js";
import { qualitySummary } from "../../learning/quality.service.js";
import { scanSignals } from "../../learning/signals.service.js";
import { clip, ToolRefused, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const lctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const HREF = "/settings?tab=business-profile&view=learning";

async function learn<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (err instanceof LearningError) throw new ToolRefused(err.message, err.code);
        throw err;
    }
}

const LIST = z.object({ status: z.enum(["proposed", "accepted", "dismissed", "stale", "all"]).optional(), limit: z.number().int().min(1).max(20).optional() }).strict();
export const listImprovementProposalsTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_improvement_proposals", title: "Improvement proposals", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the improvement proposals the learning loop prepared (SOP edits, new bot answers, playbook rule changes, template edits, new red lines), waiting for a person by default. Each says what would change and which repeated signals support it. Nothing is applied: admins accept or dismiss them in Settings, Business profile, Learning.",
    schema: LIST,
    async run(a, ctx) {
        const rows = await learn(() => listProposals(lctx(ctx), { status: a.status ?? "proposed", limit: a.limit ?? 10 }));
        return {
            result: {
                ok: true, count: rows.length, href: HREF, note: "Proposals only. A person decides on each one.",
                ...untrusted({ proposals: rows.map((p) => ({ kind: p.kind_label, title: clip(p.title, 160), why: clip(p.rationale ?? "", 240), target: p.target.label, status: p.status, supported_by: p.signals.map((s) => `${clip(s.summary, 100)} (${s.count}x)`).slice(0, 4) })) }),
            },
        };
    },
};

const Q = z.object({ days: z.number().int().min(14).max(180).optional() }).strict();
export const getAiQualitySummaryTool: SuiteTool<z.infer<typeof Q>> = {
    name: "get_ai_quality_summary", title: "AI quality", tier: "T0", effect: "read", minRole: "viewer",
    description: "Read how the AI parts are doing: the edit rate of bot drafts, handoff and stop rates, the SOP health trend, the share of proposals people accepted, the last safety suite results. Rates carry their counts and say 'not enough data' when the sample is small; do not draw a conclusion from a block that says so.",
    schema: Q,
    async run(a, ctx) {
        const s = await learn(() => qualitySummary(lctx(ctx), { days: a.days }));
        const rate = (b: typeof s.draft_edit_rate) => (b.enough_data ? { rate_percent: Math.round((b.rate ?? 0) * 1000) / 10, of: b.denominator } : { not_enough_data: b.note });
        return {
            result: {
                ok: true, href: `${HREF}&section=quality`, window_days: s.window_days,
                draft_edit_rate: rate(s.draft_edit_rate), handoff_rate: rate(s.handoff_rate), stop_rate: rate(s.stop_rate), assist_samples_good: rate(s.assist_sampling),
                sop_health: s.sop_health.enough_data ? { latest: s.sop_health.latest, change: s.sop_health.change } : { not_enough_data: s.sop_health.note },
                proposals: { open: s.proposals.proposed, accepted: s.proposals.accepted, dismissed: s.proposals.dismissed, acceptance: rate(s.proposals.acceptance) },
                bot_safety_latest: s.bot_safety.runs[0] ? { passed: s.bot_safety.runs[0].passed, total: s.bot_safety.runs[0].total } : null,
                copilot_scenarios_latest: s.copilot_scenarios.runs[0] ? { passed: s.copilot_scenarios.runs[0].passed, total: s.copilot_scenarios.runs[0].total, mode: s.copilot_scenarios.runs[0].mode } : null,
            },
        };
    },
};

const EXP = z.object({
    name: z.string().trim().min(1).max(160), hypothesis: z.string().trim().max(500).optional(), template_id: z.string().trim().min(1).max(64).describe("The id of the template under test, from the Message Library"),
    variant_text: z.string().trim().min(1).max(2000).describe("The text of variant B. Keep the {{variables}} of the current text."), metric: z.enum(["reply_rate", "acceptance_rate"]),
    min_sample: z.number().int().min(30).max(5000).optional().describe("Attempts per arm before a result can be named (default 100)"),
}).strict();
export const proposeExperimentTool: SuiteTool<z.infer<typeof EXP>> = {
    name: "propose_experiment", title: "Experiment proposed", tier: "T0", effect: "draft", minRole: "member",
    description: "Propose an A/B comparison of two message texts. This only RECORDS the proposal. It never changes a template or a campaign and sends nothing: an admin sets up variant B as a template, a person assigns the two texts to two campaigns, and the tracker measures the campaign counters with honest statistics. Say that the experiment is waiting for an admin to set up, and that no winner is named before the minimum sample.",
    schema: EXP,
    async run(a, ctx) {
        const e = await learn(() => createExperiment(lctx(ctx), a as any, { source: "agent" }));
        return { result: { ok: true, status: e.status, experiment: e.name, metric: e.metric_label, min_sample_per_arm: e.min_sample, next_step: e.next_step, href: `${HREF}&section=experiments` } };
    },
};

const SCAN = z.object({}).strict();
export const runLearningScanTool: SuiteTool<z.infer<typeof SCAN>> = {
    name: "run_learning_scan", title: "Learning scan", tier: "T0", effect: "read", minRole: "member",
    description: "Look for things worth improving: collect the repeated objections, questions, heavy draft edits and handoff reasons (redacted), and write improvement proposals for the ones seen at least the minimum number of times, within the workspace's model budget. It changes nothing in documents, bot, playbooks or templates: a person accepts each proposal. Say how many proposals are waiting.",
    schema: SCAN,
    async run(_a, ctx) {
        const c = lctx(ctx);
        const scan = await learn(() => scanSignals(c));
        const out = await learn(() => generateProposals(c, { llm: getBrainLlm() }, { source: "agent" }));
        return {
            result: {
                ok: true, state: out.state, signals_seen: scan.total_seen, new_proposals: out.created.length, suppressed_because_dismissed: out.suppressed, message: out.message, href: HREF,
                note: "Nothing was applied. The proposals wait for an admin.",
                ...untrusted({ proposals: out.created.map((p) => ({ kind: p.kind_label, title: clip(p.title, 160) })) }),
            },
        };
    },
};

export const LEARNING_TOOLS: SuiteTool<any>[] = [listImprovementProposalsTool, getAiQualitySummaryTool, proposeExperimentTool, runLearningScanTool];
