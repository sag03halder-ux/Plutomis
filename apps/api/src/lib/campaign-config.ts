/**
 * The one validator for the settings of a campaign that have a range or a shape the UI controls already enforce: name length, the daily
 * limit (limits registry), the follow-up messages (days, hours, count, text length), the working hours (a day that is on needs an end after its
 * start, at least one day on) and the time zone. CampaignService runs it on every create and update, so the Campaigns API (the UI) and Pluto
 * hit exactly the same rules and the same 400 with `violations[]`. Only fields that are present are checked; unknown fields are ignored.
 */
import { LIMITS, limitMessage } from "@plutomis/shared-constants";
import { workingHoursProblem } from "./campaign-validation.js";
import { TIMEZONE_MAP } from "./working-hours.js";
import { AI_GOAL_MAX, AI_GOAL_REQUIRED_CODE, SOP_DOC_IDS_MAX, goalProblem } from "./sop-follow-up.js";
import type { Violation } from "./limits-zod.js";

// Creating uses the Create campaign modal limit (50). Renaming uses the campaign header limit (255), so a person can still rename or save a
// campaign whose name is longer than 50 characters, exactly as before.
export const CAMPAIGN_NAME_MAX = 50;
export const CAMPAIGN_NAME_UPDATE_MAX = 255;
export const FOLLOW_UP_MAX_MESSAGES = 10;
export const FOLLOW_UP_MAX_DELAY_DAYS = 365;
export const FOLLOW_UP_TEXT_MAX = 8000;
export const CONNECTION_NOTE_STORE_MAX = 2000;

export class CampaignValidationError extends Error {
    status = 400;
    code = "invalid_request";
    violations: Violation[];
    constructor(violations: Violation[]) {
        super(violations.map((v) => v.message).join("; "));
        this.name = "CampaignValidationError";
        this.violations = violations;
    }
}

const pick = (p: any, ...keys: string[]) => {
    for (const k of keys) if (p?.[k] !== undefined) return p[k];
    return undefined;
};
const parseMaybe = (v: unknown) => {
    if (typeof v !== "string") return v;
    try {
        return JSON.parse(v);
    } catch {
        return undefined;
    }
};

/** "Pluto follow-ups" settings of a follow-up step (LinkedIn or email, migrations 103 and 104). */
function aiStepProblems(m: any, at: string, text: unknown, bad: (field: string, message: string, extra?: Partial<Violation>) => void, goalExempt = false) {
    if (m?.mode !== undefined && m.mode !== null && m.mode !== "template" && m.mode !== "ai_sop") bad(`${at}.mode`, 'mode must be "template" or "ai_sop"');
    if (m?.mode === "ai_sop" && !(typeof text === "string" && text.trim())) bad(`${at}.message`, "A follow-up written by AI needs your own text as the fallback, for when the AI cannot write a safe message");
    // the Goal is mandatory for a step written by AI (a fixed-template step has none)
    const noGoal = goalExempt ? null : goalProblem(m);
    if (noGoal) bad(`${at}.ai_goal`, noGoal, { code: AI_GOAL_REQUIRED_CODE });
    else if (m?.ai_goal !== undefined && m.ai_goal !== null && (typeof m.ai_goal !== "string" || m.ai_goal.length > AI_GOAL_MAX)) bad(`${at}.ai_goal`, `ai_goal can be at most ${AI_GOAL_MAX} characters`);
    if (m?.sop_doc_ids !== undefined && m.sop_doc_ids !== null && (!Array.isArray(m.sop_doc_ids) || m.sop_doc_ids.length > SOP_DOC_IDS_MAX || m.sop_doc_ids.some((x: unknown) => typeof x !== "string" || !x || x.length > 64))) bad(`${at}.sop_doc_ids`, `sop_doc_ids is a list of at most ${SOP_DOC_IDS_MAX} doc ids`);
    if (m?.review_before_send !== undefined && m.review_before_send !== null && typeof m.review_before_send !== "boolean") bad(`${at}.review_before_send`, "review_before_send must be true or false");
    if (m?.review_before_send === true && m?.mode !== "ai_sop") bad(`${at}.review_before_send`, 'review_before_send only applies to a step with mode "ai_sop"');
}

