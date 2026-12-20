/**
 * The proactive Pluto's tools (migration 71). Reads: get_briefing, get_setup_score, list_alerts. Drafts and proposals: begin_interview, save_interview_answer,
 * finish_interview (proposals only: nothing is applied), plan_outreach_in_a_box (stores a DRAFT plan that a person approves). None of them sends, starts, steps or
 * schedules anything, and none changes a limit or a rule. Text that came from the workspace (campaign names, replies) comes back inside an untrusted_data block.
 */
import { z } from "zod";
import { realDb } from "../../business-profile/profile.service.js";
import { PlanError, type PlanDeps } from "../../copilot/plans.service.js";
import { ProactiveError } from "../../proactive/common.js";
import { ensureBriefing, currentBriefing } from "../../proactive/briefing.service.js";
import { listAlerts } from "../../proactive/alerts.service.js";
import { getSetupScore } from "../../proactive/setup.service.js";
import { finishInterview, getInterview, saveAnswer, startInterview, type InterviewView } from "../../proactive/interview.service.js";
import { planLaunch, type LaunchInput } from "../../proactive/launch.service.js";
import { INTERVIEW } from "../../../lib/interview.js";
import { askFirstReason, plainId } from "./tools-copilot-shared.js";
import { FOLLOW_UP, SCHEDULE } from "./tools-copilot-build.js";
import { SEGMENT_FIELDS } from "./tools-proactive-steps.js";
import { ToolRefused, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

const pctx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log, queues: c.queues });

async function proactive<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (err instanceof ProactiveError) throw new ToolRefused(err.message, err.code);
        if (err instanceof PlanError) throw new ToolRefused(err.message, err.code);
        throw err;
    }
}

async function planDeps(): Promise<PlanDeps> {
    const { TOOLS } = await import("./registry.js");
    const { runApprovedTool, undoAction } = await import("./pipeline.js");
    const byName = new Map(TOOLS.map((t) => [t.name, t] as const));
    return { tool: (n) => byName.get(n), run: runApprovedTool, undo: undoAction };
}

// ---- reads ----------------------------------------------------------------------------------------------------------------------------

const BRIEFING = z.object({
    kind: z.enum(["daily", "weekly"]).optional().describe("daily (default) or weekly"),
    make_now: z.boolean().optional().describe("Make today's briefing now when there is none yet (it is deterministic and sends nothing)"),
}).strict();

export const getBriefingTool: SuiteTool<z.infer<typeof BRIEFING>> = {
    name: "get_briefing", title: "Briefing", tier: "T0", effect: "read", minRole: "member",
    description: "Read the person's briefing for today (or this week): the few things most worth doing, ranked, each with its link and the number behind it. It is chosen by fixed rules from the app's own data and respects what the person is allowed to see. Use it when someone asks what to do today or this week.",
    schema: BRIEFING,
    async run(a, ctx) {
        const kind = a.kind ?? "daily";
        const c = pctx(ctx);
        const b = a.make_now ? (await proactive(() => ensureBriefing(realDb, c, kind))).briefing : await currentBriefing(realDb, c, kind);
        if (!b) return { result: { ok: true, exists: false, note: "There is no briefing for this period yet. Call again with make_now true to make it." } };
        return {
            result: { ok: true, exists: true, kind: b.kind, period: b.period_key, summary_source: b.text_source, ...untrusted({ summary: b.text, items: b.items.map((i) => ({ rank: i.rank, title: i.title, detail: i.detail, link: i.href, evidence: i.evidence })) }) },
        };
    },
};

const NONE = z.object({}).strict();
export const getSetupScoreTool: SuiteTool<z.infer<typeof NONE>> = {
    name: "get_setup_score", title: "Setup score", tier: "T0", effect: "read", minRole: "viewer",
    description: "The workspace's setup score (0 to 100) and the checklist behind it: account connected, Business Profile, SOP, Brain check, reply bot, booking, calendar, campaign with a follow-up and working hours, content automation, email inbox, team. Each item says what is true now and why it matters, and the next best step is named. Nothing is called done unless a table proves it.",
    schema: NONE,
    async run(_a, ctx) {
        const s = await getSetupScore(realDb, ctx.workspaceId, { fresh: true });
        return {
            result: {
                ok: true, score: s.score, done: s.done, of: s.items.length, below_threshold: s.below_threshold, next_step: s.next,
                items: s.items.map((i) => ({ key: i.key, label: i.label, state: i.state, detail: i.detail, weight: i.weight, skipped_for_now: !!i.skipped_until, opens: i.action.href, human_only: i.human_only })),
                href: "/copilot?setup=1",
            },
        };
    },
};

