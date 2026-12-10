/**
 * GET /api/v1/dashboard/capacity: what each LinkedIn account has sent today against its daily budget.
 *
 * The budget is the one the senders enforce (`effectiveDaily`: the weekly limit read through the registry, divided by 7), and
 * "today" is the same UTC day the counters use (`daily_metrics[YYYY-MM-DD]`), so the bar here and the cron's decision cannot
 * disagree. Counts reset at 00:00 UTC; the response says when. Every account of the verified workspace, nothing else.
 */
import { query } from "@plutomis/db";
import { effectiveDaily, getDailyMetric, todayUtc } from "../../lib/daily-metrics.js";

export interface CapacityChannel {
    key: "invites" | "messages" | "inmails";
    label: string;
    sent: number;
    /** The daily budget. */
    limit: number;
}

export interface CapacityAccount {
    id: string;
    name: string;
    status: string;
    picture_url: string | null;
    /** True when the account can send at all right now (status active). */
    sending: boolean;
    channels: CapacityChannel[];
}

export interface CapacityResult {
    generated_at: string;
    /** The UTC day the counts belong to. */
    day: string;
    /** The next 00:00 UTC, when every count starts again. */
    resets_at: string;
    accounts: CapacityAccount[];
}

const MAX_ACCOUNTS = 50;

/** The next UTC midnight after `now`. */
export function nextUtcMidnight(now: number): string {
    const d = new Date(now);
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

/** One account's channels. InMails show only when the account has sent one today (most accounts never use them). */
export function capacityChannels(account: any): CapacityChannel[] {
    const channels: CapacityChannel[] = [
        { key: "invites", label: "Invites", sent: getDailyMetric(account.daily_metrics, "connections_sent"), limit: effectiveDaily(account, "connection") },
        { key: "messages", label: "Messages", sent: getDailyMetric(account.daily_metrics, "messages_sent"), limit: effectiveDaily(account, "message") },
    ];
    const inmails = getDailyMetric(account.daily_metrics, "inmails_sent");
    if (inmails > 0) channels.push({ key: "inmails", label: "InMails", sent: inmails, limit: effectiveDaily(account, "inmail") });
    return channels;
}

export async function getCapacity(workspaceId: string, now = Date.now()): Promise<CapacityResult> {
    const rows = (await query(
        `SELECT id, account_name, status, profile_picture_url, daily_metrics, weekly_connection_limit, weekly_message_limit, weekly_inmail_limit
         FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ?) ORDER BY account_name LIMIT ${MAX_ACCOUNTS}`,
        [workspaceId],
    )) as any[];
    return {
        generated_at: new Date(now).toISOString(),
        day: todayUtc() as string,
        resets_at: nextUtcMidnight(now),
        accounts: rows.map((a) => ({
            id: a.id,
            name: a.account_name,
            status: a.status ?? "active",
            picture_url: a.profile_picture_url || null,
            sending: (a.status ?? "active") === "active",
            channels: capacityChannels(a),
        })),
    };
}