export type GoalExempt = { linkedin?: number[]; email?: number[] };
/** `goalExempt`: indexes of follow-up steps that are stored as an AI step without a goal and are sent back unchanged (see unchangedGoallessSteps). */
export function validateCampaignPayload(payload: any, opts: { creating?: boolean; goalExempt?: GoalExempt } = {}): Violation[] {
    const out: Violation[] = [];
    const bad = (field: string, message: string, extra: Partial<Violation> = {}) => out.push({ field, message, ...extra });
    if (!payload || typeof payload !== "object") return out;

    if (payload.name !== undefined) {
        const name = String(payload.name).trim();
        if (!name) bad("name", "name is required");
        else {
            const max = opts.creating ? CAMPAIGN_NAME_MAX : CAMPAIGN_NAME_UPDATE_MAX;
            if (name.length > max) bad("name", `name can be at most ${max} characters`);
        }
    } else if (opts.creating) bad("name", "name is required");

    const daily = pick(payload, "dailyLimit", "daily_limit");
    if (daily !== undefined && daily !== null) {
        const spec = LIMITS["campaign.daily_limit"];
        if (typeof daily !== "number" || !Number.isInteger(daily) || daily < spec.min || daily > spec.max) {
            bad("daily_limit", `daily_limit ${limitMessage("campaign.daily_limit")}`, { key: "campaign.daily_limit", min: spec.min, max: spec.max });
        }
    }

    const note = pick(payload, "messageTemplate", "message_template");
    if (typeof note === "string" && note.length > CONNECTION_NOTE_STORE_MAX) bad("message_template", `message_template can be at most ${CONNECTION_NOTE_STORE_MAX} characters`);

    const fu = pick(payload, "followUpMessages", "follow_up_messages");
    if (fu !== undefined && fu !== null) {
        const list = parseMaybe(fu);
        if (!Array.isArray(list)) bad("follow_up_messages", "follow_up_messages must be a list");
        else {
            if (list.length > FOLLOW_UP_MAX_MESSAGES) bad("follow_up_messages", `a campaign can have at most ${FOLLOW_UP_MAX_MESSAGES} follow-up messages`);
            list.slice(0, FOLLOW_UP_MAX_MESSAGES).forEach((m: any, i: number) => {
                const at = `follow_up_messages.${i}`;
                const text = m?.message ?? m?.text ?? m?.body ?? "";
                if (typeof text !== "string") bad(`${at}.message`, "the message must be text");
                else if (text.length > FOLLOW_UP_TEXT_MAX) bad(`${at}.message`, `the message can be at most ${FOLLOW_UP_TEXT_MAX} characters`);
                aiStepProblems(m, at, text, bad, !!opts.goalExempt?.linkedin?.includes(i));
                const delay = m?.delay ?? m?.delayDays;
                if (delay !== undefined && (!Number.isInteger(Number(delay)) || Number(delay) < 0 || Number(delay) > FOLLOW_UP_MAX_DELAY_DAYS)) bad(`${at}.delay`, `the delay is a whole number of days from 0 to ${FOLLOW_UP_MAX_DELAY_DAYS}`);
                const hours = m?.delay_hours;
                if (hours !== undefined && hours !== null && (!Number.isInteger(Number(hours)) || Number(hours) < 0 || Number(hours) > 23)) bad(`${at}.delay_hours`, "the delay hours are a whole number from 0 to 23");
            });
        }
    }

    const efu = pick(payload, "emailFollowUpMessages", "email_follow_up_messages");
    if (efu !== undefined && efu !== null) {
        const list = parseMaybe(efu);
        if (Array.isArray(list)) {
            list.slice(0, FOLLOW_UP_MAX_MESSAGES).forEach((m: any, i: number) => {
                const at = `email_follow_up_messages.${i}`;
                aiStepProblems(m, at, m?.message ?? m?.body ?? "", bad, !!opts.goalExempt?.email?.includes(i));
            });
        }
    }

    const wh = pick(payload, "workingHours", "working_hours");
    if (wh !== undefined && wh !== null) {
        const hours = parseMaybe(wh);
        if (hours === undefined || typeof hours !== "object" || Array.isArray(hours)) bad("working_hours", "working_hours must be an object with one entry per day");
        else {
            const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
            const time = /^([01]\d|2[0-3]):[0-5]\d$/;
            for (const [day, d] of Object.entries(hours as Record<string, any>)) {
                if (!days.includes(day)) bad(`working_hours.${day}`, `${day} is not a day of the week`);
                else if (d && typeof d === "object" && d.active === true && (!time.test(String(d.from)) || !time.test(String(d.to)))) bad(`working_hours.${day}`, `${day}: times look like 09:00`);
            }
            if (out.every((v) => !v.field.startsWith("working_hours"))) {
                const problem = workingHoursProblem(hours);
                if (problem) bad("working_hours", problem);
            }
        }
    }

    const tz = pick(payload, "scheduleTimezone", "schedule_timezone");
    if (typeof tz === "string" && tz && tz !== "UTC" && !(tz in TIMEZONE_MAP)) bad("schedule_timezone", `schedule_timezone must be one of the zones the Schedule tab offers, for example UTC+01:00`);
    return out;
}

/** Throws CampaignValidationError (a 400 with violations[]) when the payload breaks a rule. */
export function assertCampaignPayload(payload: any, opts: { creating?: boolean; goalExempt?: GoalExempt } = {}): void {
    const v = validateCampaignPayload(payload, opts);
    if (v.length > 0) throw new CampaignValidationError(v);
}
