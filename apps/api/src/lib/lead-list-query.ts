/**
 * SQL for GET /api/v1/leads: scope, status filter, search, sort and paging.
 * Pure (no I/O) so it can be tested without a database. Every value that comes
 * from the request goes through a placeholder; the only interpolated SQL is built
 * from fixed constants (column names, the status ranking).
 */
import { LEAD_STATUS_PROGRESSION } from "@plutomis/shared-constants";
import { LEAD_IGNORED } from "./lead-ignore.js";
const MAX_STATUSES = 25;
const MAX_SEARCH_LENGTH = 100;
/** Most advanced stage first. Unknown statuses rank 0 (between the active and the dead ones). */
// "ignored" sorts with the dead statuses, just above archived/bounced/cancelled.
const PROGRESSION_CASE = `CASE l.status ${Object.entries({ ...LEAD_STATUS_PROGRESSION, [LEAD_IGNORED]: -45 })
    .map(([status, rank]) => `WHEN '${status.replace(/[^a-z_]/g, "")}' THEN ${Number(rank)}`)
    .join(" ")} ELSE 0 END`;
/** Sort keys the Audience tab offers; the legacy keys ("-$createdAt", "name", ...) keep working. */
export const LEAD_SORTS = ["progression", "score", "name", "recent"];
export function resolveLeadOrder(orderBy) {
    const raw = String(orderBy || "-$createdAt");
    switch (raw) {
        case "progression":
            return `ORDER BY ${PROGRESSION_CASE} DESC, l.updated_at DESC, l.id ASC`;
        case "score":
            // unscored leads last, then best score first
            return "ORDER BY (ls.total_score IS NULL) ASC, ls.total_score DESC, l.updated_at DESC, l.id ASC";
        case "recent":
            return "ORDER BY l.updated_at DESC, l.id ASC";
    }
    const descOrder = raw.startsWith("-");
    const field = raw.replace(/^-/, "").replace(/^\$/, "");
    let column;
    switch (field) {
        case "updatedAt":
        case "updated_at":
            column = "l.updated_at";
            break;
        case "name":
            column = "l.name";
            break;
        case "status":
            column = "l.status";
            break;
        case "createdAt":
        case "created_at":
        default:
            column = "l.created_at";
    }
    // l.id last: without a unique tie-breaker, LIMIT/OFFSET paging can repeat or skip leads.
    return `ORDER BY ${column} ${descOrder ? "DESC" : "ASC"}, l.id ASC`;
}
function parseStatuses(value) {
    if (!value)
        return [];
    return String(value)
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s && s !== "all" && /^[a-z_]{1,50}$/.test(s))
        .slice(0, MAX_STATUSES);
}
/** Escape LIKE wildcards so a search for "100%" or "a_b" matches literally. */
function likePattern(term) {
    return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
/**
 * Columns a LIST needs. `SELECT l.*` also pulled each lead's full experience / skills / education / flow state (about
 * 4.7 KB a row on average, up to 6.7 KB in the Lead Tracker), so a page of 50 leads was 200-330 KB of JSON that no list
 * shows; the lead drawer fetches the full record when one is opened. Asked for with `view=list`.
 */
export const LEAD_LIST_COLUMNS = [
    "id", "workspace_id", "campaign_id", "lead_sheet_id", "profile_id", "name", "first_name", "last_name", "profile_url",
    "profile_picture_url", "location", "headline", "occupation", "current_company", "time_at_current_company",
    "shared_connections_count", "email", "industry", "status", "connection_status", "process_step", "scheduled_for",
    "is_open_profile", "profile_viewed_date", "sent_date", "response_date", "accepted_date", "last_follow_up_date",
    "sent_follow_up_indexes", "inmail_sent_date", "chat_id", "notes", "error_message", "assigned_account_id", "inbox_type",
    "priority_tier", "last_engagement_at", "engagement_count", "open_count", "reply_count", "email_reply_count",
    "has_connection_note", "skill_endorsed", "post_reacted", "created_at", "updated_at",
    // what a Daily ICP leads row shows without opening it (the technologies and evidence JSON stay in the full record)
    "company_headcount", "company_revenue_label", "signal_summary", "intent_level", "daily_batch_date",
].map((c) => `l.${c}`).join(", ");
/**
 * The status filter and the search, shared by the list and by "act on everything that matches" (bulk actions), so
 * both always mean the same set of leads. Columns carry the `l.` alias.
 */
export function buildLeadFilters(q) {
    const filters = [];
    const filterParams = [];
    const statuses = parseStatuses(q.status);
    if (statuses.length === 1) {
        filters.push("l.status = ?");
        filterParams.push(statuses[0]);
    }
    else if (statuses.length > 1) {
        filters.push(`l.status IN (${statuses.map(() => "?").join(",")})`);
        filterParams.push(...statuses);
    }
    const term = String(q.q ?? "").trim().slice(0, MAX_SEARCH_LENGTH);
    if (term) {
        const like = likePattern(term);
        filters.push("(l.name LIKE ? OR l.headline LIKE ? OR l.current_company LIKE ?)");
        filterParams.push(like, like, like);
    }
    return { filters, filterParams };
}
export function buildLeadListQuery(q, workspaceId) {
    const scope = [];
    const scopeParams = [];
    if (workspaceId) {
        scope.push("l.workspace_id = ?");
        scopeParams.push(workspaceId);
    }
    if (q.lead_sheet_id) {
        scope.push("l.lead_sheet_id = ?");
        scopeParams.push(q.lead_sheet_id);
    }
    if (q.campaign_id) {
        scope.push("l.campaign_id = ?");
        scopeParams.push(q.campaign_id);
    }
    if (q.profile_id) {
        scope.push("l.profile_id = ?");
        scopeParams.push(q.profile_id);
    }
    const { filters, filterParams } = buildLeadFilters(q);
    const where = (parts) => (parts.length ? `WHERE ${parts.join(" AND ")}` : "");
    const limit = Math.min(Math.max(parseInt(q.limit || "25", 10) || 25, 1), 1000);
    const offset = Math.max(parseInt(q.offset || "0", 10) || 0, 0);
    return {
        // the rows (with the lead's score joined: lead_scores has one row per lead)
        listSql: `SELECT ${q.view === "list" ? LEAD_LIST_COLUMNS : "l.*"}, ls.total_score AS total_score, ls.score_grade AS score_grade
      FROM leads l LEFT JOIN lead_scores ls ON ls.lead_id = l.id
      ${where([...scope, ...filters])} ${resolveLeadOrder(q.orderBy)} LIMIT ? OFFSET ?`,
        listParams: [...scopeParams, ...filterParams, limit, offset],
        // how many match the filters (drives the pager)
        countSql: `SELECT COUNT(*) AS count FROM leads l ${where([...scope, ...filters])}`,
        countParams: [...scopeParams, ...filterParams],
        // leads per status in the scope, ignoring the status filter and the search (drives the filter chips)
        statusCountsSql: `SELECT l.status AS status, COUNT(*) AS n FROM leads l ${where(scope)} GROUP BY l.status`,
        statusCountsParams: [...scopeParams],
        limit,
        offset,
    };
}
