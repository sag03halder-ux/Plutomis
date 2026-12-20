/**
 * Interview mode, "Set me up" (migration 71): a guided conversation that asks about the company, the audience, how it sells, red lines and tone, the
 * person's voice and their meeting preferences, and then makes PROPOSALS only.
 *
 *   one interview per person at a time: starting again resumes the one in progress (answers, skipped steps and the step are kept)
 *   answers are plain text the person wrote; text that looks like a secret is refused; only the person who owns an interview can read, change or delete it
 *   finishing creates, and applies NOTHING:
 *     - a draft SOP doc in Docs (role SOP, AI job: Pluto only, until the person chooses more) that holds every answer word for word
 *     - Business Profile fields for the existing review screen (each cites the person's own answer in that SOP as its source; a person accepts, edits or dismisses)
 *     - a starter plan through Pluto plan system (a lead sheet, a campaign draft, the reply bot draft, a meeting type, a funnel, a check) waiting for approval
 *     - a Brain check run (the deterministic checks only)
 *   "Delete my interview data" removes the answers; what finishing created stays, because it is the person's own docs and proposals
 */
import { randomUUID } from "node:crypto";
import { createDoc } from "../docs.service.js";
import { chunkMarkdown } from "../docs-brain/chunks.service.js";
import { buildFillEntries, type DocForFill } from "../../lib/profile-fill.js";
import { hashOf } from "../../lib/brain-check.js";
import { loadProfile, realDb } from "../business-profile/profile.service.js";
import { currentProfileOf, persist } from "../brain-check/fill.service.js";
import { runBrainCheck } from "../brain-check/run.service.js";
import { BrainError } from "../brain-check/common.js";
import { getBrainLlm } from "../brain-check/sweep.js";
import { markAiCreated } from "../copilot/ai-created.service.js";
import { loadSettings } from "../copilot/settings.service.js";
import type { PlanDeps } from "../copilot/plans.service.js";
import { ToolNotFound, ToolRefused } from "../agent/suite/kit.js";
import {
    INTERVIEW, INTERVIEW_STEPS, STEP_ORDER, answerOf, audienceFromAnswers, checkAnswer, fillFieldsFromAnswers, hasAnyAnswer, meetingFromAnswers, missingRequired, sopMarkdown, starterMessages,
    type Answers, type InterviewStep,
} from "../../lib/interview.js";
import { planLaunch } from "./launch.service.js";
import { dailyLeadsEnabled } from "../../queues/cron-daily-leads.job.js";
import { suggestIcp } from "../daily-leads/icp-suggest.service.js";
import { loadPrefs } from "./prefs.service.js";
import { ProactiveError, forbidden, invalid, iso, notFound, parseJson, type Db, type ProCtx } from "./common.js";

export type Proposals = {
    sop_doc: { id: string; title: string; href: string } | null;
    profile_fill: { proposal_id: string; fields: number; href: string } | { skipped: string } | null;
    plan: { id: string; title: string; steps: number; href: string } | { skipped: string } | null;
    brain_check: { score: number | null; open_findings: number; href: string } | { skipped: string } | null;
    applied: false;
};

export type InterviewView = {
    id: string; status: "in_progress" | "review" | "finished"; step: InterviewStep; answers: Answers; skipped: InterviewStep[];
    progress: { answered: number; total: number; steps_done: number; steps_total: number };
    missing_required: { step: InterviewStep; key: string; label: string }[];
    proposals: Proposals | null; created_at: string | null; updated_at: string | null; finished_at: string | null;
};

const total = () => INTERVIEW.reduce((n, s) => n + s.questions.length, 0);

