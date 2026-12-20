/**
 * "Pluto follow-ups" for Pluto (pure functions, no I/O): how a stored follow-up step is read, switched to AI mode with a goal, given a
 * new goal, or switched back to a fixed text. The stored fields are the ones the campaign editor writes (see lib/sop-follow-up.ts):
 *   mode "ai_sop" | absent, ai_goal, sop_doc_ids, review_before_send, and `message` (+ `subject` for email) as the FALLBACK text of an AI step.
 *
 * The goal is MANDATORY for an AI step. Pluto writes a specific goal for every step; the person can edit it on the card before confirming.
 * (The campaign API gets the same rule on the server in the follow-up editor work; these tools always send a goal, so both agree.)
 */
import { AI_GOAL_MAX, SOP_DOC_IDS_MAX } from "../../../lib/sop-follow-up.js";
import { FOLLOW_UP_MAX_MESSAGES } from "../../../lib/campaign-config.js";

export type FollowUpChannel = "linkedin" | "email";
export type StoredStep = Record<string, any>;

export const GOAL_EMPTY = "Add a goal so the AI knows what this follow-up should do.";
export const GOAL_TOO_LONG = `The goal can be at most ${AI_GOAL_MAX} characters.`;
export const GOAL_TOO_VAGUE = "The goal is too short to guide the AI. Say what this follow-up should achieve, for example: ask whether they saw the last note and offer a short call.";
export const GOAL_DUPLICATE = "Another follow-up in this campaign already has this exact goal. Give each follow-up its own goal (step 1 and step 3 should not do the same job).";
export const FALLBACK_REQUIRED = "A follow-up written by AI needs your own text as the fallback, sent as it is when the AI cannot write a safe message. Write a short fallback text and pass it as fallback_message.";

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

/** Why a goal cannot be used, or null. `others` are the goals of the other AI steps of the same campaign. */
export function goalProblem(goal: unknown, others: string[] = []): string | null {
    const g = typeof goal === "string" ? goal.trim() : "";
    if (!g) return GOAL_EMPTY;
    if (g.length > AI_GOAL_MAX) return GOAL_TOO_LONG;
    if (words(g).length < 3) return GOAL_TOO_VAGUE;
    const key = g.toLowerCase().replace(/\s+/g, " ");
    if (others.some((o) => o.trim().toLowerCase().replace(/\s+/g, " ") === key)) return GOAL_DUPLICATE;
    return null;
}

export const isAiStep = (s: StoredStep | undefined | null) => s?.mode === "ai_sop";
export const goalOf = (s: StoredStep | undefined | null) => (typeof s?.ai_goal === "string" ? s.ai_goal.trim() : "");

const AI_KEYS = ["mode", "ai_goal", "sop_doc_ids", "review_before_send"] as const;

/** The goals of every AI step except the one at `index` (0-based). */
export const otherGoals = (list: StoredStep[], index: number) => list.filter((s, i) => i !== index && isAiStep(s)).map(goalOf).filter(Boolean);

export type AiModeInput = {
    goal: string;
    sop_doc_ids?: string[];
    fallback_message?: string;
    fallback_subject?: string;
    review_before_send?: boolean;
    delay_days?: number;
    delay_hours?: number;
};

export class StepProblem extends Error {
    code: string;
    constructor(message: string, code = "invalid") {
        super(message);
        this.name = "StepProblem";
        this.code = code;
    }
}

/** 1-based position -> 0-based index. A position one past the end appends a new step; anything else out of range is refused. */
export function indexOfPosition(list: StoredStep[], position: number, allowAppend: boolean): number {
    if (!Number.isInteger(position) || position < 1) throw new StepProblem("position is the number of the follow-up, starting at 1.");
    if (position <= list.length) return position - 1;
    if (allowAppend && position === list.length + 1) {
        if (list.length >= FOLLOW_UP_MAX_MESSAGES) throw new StepProblem(`A campaign can have at most ${FOLLOW_UP_MAX_MESSAGES} follow-ups.`, "too_many");
        return list.length;
    }
    throw new StepProblem(list.length === 0 ? "This campaign has no follow-ups yet. Use position 1 to add the first one." : `This campaign has ${list.length} follow-up${list.length === 1 ? "" : "s"}. Use a position from 1 to ${list.length}${allowAppend ? `, or ${list.length + 1} to add one` : ""}.`);
}