const ALERTS = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict();
export const listAlertsTool: SuiteTool<z.infer<typeof ALERTS>> = {
    name: "list_alerts", title: "Alerts and opportunities", tier: "T0", effect: "read", minRole: "viewer",
    description: "The alerts and opportunities the person can see now: a reply or acceptance rate that dropped, a stalled campaign, a broken sender account, replies waiting too long, interested leads with no meeting offered, meetings without an outcome, Brain check findings, and clearly better campaigns, lists or templates. Rates come with their sample size; under 5 people there is no alert, under 20 it is marked directional.",
    schema: ALERTS,
    async run(a, ctx) {
        const { alerts, heavy_ready } = await listAlerts(realDb, pctx(ctx));
        return {
            result: {
                ok: true, count: alerts.length, funnel_checks_ready: heavy_ready, href: "/copilot?tab=alerts",
                ...untrusted({ alerts: alerts.slice(0, a.limit ?? 10).map((x) => ({ type: x.type, kind: x.kind, severity: x.severity, title: x.title, detail: x.detail, link: x.href, evidence: x.evidence, sample: x.sample ?? null })) }),
            },
        };
    },
};

// ---- interview --------------------------------------------------------------------------------------------------------------------------

const interviewSummary = (i: InterviewView) => ({
    interview_id: i.id, status: i.status, step: i.step, answered: i.progress.answered, of: i.progress.total, still_needed: i.missing_required.map((m) => m.label), href: `/copilot?interview=${i.id}`,
});

export const beginInterviewTool: SuiteTool<z.infer<typeof NONE>> = {
    name: "begin_interview", title: "Setup interview", tier: "T1", effect: "draft", minRole: "member",
    description: "Start the guided 'Set me up' interview, or resume the one in progress. It creates only the interview record; the person answers the questions in the app (company and offer, who they sell to, how they sell, red lines and tone, their voice, meeting preferences) and nothing is applied. Tell them it is waiting for them and offer the link.",
    schema: NONE,
    async run(_a, ctx) {
        const out = await proactive(() => startInterview(realDb, pctx(ctx)));
        return {
            result: { ok: true, resumed: out.resumed, ...interviewSummary(out.interview), questions: INTERVIEW.map((s) => ({ step: s.key, title: s.title })), note: "The questions are shown to the person in the app. Never say anything was set up." },
            ui: { type: "open_screen", data: { href: `/copilot?interview=${out.interview.id}`, label: out.resumed ? "Continue the setup interview" : "Start the setup interview", screen: "interview", entity_id: out.interview.id, highlight: [] } },
        };
    },
};

const ANSWER = z.object({
    interview_id: plainId,
    step: z.enum(["company", "audience", "selling", "red_lines", "voice", "meetings"]),
    key: z.string().min(1).max(40).describe("The question key, for example what_we_do, titles, how_we_sell, never_words, sample_1, meeting_length"),
    value: z.string().max(1000).describe("Exactly what the person said, as plain text. Never a password, key or token"),
}).strict();

export const saveInterviewAnswerTool: SuiteTool<z.infer<typeof ANSWER>> = {
    name: "save_interview_answer", title: "Answer saved", tier: "T1", effect: "draft", minRole: "member",
    description: "Save ONE answer of the person's setup interview, in their own words (do not rewrite or add to it). It is stored as plain text and used only to make proposals when the interview is finished. Text that looks like a secret is refused.",
    schema: ANSWER,
    async run(a, ctx) {
        const i = await proactive(() => saveAnswer(realDb, pctx(ctx), a.interview_id, { step: a.step, key: a.key, value: a.value }));
        return { result: { ok: true, ...interviewSummary(i) } };
    },
};

const FINISH = z.object({ interview_id: plainId }).strict();
export const finishInterviewTool: SuiteTool<z.infer<typeof FINISH>> = {
    name: "finish_interview", title: "Proposals from your interview", tier: "T1", effect: "draft", minRole: "member", domain: "docs",
    description: "Finish the setup interview and make PROPOSALS from the answers: a draft SOP doc (readable by Pluto only until the person chooses), Business Profile fields for the review screen (each citing the person's own answer), a starter plan waiting for approval, and a Brain check. Nothing is applied. Say the proposals are waiting for their review.",
    schema: FINISH,
    confirm: (_a, ctx) => askFirstReason(ctx, "docs"),
    pendingTitle: "Proposals from your interview: waiting for you",
    async preflight(a, ctx) {
        const i = await getInterview(realDb, pctx(ctx));
        return { summary: "Make proposals from your setup interview: a draft SOP, profile fields to review, a starter plan and a Brain check", details: [{ label: "Answers", value: i && i.id === a.interview_id ? `${i.progress.answered} of ${i.progress.total} questions answered` : "your answers" }, { label: "Applied", value: "nothing: you review every proposal" }], openUrl: `/copilot?interview=${a.interview_id}` };
    },
    async run(a, ctx) {
        const i = await proactive(async () => finishInterview(realDb, pctx(ctx), a.interview_id, { plan: await planDeps() }));
        const p = i.proposals;
        return {
            result: {
                ok: true, status: i.status, applied: false,
                proposals: { sop_doc: p?.sop_doc ?? null, profile_fill: p?.profile_fill ?? null, plan: p?.plan ?? null, brain_check: p?.brain_check ?? null },
                note: "Nothing was applied. The person reviews the SOP draft, the profile fields and the plan.",
            },
            action: { summary: "Proposals made from the setup interview", entity: p?.sop_doc ? { type: "doc", id: p.sop_doc.id, label: p.sop_doc.title } : null, openUrl: p?.sop_doc?.href ?? "/copilot", noActivity: true },
        };
    },
};

