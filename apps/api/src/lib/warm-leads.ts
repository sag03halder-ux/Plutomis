/**
 * Warm leads: people who recently said yes or answered. A lead is warm for WARM_WINDOW_DAYS after its most recent
 * positive sign (it accepted the invite, or it replied); every new reply starts the window again, and with no sign for
 * that long it cools down. The goal itself (reply / completed) is a separate thing.
 */
export const WARM_WINDOW_DAYS = 3;
/** Connected leads: they accepted at some point, whether or not they answered since. */
export const WARM_STATUSES = ["accepted", "sending_message", "sending_inmail", "messaged", "replied", "completed"];

const EPOCH = "1970-01-01";

export function warmCutoff(now: Date = new Date(), windowDays: number = WARM_WINDOW_DAYS): Date {
    return new Date(now.getTime() - windowDays * 86_400_000);
}

function asDate(raw: unknown): Date | null {
    if (!raw) return null;
    const d = raw instanceof Date ? raw : new Date(String(raw));
    return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The lead's most recent positive sign: the latest of when it accepted, when it last replied on LinkedIn
 * (response_date is rewritten on every reply) and when it last replied by email (only counted if there was a reply).
 * null when we know none of them.
 */
export function lastPositiveSign(lead: { accepted_date?: unknown; response_date?: unknown; last_email_at?: unknown; email_reply_count?: unknown }): Date | null {
    const signs = [asDate(lead.accepted_date), asDate(lead.response_date), Number(lead.email_reply_count) > 0 ? asDate(lead.last_email_at) : null].filter((d): d is Date => d !== null);
    return signs.length ? new Date(Math.max(...signs.map((d) => d.getTime()))) : null;
}

export interface WarmLeads {
    /** Connected and a positive sign within the window. */
    warm: number;
    /** Connected, but quiet for longer than the window (or we do not know when). */
    cooled: number;
    windowDays: number;
}

export function countWarmLeads(
    leads: Array<{ status?: unknown; accepted_date?: unknown; response_date?: unknown; last_email_at?: unknown; email_reply_count?: unknown }>,
    now: Date = new Date(),
): WarmLeads {
    const cutoff = warmCutoff(now);
    let warm = 0;
    let cooled = 0;
    for (const lead of leads) {
        if (!WARM_STATUSES.includes(String(lead.status ?? ""))) continue;
        const at = lastPositiveSign(lead);
        if (at && at >= cutoff) warm++;
        else cooled++;
    }
    return { warm, cooled, windowDays: WARM_WINDOW_DAYS };
}

/** The same count in SQL, for a lead scope that is too big to load: pass the scope's WHERE fragment and values. */
export function warmLeadsSql(scopeSql: string) {
    const marks = WARM_STATUSES.map(() => "?").join(", ");
    // GREATEST is NULL if any argument is NULL, so every part falls back to the epoch.
    const lastSign = `GREATEST(COALESCE(accepted_date, '${EPOCH}'), COALESCE(response_date, '${EPOCH}'), CASE WHEN email_reply_count > 0 THEN COALESCE(last_email_at, '${EPOCH}') ELSE '${EPOCH}' END)`;
    return {
        sql: `SELECT SUM(${lastSign} >= ?) AS warm, COUNT(*) AS total
                FROM leads WHERE workspace_id = ?${scopeSql} AND status IN (${marks})`,
        buildParams: (workspaceId: string, scopeParams: unknown[], now: Date = new Date()) => [warmCutoff(now), workspaceId, ...scopeParams, ...WARM_STATUSES],
    };
}
