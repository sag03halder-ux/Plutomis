import { aiStepsMissingGoal, type StepRef } from "./sop-follow-up.js";
/**
 * Checks on a campaign's configuration that the UI and the API share.
 */
function parseJson(value) {
    if (typeof value !== "string")
        return value;
    try {
        return JSON.parse(value);
    }
    catch {
        return null;
    }
}
/**
 * The Follow-up step can be switched on with no follow-up message written. Nothing is then ever sent:
 * every lead that accepts is parked at "follow_up_message" for good, and the campaign shows 0 messages
 * with no sign of why (a real customer lost 23 accepted leads that way).
 *
 * Returns a message to show the user, or null when the campaign is fine. Only an explicitly
 * enabled step counts; a campaign whose flow was never configured is left alone.
 */
export function followUpStepProblem(flowSettings, followUpMessages) {
    const steps = parseJson(flowSettings);
    const step = Array.isArray(steps) ? steps.find((s) => s && s.id === "follow_up") : null;
    if (!step || step.isActive !== true)
        return null;
    const messages = parseJson(followUpMessages);
    const hasMessage = Array.isArray(messages) && messages.some((m) => String(m?.message ?? m?.text ?? "").trim().length > 0);
    if (hasMessage)
        return null;
    return ("The Follow-up step is switched on but no follow-up message is written, so nobody would be messaged after accepting. " +
        "Write a message in Campaign Flow → Follow-up, or switch the step off.");
}

/**
 * Starting or resuming a campaign that has a follow-up written by AI with no Goal is refused (the Goal is mandatory, see sop-follow-up.ts).
 * `current` is the stored campaign row, `payload` the update that starts it: what the request sends wins over what is stored. Only the follow-ups
 * that can send count: the LinkedIn ones unless the Follow-up step is switched off, the email ones when email follow-ups are on.
 * Returns the steps that need a goal (empty = fine).
 */
export function aiGoalStartProblems(current: any, payload: any): StepRef[] {
    const pick = (...keys: string[]) => { for (const k of keys) if (payload?.[k] !== undefined) return payload[k]; return undefined; };
    const flow = parseJson(pick("flowSettings", "flow_settings") ?? current?.flow_settings);
    const followUp = Array.isArray(flow) ? flow.find((s) => s && s.id === "follow_up") : null;
    const linkedinOn = !(followUp && followUp.isActive === false);
    const emailOn = !!(pick("enableEmail", "enable_email") ?? current?.enable_email);
    return aiStepsMissingGoal(
        linkedinOn ? (pick("followUpMessages", "follow_up_messages") ?? current?.follow_up_messages) : null,
        emailOn ? (pick("emailFollowUpMessages", "email_follow_up_messages") ?? current?.email_follow_up_messages) : null,
    );
}

const DAY_LABELS: Record<string, string> = {
    sunday: "Sunday", monday: "Monday", tuesday: "Tuesday", wednesday: "Wednesday", thursday: "Thursday", friday: "Friday", saturday: "Saturday",
};

/**
 * A schedule that can never send: no day switched on, or an active day whose end is not after its start. Same rule as the Schedule tab
 * (sitev2 lib/campaign-validation.ts). Null or absent hours are not a problem here (the server treats them as always on).
 */
export function workingHoursProblem(raw: unknown): string | null {
    const hours = parseJson(raw);
    if (!hours || typeof hours !== "object") return null;
    const active = Object.entries(hours as Record<string, any>).filter(([, d]) => d && d.active === true);
    if (active.length === 0) return "No day is switched on in the Schedule tab, so the campaign would never send. Turn on at least one day.";
    for (const [day, d] of active) {
        if (String(d.to) <= String(d.from)) return `${DAY_LABELS[day] ?? day}: the end time must be after the start time.`;
    }
    return null;
}