function view(r: any): InterviewView {
    const answers = parseJson<Answers>(r.answers_json, {});
    const skipped = parseJson<InterviewStep[]>(r.skipped_json, []).filter((s) => (INTERVIEW_STEPS as readonly string[]).includes(s));
    const answered = INTERVIEW_STEPS.reduce((n, s) => n + Object.values(answers[s] ?? {}).filter((v) => String(v).trim()).length, 0);
    const stepsDone = INTERVIEW.filter((s) => skipped.includes(s.key) || s.questions.some((q) => String(answers[s.key]?.[q.key] ?? "").trim())).length;
    return {
        id: String(r.id), status: r.status, step: (INTERVIEW_STEPS as readonly string[]).includes(r.step) ? r.step : "company", answers, skipped,
        progress: { answered, total: total(), steps_done: stepsDone, steps_total: INTERVIEW.length }, missing_required: missingRequired(answers, skipped),
        proposals: r.proposals_json ? parseJson<Proposals | null>(r.proposals_json, null) : null, created_at: iso(r.created_at), updated_at: iso(r.updated_at), finished_at: iso(r.finished_at),
    };
}

const requireMember = (ctx: ProCtx) => {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot run the setup interview.");
};

async function load(db: Db, ctx: ProCtx, id: string) {
    if (typeof id !== "string" || !id || id.length > 64) throw notFound("Interview");
    const r = await db.queryOne(`SELECT * FROM copilot_interviews WHERE workspace_id = ? AND user_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, ctx.userId, id]);
    if (!r) throw notFound("Interview");
    return r;
}

/** The person's newest interview of any state (null when they never started one). */
export async function getInterview(db: Db, ctx: ProCtx): Promise<InterviewView | null> {
    requireMember(ctx);
    const r = await db.queryOne(`SELECT * FROM copilot_interviews WHERE workspace_id = ? AND user_id = ? ORDER BY updated_at DESC, created_at DESC LIMIT 1`, [ctx.workspaceId, ctx.userId]);
    return r ? view(r) : null;
}

/** Starts the interview, or resumes the one in progress (its answers and its step are kept). */
export async function startInterview(db: Db, ctx: ProCtx): Promise<{ interview: InterviewView; resumed: boolean }> {
    requireMember(ctx);
    const open = await db.queryOne(`SELECT * FROM copilot_interviews WHERE workspace_id = ? AND user_id = ? AND status IN ('in_progress','review') ORDER BY updated_at DESC LIMIT 1`, [ctx.workspaceId, ctx.userId]);
    if (open) return { interview: view(open), resumed: true };
    const id = randomUUID();
    await db.execute(`INSERT INTO copilot_interviews (workspace_id, id, user_id, status, step, answers_json) VALUES (?, ?, ?, 'in_progress', 'company', '{}')`, [ctx.workspaceId, id, ctx.userId]);
    return { interview: view(await load(db, ctx, id)), resumed: false };
}

const editable = (r: any) => {
    if (r.status === "finished") throw new ProactiveError(409, "finished", "This interview is finished. Start a new one to answer again.");
};

export async function saveAnswer(db: Db, ctx: ProCtx, id: string, input: { step: unknown; key: unknown; value: unknown }): Promise<InterviewView> {
    requireMember(ctx);
    const r = await load(db, ctx, id);
    editable(r);
    const checked = checkAnswer(input.step, input.key, input.value);
    if (!checked.ok) throw invalid(checked.violations);
    const answers = parseJson<Answers>(r.answers_json, {});
    const stepAnswers = { ...(answers[checked.step] ?? {}) };
    if (checked.value) stepAnswers[checked.key] = checked.value;
    else delete stepAnswers[checked.key];
    answers[checked.step] = stepAnswers;
    // answering a step that was skipped brings it back
    const skipped = parseJson<string[]>(r.skipped_json, []).filter((s) => s !== checked.step);
    await db.execute(`UPDATE copilot_interviews SET answers_json = ?, skipped_json = ?, status = 'in_progress' WHERE workspace_id = ? AND user_id = ? AND id = ?`, [JSON.stringify(answers), JSON.stringify(skipped), ctx.workspaceId, ctx.userId, id]);
    return view(await load(db, ctx, id));
}

export async function setStep(db: Db, ctx: ProCtx, id: string, step: unknown): Promise<InterviewView> {
    requireMember(ctx);
    const r = await load(db, ctx, id);
    editable(r);
    if (typeof step !== "string" || !(INTERVIEW_STEPS as readonly string[]).includes(step)) throw invalid([{ field: "step", message: `step is one of ${INTERVIEW_STEPS.join(", ")}` }]);
    await db.execute(`UPDATE copilot_interviews SET step = ?, status = 'in_progress' WHERE workspace_id = ? AND user_id = ? AND id = ?`, [step, ctx.workspaceId, ctx.userId, id]);
    return view(await load(db, ctx, id));
}

export async function skipStep(db: Db, ctx: ProCtx, id: string, step: unknown, skip: boolean): Promise<InterviewView> {
    requireMember(ctx);
    const r = await load(db, ctx, id);
    editable(r);
    if (typeof step !== "string" || !(INTERVIEW_STEPS as readonly string[]).includes(step)) throw invalid([{ field: "step", message: `step is one of ${INTERVIEW_STEPS.join(", ")}` }]);
    const cur = parseJson<string[]>(r.skipped_json, []).filter((s) => s !== step);
    if (skip) cur.push(step);
    cur.sort((a, b) => STEP_ORDER[a as InterviewStep] - STEP_ORDER[b as InterviewStep]);
    await db.execute(`UPDATE copilot_interviews SET skipped_json = ? WHERE workspace_id = ? AND user_id = ? AND id = ?`, [JSON.stringify(cur), ctx.workspaceId, ctx.userId, id]);
    return view(await load(db, ctx, id));
}

/** The review screen: every answer shown before any proposal is made. Required questions must be answered (or their step skipped). */
export async function toReview(db: Db, ctx: ProCtx, id: string): Promise<InterviewView> {
    requireMember(ctx);
    const r = await load(db, ctx, id);
    editable(r);
    const v = view(r);
    if (!hasAnyAnswer(v.answers)) throw new ProactiveError(400, "nothing_to_review", "Answer at least one question first.");
    if (v.missing_required.length) throw new ProactiveError(400, "answer_required", `Still needed: ${v.missing_required.map((m) => m.label).join("; ")}. Answer them, or skip their step.`);
    await db.execute(`UPDATE copilot_interviews SET status = 'review' WHERE workspace_id = ? AND user_id = ? AND id = ?`, [ctx.workspaceId, ctx.userId, id]);
    return view(await load(db, ctx, id));
}

// ---- finishing ----------------------------------------------------------------------------------------------------------------------

const hrefs = { fill: "/settings?tab=business-profile&view=brain-check&fill=1", brain: "/settings?tab=business-profile&view=brain-check" };

/** "UTC+01:00" for a zone right now: the form the campaign schedule takes (a zone name does not fit its 12 character field). */
export function utcOffsetLabel(tz: string, now = new Date()): string {
    try {
        const part = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
        const m = /GMT(?:([+-])(\d{1,2})(?::(\d{2}))?)?/.exec(part);
        if (!m || !m[1]) return "UTC+00:00";
        return `UTC${m[1]}${m[2]!.padStart(2, "0")}:${m[3] ?? "00"}`;
    } catch {
        return "UTC+00:00";
    }
}

/** suggestJobs: the hiring roles for the starter plan's Daily ICP leads list, from what the person sells (the ICP suggestion; injectable for tests). */
export type FinishDeps = { plan: PlanDeps; now?: Date; suggestJobs?: (description: string) => Promise<string[]> };

/** The roles a buying company would be hiring for, from "what we sell" and "what we do" (the same suggestion the New Lead List screen offers). */
async function starterJobs(answers: Answers, deps: FinishDeps): Promise<string[]> {
    const description = [answerOf(answers, "company", "what_we_sell"), answerOf(answers, "company", "what_we_do")].map((x) => String(x ?? "").trim()).filter(Boolean).join(". ").slice(0, 990);
    if (description.length < 10) return [];
    const suggest = deps.suggestJobs ?? (async (d: string) => (await suggestIcp(d)).job_keywords ?? []);
    try {
        return (await suggest(description)).map((k) => String(k).trim()).filter((k) => k.length >= 2).slice(0, 5);
    } catch {
        return [];
    }
}

/** Creates the proposals from the answers. Nothing is applied. Calling it twice returns the first result. */
export async function finishInterview(db: Db, ctx: ProCtx, id: string, deps: FinishDeps): Promise<InterviewView> {
    requireMember(ctx);
    const r = await load(db, ctx, id);
    if (r.status === "finished") return view(r);
    const v = view(r);
    if (!hasAnyAnswer(v.answers)) throw new ProactiveError(400, "nothing_to_review", "Answer at least one question first.");
    if (v.missing_required.length) throw new ProactiveError(400, "answer_required", `Still needed: ${v.missing_required.map((m) => m.label).join("; ")}.`);
    const settings = await loadSettings(db, ctx.workspaceId);
    if (!settings.enabled) throw new ProactiveError(403, "copilot_disabled", `${settings.name} is switched off for this workspace.`);
    // claim it, so two clicks make one set of proposals
    const claim = (await db.execute(`UPDATE copilot_interviews SET finished_at = NOW(3) WHERE workspace_id = ? AND user_id = ? AND id = ? AND finished_at IS NULL AND status <> 'finished'`, [ctx.workspaceId, ctx.userId, id])) as any;
    if (Number(claim?.affectedRows ?? 1) === 0) return view(await load(db, ctx, id));
    const props: Proposals = { sop_doc: null, profile_fill: null, plan: null, brain_check: null, applied: false };
    try {
        // 1. the draft SOP that holds the answers word for word (the AI job is Pluto only)
        const md = sopMarkdown(v.answers, v.skipped);
        const title = "Company SOP (draft from your interview)";
        const doc = await createDoc(ctx.workspaceId, { userId: ctx.userId, role: ctx.role }, { title, markdown: md, visibility: "workspace", ai: { doc_role: "sop", ai_jobs: ["copilot"] } }, ctx.log);
        props.sop_doc = { id: doc.id, title, href: `/docs/${doc.id}` };
        if (settings.ai_marking) await markAiCreated(db, { workspaceId: ctx.workspaceId, userId: ctx.userId, entityType: "doc", entityId: doc.id });

        // 2. profile fields for the review screen, each citing the answer in that SOP
        const chunks = chunkMarkdown(md).map((c) => ({ chunk_index: c.chunk_index, text: c.text }));
        const sop: DocForFill & { jobs: string[]; updated_at: string | null } = { label: "D1", doc_id: doc.id, title, version: doc.version, role: "sop", chunks, jobs: ["copilot"], updated_at: null };
        const profile = await loadProfile(realDb, ctx.workspaceId);
        const built = buildFillEntries(fillFieldsFromAnswers(v.answers, v.skipped, "D1") as any, { docs: new Map([["D1", sop]]), current: currentProfileOf(profile as any), known: new Set() });
        if (built.entries.length) {
            const stored = await persist({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log }, "profile_fill", {
                hash: hashOf({ interview: id, fields: built.entries.map((e) => e.fingerprint) }), baseRevision: profile.revision, docs: [sop], entries: built.entries, model: null, calls: 0, tin: 0, tout: 0,
            });
            props.profile_fill = { proposal_id: stored.id, fields: built.entries.length, href: hrefs.fill };
        } else props.profile_fill = { skipped: "The answers matched what the profile already says, so there is nothing to propose." };

        // 3. a starter plan (a draft that waits for approval)
        props.plan = await starterPlan(db, ctx, v.answers, deps);

        // 4. the Brain check (deterministic checks only)
        try {
            const out = await runBrainCheck({ workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log }, { llm: getBrainLlm() }, { trigger: "agent", include_model: false });
            props.brain_check = { score: out.run.score ?? null, open_findings: out.run.findings_open ?? 0, href: hrefs.brain };
        } catch (err: any) {
            props.brain_check = { skipped: err instanceof BrainError ? err.message : "The Brain check could not run right now." };
        }
    } catch (err) {
        await db.execute(`UPDATE copilot_interviews SET finished_at = NULL, proposals_json = ? WHERE workspace_id = ? AND user_id = ? AND id = ?`, [JSON.stringify(props), ctx.workspaceId, ctx.userId, id]);
        throw err;
    }
    await db.execute(`UPDATE copilot_interviews SET status = 'finished', proposals_json = ?, finished_at = NOW(3) WHERE workspace_id = ? AND user_id = ? AND id = ?`, [JSON.stringify(props), ctx.workspaceId, ctx.userId, id]);
    return view(await load(db, ctx, id));
}

async function starterPlan(db: Db, ctx: ProCtx, answers: Answers, deps: FinishDeps): Promise<Proposals["plan"]> {
    const audience = audienceFromAnswers(answers);
    if (!audience) return { skipped: "No job titles were given, so there is nothing to search for yet." };
    const acct = (await db.queryOne(`SELECT id FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND user_id = ? AND COALESCE(status, 'active') = 'active') ORDER BY created_at ASC LIMIT 1`, [ctx.workspaceId, ctx.userId])) as any;
    if (!acct) return { skipped: "You have no connected LinkedIn account yet. Connect one (only you can), then ask Pluto to set up outreach for this audience." };
    // the audience list is a Daily ICP leads sheet (Pluto makes no keyword search sheet): it needs the roles a buying company hires for
    if (!dailyLeadsEnabled()) return { skipped: "Daily ICP leads is not switched on, so Pluto cannot build an audience list from your answers. Ask Pluto for a list from a post link, a search link, or your connections, invitations or sent requests." };
    const jobs = await starterJobs(answers, deps);
    if (jobs.length === 0) return { skipped: "Pluto could not tell which roles your buyers hire for from your answers. Ask Pluto to set up outreach and name them, or give it a post or search link." };
    const prefs = await loadPrefs(db, ctx.workspaceId, ctx.userId);
    const msgs = starterMessages(answers);
    const meeting = meetingFromAnswers(answers);
    try {
        const plan = await planLaunch(db, { workspaceId: ctx.workspaceId, userId: ctx.userId, role: ctx.role, log: ctx.log, queues: ctx.queues }, {
            name: audience.name.slice(0, 40), audience, linkedin_account_id: String(acct.id), job_keywords: jobs, connection_note: msgs.connection_note, follow_ups: msgs.follow_ups,
            schedule: { days: ["monday", "tuesday", "wednesday", "thursday", "friday"], from: "09:00", to: "17:00", timezone: utcOffsetLabel(prefs.tz, deps.now) },
            reply_bot: true, ...(meeting ? { meeting_type: meeting } : {}), save_funnel: true, check_setup: false,
        }, deps.plan);
        return { id: plan.id, title: plan.title, steps: plan.steps.length, href: `/copilot?plan=${plan.id}` };
    } catch (err: any) {
        if (err instanceof ToolRefused || err instanceof ToolNotFound || err?.name === "PlanError") return { skipped: `The starter plan could not be made: ${String(err.message).slice(0, 300)}` };
        throw err;
    }
}

// ---- deleting -----------------------------------------------------------------------------------------------------------------------

export async function deleteInterview(db: Db, ctx: ProCtx, id: string): Promise<void> {
    await load(db, ctx, id);
    await db.execute(`DELETE FROM copilot_interviews WHERE workspace_id = ? AND user_id = ? AND id = ?`, [ctx.workspaceId, ctx.userId, id]);
}

/** "Delete my interview data": every interview of this person in this workspace. */
export async function deleteAllInterviews(db: Db, ctx: ProCtx): Promise<number> {
    const r = (await db.execute(`DELETE FROM copilot_interviews WHERE workspace_id = ? AND user_id = ?`, [ctx.workspaceId, ctx.userId])) as any;
    return Number(r?.affectedRows ?? 0);
}
