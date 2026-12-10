import { LEAD_IGNORED } from "./lead-ignore.js";

/**
 * The leads the InMail cron may pick for one account. Its own function so the placeholder count can be tested: the
 * query once shipped with one `?` too many, MariaDB answered with a syntax error on every tick and no InMail went out.
 */

/** A lead in one of these statuses already got (or lost) its turn: no InMail. */
export const INMAIL_SKIP_STATUSES = [
    "accepted", "followup", "completed", "replied", "declined", "bounced", "unavailable", "withdrawn", "messaged",
];
/** Leads parked for InMail by an earlier step carry this inbox type. A parked lead that has since replied, accepted, was messaged, withdrawn and so on is
 * skipped too: the status check used to cover only the open-profile branch, so a parked lead got an InMail whatever happened after it was parked. */
export const INMAIL_INBOX_TYPE = "inmail_queued";

/**
 * @param scope optional campaign filter (lib/campaign-lead-scope.ts): only leads of the account's in-scope campaigns, so leads of a paused or
 *        deleted campaign cannot fill the 20 places. Its condition and values come after the base ones.
 */
export function buildInmailCandidateQuery(accountId: string, scope?: { sql: string; params: unknown[] }) {
    const marks = INMAIL_SKIP_STATUSES.map(() => "?").join(", ");
    return {
        sql: `SELECT id, profile_id, name, first_name, current_company, inbox_type, is_open_profile, inmail_sent_date, assigned_account_id, status, lead_sheet_id, campaign_id
         FROM leads
        WHERE assigned_account_id = ?
          AND inmail_sent_date IS NULL
          AND (status IS NULL OR status <> '${LEAD_IGNORED}')
          AND (
            (is_open_profile = 1 AND status NOT IN (${marks}))
            OR (inbox_type = ? AND (status IS NULL OR status NOT IN (${marks})))
          )${scope ? `\n          AND ${scope.sql}` : ""}
        ORDER BY created_at ASC, id ASC
        LIMIT 20`,
        params: [accountId, ...INMAIL_SKIP_STATUSES, INMAIL_INBOX_TYPE, ...INMAIL_SKIP_STATUSES, ...(scope?.params ?? [])],
    };
}
