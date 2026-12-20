/**
 * propose_plan: how Pluto answers a big ask ("set up outreach for heads of recruiting in Germany"). It stores a structured DRAFT plan (migration 69,
 * copilot_plans) and shows it as a plan card; NOTHING runs. The person approves the whole plan or step by step (and acknowledges any step that pulls
 * leads from LinkedIn), and the steps then run in order through the creation and edit tools, one ledger card with Undo each. The model has no tool to
 * approve, run, cancel or undo a plan: those are routes that take the person's session.
 */
import { z } from "zod";
import { PLAN_MAX_STEPS, PLAN_STEP_TOOLS, PlanError, createPlan } from "../../copilot/plans.service.js";
import { realDb } from "../../business-profile/profile.service.js";
import { ToolRefused, type SuiteTool } from "./kit.js";

const STEP = z.object({
    tool: z.enum(PLAN_STEP_TOOLS).describe("The creation or edit tool this step runs"),
    title: z.string().trim().min(1).max(160).describe("A short plain title of the step, for example: Create the lead sheet Heads of Recruiting DE"),
    args: z.record(z.unknown()).describe("The arguments for that tool, exactly as you would pass them to it. A later step can use what an earlier step creates by writing @step:N (N is the step number) as an id"),
}).strict();

const PLAN = z.object({
    title: z.string().trim().min(1).max(160),
    summary: z.string().trim().max(600).optional().describe("One or two sentences: what the plan sets up and why"),
    steps: z.array(STEP).min(1).max(PLAN_MAX_STEPS),
}).strict();

export const proposePlanTool: SuiteTool<z.infer<typeof PLAN>> = {
    name: "propose_plan", title: "Plan ready", tier: "T1", effect: "draft", minRole: "member",
    description: "Use this for a request that needs several steps (for example a lead sheet, then a campaign draft, then templates). Return an ordered plan of creation and edit steps (only the tools in the step enum: NOT propose_profile_changes or propose_setup_changes, those are their own cards); the person reviews it as a card (what each step creates or changes, risk, the limits that apply, what it will NOT do) and approves the whole plan or step by step. NOTHING runs until they approve, and every step only makes drafts or edits definitions: plans cannot send, start, pause, delete or change limits. Use @step:N to let a step use what an earlier step creates (for example lead_sheet_id: \"@step:1\"). Do not use it for a single simple change: call that tool directly.",
    schema: PLAN,
    async run(a, ctx) {
        const { TOOLS } = await import("./registry.js");
        const { runApprovedTool, undoAction } = await import("./pipeline.js");
        const byName = new Map(TOOLS.map((t) => [t.name, t] as const));
        try {
            const plan = await createPlan(
                realDb,
                { workspaceId: ctx.workspaceId, userId: ctx.userId, role: String(ctx.role ?? "viewer"), conversationId: ctx.conversationId ?? null, log: ctx.log, queues: ctx.queues },
                { title: a.title, summary: a.summary ?? null, steps: a.steps },
                { tool: (n) => byName.get(n), run: runApprovedTool, undo: undoAction },
            );
            return {
                result: {
                    ok: true, plan_id: plan.id, status: "draft", risk: plan.risk, steps: plan.steps.map((s) => ({ n: s.position, tool: s.kind, title: s.title, risk: s.risk, creates: s.preview.creates, changes: s.preview.changes, needs_own_ack: s.needs_ack })),
                    note: "NOT run. The plan card is shown to the person: they review and approve it there. Tell them it is ready for their approval and summarize the steps in two sentences; never say anything was created.",
                },
                ui: { type: "plan_card", data: { plan_id: plan.id, plan } },
            };
        } catch (err: any) {
            if (err instanceof PlanError) throw new ToolRefused(err.message, err.code);
            throw err;
        }
    },
};

export const COPILOT_PLAN_TOOLS: SuiteTool<any>[] = [proposePlanTool];
