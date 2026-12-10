/**
 * The pure parts of the Today "Needs you" list: what an item looks like, the order they appear in, and the rules that
 * decide whether an active campaign can send. No database access here, so every rule can be tested on its own.
 */
import { followUpStepProblem } from "../../lib/campaign-validation.js";

export type AttentionKind =
    | "connection_problem"
    | "campaign_cannot_send"
    | "handoffs_open"
    | "replies_waiting"
    | "drafts_pending"
    | "bookings_attention"
    | "bookings_outcome"
    | "campaign_stalled"
    | "brain_check_high"
    | "copilot_alert"
    | "playbook_actions_waiting"
    | "learning_proposals";

export type AttentionSeverity = "danger" | "warning" | "info";

export interface AttentionItem {
    /** Stable per thing, for React keys and for dismissing later: "connection:<account id>", "drafts". */
    id: string;
    kind: AttentionKind;
    severity: AttentionSeverity;
    /** One sentence, plain words. */
    title: string;
    /** Why, or what happens if it waits. May be empty. */
    detail: string;
    /** How many things the item stands for (drafts, replies, meetings); 1 for a single account or campaign. */
    count: number;
    /** The oldest or newest moment that makes it urgent, ISO, or null. */
    at: string | null;
    action: { label: string; href: string };
}

/** Lower comes first. Broken things that stop sending, then people waiting on a human, then housekeeping. */
export const KIND_PRIORITY: Record<AttentionKind, number> = {
    connection_problem: 10,
    campaign_cannot_send: 20,
    handoffs_open: 30,
    replies_waiting: 40,
    drafts_pending: 50,
    bookings_attention: 60,
    bookings_outcome: 70,
    campaign_stalled: 80,
    brain_check_high: 85,
    copilot_alert: 86,
    playbook_actions_waiting: 55,
    learning_proposals: 90,
};

const SEVERITY_RANK: Record<AttentionSeverity, number> = { danger: 0, warning: 1, info: 2 };

/** Severity first, then the kind's priority, then the oldest moment first (waiting longest), then the id so the order is stable. */
export function rankAttention(items: AttentionItem[]): AttentionItem[] {
    return [...items].sort((a, b) => {
        if (SEVERITY_RANK[a.severity] !== SEVERITY_RANK[b.severity]) return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
        if (KIND_PRIORITY[a.kind] !== KIND_PRIORITY[b.kind]) return KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
        const at = a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : a.at ? -1 : b.at ? 1 : 0;
        if (at !== 0 && !Number.isNaN(at)) return at;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

/** "1 meeting needs attention", "3 meetings need attention". */
export const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function parseJson(value: unknown): unknown {
    let v = value;
    for (let i = 0; i < 3 && typeof v === "string"; i++) {
        try {
            v = JSON.parse(v);
        } catch {
            return null;
        }
    }
    return v;
}

/** The ids of the LinkedIn accounts a campaign sends from: the list column, else the single legacy column. */
export function campaignAccountIds(row: { linkedin_account_ids?: unknown; linkedin_account_id?: unknown }): string[] {
    const list = parseJson(row.linkedin_account_ids);
    const ids = Array.isArray(list) ? list.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
    if (ids.length > 0) return ids;
    return typeof row.linkedin_account_id === "string" && row.linkedin_account_id ? [row.linkedin_account_id] : [];
}

const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/**
 * True only when a schedule exists and every weekday in it is switched off, which means the campaign can never send.
 * No schedule at all means "always", exactly as the sender treats it (lib/working-hours.ts).
 */
export function hasNoActiveDay(workingHours: unknown): boolean {
    const wh = parseJson(workingHours);
    if (!wh || typeof wh !== "object" || Array.isArray(wh)) return false;
    const entries = DAYS.filter((d) => (wh as Record<string, unknown>)[d] !== undefined);
    if (entries.length === 0) return false;
    return entries.every((d) => !(wh as Record<string, any>)[d]?.active);
}

export type SendProblemCode = "no_account" | "account_not_active" | "follow_up_empty" | "no_working_day";

export interface SendProblem {
    code: SendProblemCode;
    /** Plain sentence for the user. */
    text: string;
}

export interface AccountStatus {
    id: string;
    status: string | null;
}

/**
 * Why an ACTIVE campaign cannot send, from its own configuration. Mirrors the start guards of the campaign routes
 * (follow-up step without a message) and adds the account and schedule checks the sender enforces.
 */
export function campaignSendProblems(
    campaign: { linkedin_account_ids?: unknown; linkedin_account_id?: unknown; flow_settings?: unknown; follow_up_messages?: unknown; working_hours?: unknown },
    accounts: Map<string, AccountStatus>,
): SendProblem[] {
    const problems: SendProblem[] = [];
    const ids = campaignAccountIds(campaign);
    if (ids.length === 0) {
        problems.push({ code: "no_account", text: "No LinkedIn account is selected for this campaign." });
    } else {
        // A deleted account (not found) counts as not active: nothing can send through it.
        const usable = ids.filter((id) => accounts.get(id)?.status === "active");
        if (usable.length === 0) problems.push({ code: "account_not_active", text: ids.length === 1 ? "Its LinkedIn account is not connected." : "None of its LinkedIn accounts are connected." });
    }
    if (followUpStepProblem(campaign.flow_settings, campaign.follow_up_messages)) {
        problems.push({ code: "follow_up_empty", text: "The follow-up step is on but no follow-up message is written." });
    }
    if (hasNoActiveDay(campaign.working_hours)) {
        problems.push({ code: "no_working_day", text: "Every day is switched off in its working hours." });
    }
    return problems;
}