/** The step switched to AI mode. Keeps every other stored field (delay, attachments) as it was. Returns a new array. */
export function withAiMode(list: StoredStep[], position: number, a: AiModeInput, channel: FollowUpChannel): StoredStep[] {
    const index = indexOfPosition(list, position, true);
    const existing = list[index];
    const problem = goalProblem(a.goal, otherGoals(list, index));
    if (problem) throw new StepProblem(problem, "goal");
    const message = (a.fallback_message ?? (existing ? String(existing.message ?? existing.text ?? existing.body ?? "") : "")).trim();
    if (!message) throw new StepProblem(FALLBACK_REQUIRED, "fallback_required");
    if (!existing && a.delay_days === undefined) throw new StepProblem("A new follow-up needs delay_days (how many days after the previous step).", "delay_required");
    if ((a.sop_doc_ids?.length ?? 0) > SOP_DOC_IDS_MAX) throw new StepProblem(`Use at most ${SOP_DOC_IDS_MAX} SOP documents.`);
    const step: StoredStep = { ...(existing ?? { delay: a.delay_days ?? 0, delay_hours: a.delay_hours ?? 0 }) };
    step.message = message;
    if (a.delay_days !== undefined) step.delay = a.delay_days;
    if (a.delay_hours !== undefined) step.delay_hours = a.delay_hours;
    if (channel === "email") {
        const subject = (a.fallback_subject ?? String(existing?.subject ?? "")).trim();
        if (subject) step.subject = subject;
    }
    step.mode = "ai_sop";
    step.ai_goal = a.goal.trim();
    if (a.sop_doc_ids?.length) step.sop_doc_ids = [...new Set(a.sop_doc_ids)];
    else delete step.sop_doc_ids;
    if (a.review_before_send === true) step.review_before_send = true;
    else if (a.review_before_send === false) delete step.review_before_send;
    const next = list.map((s) => ({ ...s }));
    next[index] = step;
    return next;
}

/** A new goal for a step that is already in AI mode. A fixed-text step is refused: switch it with use_ai_for_follow_up first. */
export function withGoal(list: StoredStep[], position: number, goal: string): StoredStep[] {
    const index = indexOfPosition(list, position, false);
    if (!isAiStep(list[index])) throw new StepProblem(`Follow-up ${position} is a fixed text, so it has no goal. Use use_ai_for_follow_up to make it a Pluto follow-up with a goal.`, "not_ai");
    const problem = goalProblem(goal, otherGoals(list, index));
    if (problem) throw new StepProblem(problem, "goal");
    const next = list.map((s) => ({ ...s }));
    next[index] = { ...next[index], ai_goal: goal.trim() };
    return next;
}

/** The step back to a fixed text: the AI keys go, the text stays (the fallback becomes the message that is sent to everyone). */
export function withFixedText(list: StoredStep[], position: number, message?: string): StoredStep[] {
    const index = indexOfPosition(list, position, false);
    const step: StoredStep = { ...list[index] };
    if (!isAiStep(step)) throw new StepProblem(`Follow-up ${position} is already a fixed text.`, "no_change");
    for (const k of AI_KEYS) delete step[k];
    if (message !== undefined) step.message = message;
    if (!String(step.message ?? "").trim()) throw new StepProblem("A fixed follow-up needs its text. Pass message with the text every lead should get.", "message_required");
    const next = list.map((s) => ({ ...s }));
    next[index] = step;
    return next;
}

export type StepView = { position: number; mode: "ai_sop" | "template"; goal: string | null; delay_days: number; delay_hours: number; text: string; subject?: string; sop_doc_ids: string[] | null; review_before_send: boolean; needs_goal: boolean };

/** One step as the model reads it (text is quoted data, the caller wraps it in untrusted_data). */
export function viewStep(s: StoredStep, index: number, textMax = 240): StepView {
    const ai = isAiStep(s);
    const text = String(s.message ?? s.text ?? s.body ?? "");
    const goal = goalOf(s);
    return {
        position: index + 1, mode: ai ? "ai_sop" : "template", goal: ai ? goal || null : null, delay_days: Number(s.delay ?? s.delayDays ?? 0) || 0, delay_hours: Number(s.delay_hours ?? 0) || 0,
        text: text.length > textMax ? `${text.slice(0, textMax - 1).trimEnd()}…` : text, ...(s.subject ? { subject: String(s.subject).slice(0, 160) } : {}),
        sop_doc_ids: Array.isArray(s.sop_doc_ids) && s.sop_doc_ids.length ? s.sop_doc_ids.map(String) : null, review_before_send: ai && s.review_before_send === true, needs_goal: ai && !goal,
    };
}

/** "after 3 days" / "after 1 day 4 hours" / "right after they connect" (for the first one) */
export function describeDelay(days: number, hours: number, first: boolean): string {
    const parts = [days ? `${days} day${days === 1 ? "" : "s"}` : "", hours ? `${hours} hour${hours === 1 ? "" : "s"}` : ""].filter(Boolean);
    if (parts.length === 0) return first ? "right after they connect" : "right after the previous message";
    return `${parts.join(" ")} after ${first ? "they connect" : "the previous message"}`;
}

/** A problem with the goals of a whole list of follow-ups (create or replace): two AI steps with the same goal. */
export function distinctGoalsProblem(list: { mode?: string; ai_goal?: string }[]): string | null {
    const seen = new Set<string>();
    for (const s of list) {
        if (s.mode !== "ai_sop") continue;
        const key = String(s.ai_goal ?? "").trim().toLowerCase().replace(/\s+/g, " ");
        if (!key) continue;
        if (seen.has(key)) return GOAL_DUPLICATE;
        seen.add(key);
    }
    return null;
}

/** Plain lines about the AI steps of a list, for a confirmation card or a plan step: "Follow-up 2 (after 3 days): Pluto follow-ups. Goal: ..." */
export function aiStepLines(list: StoredStep[]): { label: string; value: string }[] {
    return list.flatMap((s, i) => (isAiStep(s) ? [{ label: `Follow-up ${i + 1}`, value: `Pluto follow-ups. Goal: ${goalOf(s) || "(none)"}${s.review_before_send === true ? ". Waits for your review before it is sent." : ""}` }] : []));
}
