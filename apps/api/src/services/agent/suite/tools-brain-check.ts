/**
 * Agent tools for the Brain Check and "Fill from your SOPs" (migration 68). None of them changes a setting:
 *   run_brain_check            T0: launches a check within the workspace's model budget (the deterministic checks always run). Writes findings only.
 *   list_brain_findings        T0 read: the open findings and the SOP health score.
 *   propose_profile_from_sops  creates the proposal sets (Business profile fields and settings suggestions, each with its SOP quote). It is read-only until a
 *                              person accepts fields on the review screen (Settings, Business profile, Brain check) or on a confirm card: nothing is applied here.
 * Findings and proposals quote text from documents, templates and lead questions, so they come back inside an untrusted_data block.
 */
import { z } from "zod";
import { getBrainLlm } from "../../brain-check/sweep.js";
import { BrainError } from "../../brain-check/common.js";
import { getOverview, listFindings, runBrainCheck } from "../../brain-check/run.service.js";
import { runFill } from "../../brain-check/fill.service.js";
import { clip, ToolRefused, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const bctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });
const HREF = "/settings?tab=business-profile&view=brain-check";

async function brain<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (err instanceof BrainError) throw new ToolRefused(err.message, err.code);
        throw err;
    }
}

const finding = (f: any) => ({ id: f.id, area: f.area_label, severity: f.severity, title: clip(f.title, 200), detail: clip(f.detail, 300), status: f.status, has_fix: !!f.fix });

const RUN = z.object({ include_model: z.boolean().optional().describe("Also run the checks that need the model (pricing, bot setup, contradictions). Uses the workspace's model budget; default follows the workspace setting") }).strict();
export const runBrainCheckTool: SuiteTool<z.infer<typeof RUN>> = {
    name: "run_brain_check", title: "Brain check", tier: "T0", effect: "read", minRole: "member",
    description: "Run the Brain check now: it compares the SOPs and the Business profile with the real setup (messages, campaigns, bot, content automation, booking, lead sheets) and lists findings with a health score. It changes no setting. Judged checks use the workspace's model budget and are skipped when it is used up.",
    schema: RUN,
    async run(a, ctx) {
        const out = await brain(() => runBrainCheck(bctx(ctx), { llm: getBrainLlm() }, { trigger: "agent", include_model: a.include_model }));
        const o = await getOverview(bctx(ctx));
        return {
            result: {
                ok: true, reused_previous_result: out.reused, model_state: out.run.model_state, score: out.run.score, open: o.open, new_findings: out.run.findings_new, resolved: out.run.findings_resolved,
                skipped_checks: out.run.skipped, href: HREF,
                ...untrusted({ top_findings: o.todo.slice(0, 5).map(finding) }),
            },
        };
    },
};

const LIST = z.object({
    status: z.enum(["open", "dismissed", "snoozed", "fixed", "all"]).optional(), severity: z.enum(["high", "medium", "low", "info"]).optional(), limit: z.number().int().min(1).max(30).optional(),
}).strict();
export const listBrainFindingsTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_brain_findings", title: "Brain findings", tier: "T0", effect: "read", minRole: "viewer",
    description: "List the Brain check findings (open by default), most severe first, with the SOP health score and its components. Each finding says what the SOP or profile expects and what the setup actually says.",
    schema: LIST,
    async run(a, ctx) {
        const c = bctx(ctx);
        const [findings, o] = await Promise.all([listFindings(c, { status: a.status ?? "open", severity: a.severity }), getOverview(c)]);
        return {
            result: {
                ok: true, score: o.last_run?.score ?? null, last_run_at: o.last_run?.finished_at ?? null, components: (o.last_run?.components ?? []).map((x: any) => ({ label: x.label, score: x.score, weight: x.weight })), open: o.open, href: HREF,
                ...untrusted({ findings: findings.slice(0, a.limit ?? 15).map(finding) }),
            },
        };
    },
};

const FILL = z.object({}).strict();
export const proposeProfileFromSopsTool: SuiteTool<z.infer<typeof FILL>> = {
    name: "propose_profile_from_sops", title: "Profile proposals from SOPs", tier: "T0", effect: "draft", minRole: "member",
    description: "Read the SOPs and prepare proposals for the Business profile (company, segments, keywords, voice, red lines, how we sell) and for the bot and booking settings, each with the SOP quote it came from. NOTHING is applied: the person reviews every field on the Brain check screen and accepts, edits or dismisses it. Say that the proposals are waiting for review.",
    schema: FILL,
    async run(_a, ctx) {
        const out = await brain(() => runFill(bctx(ctx), { llm: getBrainLlm() }));
        const n = (p: any) => (p ? p.counts.pending : 0);
        return {
            result: {
                ok: true, status: "waiting_for_review", reused_previous: out.reused, model_state: out.model_state, profile_fields: n(out.profile_fill), settings_suggestions: n(out.settings_sync), href: `${HREF}&fill=1`,
                note: "Nothing was applied. The person decides each field on the review screen.",
                ...untrusted({ preview: (out.profile_fill?.entries ?? []).slice(0, 6).map((e) => ({ label: e.label, quote: clip(e.sources[0]?.quote ?? "", 160), from: clip(e.sources[0]?.doc_title ?? "", 60) })) }),
            },
        };
    },
};

export const BRAIN_CHECK_TOOLS: SuiteTool<any>[] = [runBrainCheckTool, listBrainFindingsTool, proposeProfileFromSopsTool];