// ---- launch in a box --------------------------------------------------------------------------------------------------------------------

const LAUNCH = z.object({
    name: z.string().trim().min(1).max(40).describe("A short name used for the lead sheet, the campaign and the funnel, for example Heads of recruiting DE"),
    segment_id: plainId.optional().describe("An existing Business Profile segment (from get_business_profile)"),
    new_segment: SEGMENT_FIELDS.optional().describe("A new audience segment to add to the Business Profile as the first step (needs an admin to approve the plan)"),
    audience: z.object({
        name: z.string().trim().min(1).max(100), titles: z.array(z.string().trim().min(1).max(80)).min(1).max(10), industries: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
        regions: z.array(z.string().trim().min(1).max(80)).max(10).optional(), exclusions: z.array(z.string().trim().min(1).max(80)).max(10).optional(),
    }).strict().optional().describe("Just the job titles to search for, when the person does not want a profile segment"),
    linkedin_account_id: plainId.describe("One of the caller's own connected LinkedIn accounts"),
    lead_sheet_id: plainId.optional().describe("An existing lead list of this workspace to contact (from discover_setup or ask_choice). Then no list is created"),
    job_keywords: z.array(z.string().trim().min(2).max(80)).min(1).max(5).optional().describe("For a NEW audience list (a Daily ICP leads sheet): 1 to 5 roles a company that needs the offer would be hiring for right now, for example \"dispatcher\" for a freight automation tool. Needed when no lead_sheet_id is given"),
    target_count: z.number().int().optional().describe("Not used for a Daily ICP leads list (it finds up to 14 people a day); kept for compatibility"),
    template_ids: z.array(plainId).max(6).optional().describe("Message Library templates to use: one connection request template, then follow-up templates in order"),
    connection_note: z.string().max(2000).optional().describe("A drafted connection note, when no templates are given"),
    follow_ups: z.array(FOLLOW_UP).max(5).optional().describe("Drafted follow-up messages, when no templates are given"),
    schedule: SCHEDULE,
    daily_limit: z.number().optional().describe("Optional cap on sends per day for the campaign: 1 to 100. The server rejects anything outside the range"),
    reply_bot: z.boolean().optional().describe("Prepare the reply bot DRAFT for the campaign. Default true"),
    meeting_type: z.object({ name: z.string().trim().min(1).max(100), duration_min: z.number().int().min(5).max(480), location_kind: z.enum(["meet", "phone", "in_person"]).optional() }).strict().optional().describe("A first meeting type, saved inactive"),
    save_funnel: z.boolean().optional().describe("Save a funnel for the campaign. Default true"),
    check_setup: z.boolean().optional().describe("Run the Brain check at the end. Default true"),
}).strict();

export const planOutreachInABoxTool: SuiteTool<z.infer<typeof LAUNCH>> = {
    name: "plan_outreach_in_a_box", title: "Plan ready", tier: "T1", effect: "draft", minRole: "member", domain: "campaigns",
    description: "The 'Launch outreach for a segment' plan: pick or add the audience segment, use the lead list the person named (lead_sheet_id) or create a Daily ICP leads list for the segment (job_keywords: roles a buying company hires for; it waits for the person to confirm it), a campaign DRAFT from Message Library templates or a drafted sequence, the reply bot draft, an inactive meeting type, a funnel for the campaign and a check against the SOPs. It stores ONE draft plan; the person approves the whole plan or step by step. There is no Start step: it ends with a checklist of what is still needed before they press Start. Use get_business_profile first to pick the segment, and list templates for wording.",
    schema: LAUNCH,
    async run(a, ctx) {
        const plan = await proactive(async () => planLaunch(realDb, pctx(ctx), a as LaunchInput, await planDeps()));
        return {
            result: {
                ok: true, plan_id: plan.id, status: "draft", risk: plan.risk, steps: plan.steps.map((s) => ({ n: s.position, tool: s.kind, title: s.title, risk: s.risk, needs_own_ack: s.needs_ack })),
                note: "NOT run. The plan card is shown to the person: they review and approve it there. Tell them it is ready for their approval; it ends with a checklist for pressing Start, which is always theirs. Never say anything was created.",
            },
            ui: { type: "plan_card", data: { plan_id: plan.id, plan } },
        };
    },
};

export const PROACTIVE_TOOLS: SuiteTool<any>[] = [getBriefingTool, getSetupScoreTool, listAlertsTool, beginInterviewTool, saveInterviewAnswerTool, finishInterviewTool, planOutreachInABoxTool];
