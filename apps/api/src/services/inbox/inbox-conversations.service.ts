/**
 * The unified inbox (docs/agentic/design/inbox-redesign.md, sections 2, 5 and 12): one list over the LinkedIn chats (leads with a chat)
 * and the email threads, with the caller's state (read, archive, snooze, pin), the workspace's assignment, a server stored preview of the
 * last message, the bot's draft and intent, and counts per view.
 *
 * Where each fact comes from (nothing new is classified or fetched per row):
 *   LinkedIn row   leads (chat_id) + inbox_conversation_preview (last message, written by the chat webhook and the send paths)
 *                  + inbox_conversation_state (the caller's marks, assigned_to on the '*' row) + pending bot_drafts + the latest bot_turns.intent
 *   Email row      email_threads (+ the caller's email_thread_user_state, the thread's assignee) restricted to the mailboxes the caller may open
 * The two sources are merged in SQL (one UNION in a derived table) so ordering, cursor pagination and counts agree. State changes for an
 * email thread go through the existing email services (one truth for the Email features); LinkedIn state is stored here.
 *
 * Collations: the new tables are utf8mb4_unicode_ci and the inbox never joins `workspaces`. Joins from a new column to a leads column carry an
 * explicit COLLATE so a database whose leads table differs still answers (see migration 91).
 */
import { execute, query, queryOne } from "@plutomis/db";
import { z } from "zod";
import { MAX_SNOOZE_DAYS, parseWhen } from "../../lib/email-inbox.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { memberRefs } from "../tasks.service.js";
import { publish } from "../realtime.service.js";
import { ACCOUNT_JOIN, EmailInboxError, forbidden, invalid, notFound, visibleSql, visibleThreadIds, type EmailCtx } from "./email/access.js";
import { assignThread, markThreads, type MarkAction } from "./email/threads.service.js";

export type InboxCtx = EmailCtx;

export const VIEWS = ["needs_reply", "bot_drafts", "waiting", "snoozed", "done", "all"] as const;
export type InboxView = (typeof VIEWS)[number];
export const CHANNELS = ["all", "linkedin", "email"] as const;
export const PAGE_SIZE = 50;
export const MAX_BULK = 200;
export const BASELINE_KEY = "__baseline__";
/** a reply older than (first use of the unified inbox minus this) is not shown as unread just because the server has no read mark yet */
export const BASELINE_LOOKBACK_MS = 3 * 86400_000;

// ------------------------------------------------------------------------------------------------------------------ pure helpers

export type IntentLabel = "wants_meeting" | "question" | "interested" | "not_now" | "not_interested" | "out_of_office" | "referral";

const INTENT_MAP: Record<string, { label: IntentLabel; reason: string }> = {
    meeting: { label: "wants_meeting", reason: "The bot read this reply as a request to meet" },
    question: { label: "question", reason: "The bot read this reply as a question for you" },
    price: { label: "question", reason: "They asked about price" },
    human_request: { label: "question", reason: "They asked to talk to a person" },
    is_ai: { label: "question", reason: "They asked whether this is an automated message" },
    interest: { label: "interested", reason: "The bot read this reply as interest" },
    objection: { label: "not_now", reason: "The bot read this reply as an objection or bad timing" },
    not_interested: { label: "not_interested", reason: "The bot read this reply as a no" },
    stop: { label: "not_interested", reason: "They asked to stop" },
    complaint: { label: "not_interested", reason: "They complained" },
    abuse: { label: "not_interested", reason: "The reply was abusive" },
    auto_reply: { label: "out_of_office", reason: "This looks like an automatic reply" },
};

/** The bot's intent (bot_turns.intent) as the inbox label; null when the bot has no label for it (ack, media, legal, other, injection). */
export function intentFor(raw: string | null | undefined): { label: IntentLabel; reason: string } | null {
    return raw ? INTENT_MAP[String(raw)] ?? null : null;
}

/** intents that put a conversation at the top of Needs reply (meeting intent or a question to us) */
export const TOP_INTENTS = ["meeting", "question", "price", "human_request", "is_ai"];

export type ConversationKey = { kind: "li"; ref: string } | { kind: "em"; ref: string };

export function parseKey(key: string): ConversationKey | null {
    if (typeof key !== "string" || key.length > 190) return null;
    const m = /^(li|em):(.+)$/.exec(key);
    if (!m) return null;
    if (m[1] === "em" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(m[2])) return null;
    return { kind: m[1] as "li" | "em", ref: m[2] };
}

type Cursor = { p: number; at: string; k: string };

export function encodeCursor(c: Cursor): string {
    return Buffer.from(JSON.stringify(c)).toString("base64url");
}
export function decodeCursor(raw: string | undefined): Cursor | null {
    if (!raw) return null;
    try {
        const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
        if (typeof v?.k === "string" && typeof v?.at === "string" && !Number.isNaN(new Date(v.at).getTime()) && Number.isFinite(Number(v.p))) return { p: Number(v.p), at: v.at, k: v.k };
    } catch {
        /* fall through */
    }
    throw invalid("cursor", "The cursor is not valid");
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);
const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
const parseJson = <T>(s: unknown, fallback: T): T => {
    try {
        return s ? (JSON.parse(String(s)) as T) : fallback;
    } catch {
        return fallback;
    }
};

// ------------------------------------------------------------------------------------------------------------------ query schema

export const listQuery = z
    .object({
        view: z.enum(VIEWS).default("needs_reply"),
        channel: z.enum(CHANNELS).default("all"),
        campaign_id: z.string().uuid().optional(),
        account_id: z.string().min(1).max(100).optional(),
        assigned: z.literal("me").optional(),
        hot: z.enum(["1", "true"]).optional(),
        q: z.string().max(200).optional(),
        cursor: z.string().max(600).optional(),
        limit: z.coerce.number().int().min(1).max(PAGE_SIZE).default(PAGE_SIZE),
    })
    .strict();
export type ListQuery = z.infer<typeof listQuery>;

// ------------------------------------------------------------------------------------------------------------------ the merged list

/** The caller's first-use time minus the look-back, created on the first call. Replies older than this are treated as already seen. */
export async function getBaseline(ctx: InboxCtx): Promise<Date> {
    const row = (await queryOne(`SELECT read_at FROM inbox_conversation_state WHERE workspace_id = ? AND user_id = ? AND conversation_key = ? LIMIT 1`, [ctx.workspaceId, ctx.userId, BASELINE_KEY])) as any;
    if (row?.read_at) return new Date(row.read_at);
    const at = new Date(Date.now() - BASELINE_LOOKBACK_MS);
    await execute(`INSERT IGNORE INTO inbox_conversation_state (workspace_id, user_id, conversation_key, read_at) VALUES (?, ?, ?, ?)`, [ctx.workspaceId, ctx.userId, BASELINE_KEY, at]);
    return at;
}

/** LinkedIn chats as rows of the merged list. Params, in order: see the array in `mergedSql`. */
function linkedinSql(): string {
    const key = `CONCAT('li:', l.chat_id) COLLATE utf8mb4_unicode_ci`;
    return `
    SELECT r2.ckey, 'linkedin' AS channel, r2.lead_id, NULL AS thread_id, r2.campaign_id, r2.account_id, r2.hot, r2.q1, r2.q2, r2.q3,
           r2.last_at, r2.last_from, IF(r2.last_from = 'them', r2.last_at, NULL) AS last_in_at,
           r2.read_at, r2.force_unread, r2.archived_at, r2.snoozed_until, r2.assigned_to, r2.pinned, r2.draft_id,
           CASE WHEN r2.last_from = 'them' THEN (SELECT bt.intent FROM bot_turns bt WHERE bt.workspace_id = ? AND bt.lead_id = r2.lead_id AND bt.intent IS NOT NULL
                  AND bt.created_at >= DATE_SUB(r2.last_at, INTERVAL 2 SECOND) ORDER BY bt.created_at DESC LIMIT 1) END AS intent_raw,
           (COALESCE(r2.force_unread, 0) = 1 OR (r2.last_from = 'them' AND ((r2.read_at IS NULL AND r2.last_at > ?) OR r2.read_at < r2.last_at))) AS unread,
           NULL AS e_subject, NULL AS e_snippet, NULL AS e_participants, NULL AS e_account_name, NULL AS e_account_addr, NULL AS e_count
      FROM (
        SELECT r.*,
               COALESCE(r.p_at, r.response_date, r.last_follow_up_date, r.sent_date, r.l_updated) AS last_at,
               CASE WHEN r.p_from IS NOT NULL THEN r.p_from
                    WHEN r.response_date IS NOT NULL AND (r.last_follow_up_date IS NULL OR r.response_date >= r.last_follow_up_date) THEN 'them' ELSE 'us' END AS last_from
          FROM (
            SELECT ${key} AS ckey, l.id AS lead_id, l.campaign_id AS campaign_id, l.assigned_account_id AS account_id, (l.priority_tier = 'high') AS hot,
                   l.name AS q1, l.current_company AS q2, p.last_text AS q3, p.last_at AS p_at, p.last_from AS p_from,
                   l.response_date, l.last_follow_up_date, l.sent_date, l.updated_at AS l_updated,
                   s.read_at, s.force_unread, s.archived_at, s.snoozed_until, sh.assigned_to AS assigned_to, COALESCE(s.pinned, 0) AS pinned, d.draft_id
              FROM leads l
              LEFT JOIN inbox_conversation_preview p ON p.workspace_id = ? AND p.conversation_key = ${key}
              LEFT JOIN inbox_conversation_state s ON s.workspace_id = ? AND s.user_id = ? AND s.conversation_key = ${key}
              LEFT JOIN inbox_conversation_state sh ON sh.workspace_id = ? AND sh.user_id = '*' AND sh.conversation_key = ${key}
              LEFT JOIN (SELECT lead_id, SUBSTRING_INDEX(GROUP_CONCAT(id ORDER BY created_at DESC SEPARATOR ','), ',', 1) AS draft_id
                           FROM bot_drafts WHERE workspace_id = ? AND status = 'pending' GROUP BY lead_id) d ON d.lead_id COLLATE utf8mb4_unicode_ci = l.id COLLATE utf8mb4_unicode_ci
             WHERE l.workspace_id = ? AND l.chat_id IS NOT NULL AND l.chat_id <> ''
          ) r
      ) r2`;
}

function emailSql(vis: string): string {
    const key = `CONCAT('em:', t.id) COLLATE utf8mb4_unicode_ci`;
    return `
    SELECT CONCAT('em:', t.id) COLLATE utf8mb4_unicode_ci AS ckey, 'email' AS channel, t.lead_id AS lead_id, t.id AS thread_id, ld.campaign_id AS campaign_id, t.email_account_id AS account_id,
           (ld.priority_tier = 'high') AS hot, COALESCE(ld.name, '') AS q1, t.subject AS q2, t.snippet AS q3,
           t.last_message_at AS last_at,
           IF(t.last_inbound_at IS NOT NULL AND (t.last_outbound_at IS NULL OR t.last_inbound_at > t.last_outbound_at), 'them', 'us') AS last_from,
           t.last_inbound_at AS last_in_at,
           es.read_at, es.force_unread, es.archived_at, es.snoozed_until, t.assignee_user_id AS assigned_to, COALESCE(ps.pinned, 0) AS pinned, NULL AS draft_id, NULL AS intent_raw,
           (COALESCE(es.force_unread, 0) = 1 OR (t.last_inbound_at IS NOT NULL AND (es.read_at IS NULL OR es.read_at < t.last_inbound_at))) AS unread,
           t.subject AS e_subject, t.snippet AS e_snippet, t.participants_json AS e_participants, ea.name AS e_account_name, ea.email_address AS e_account_addr, t.message_count AS e_count
      FROM email_threads t ${ACCOUNT_JOIN}
      LEFT JOIN email_thread_user_state es ON es.workspace_id = t.workspace_id AND es.thread_id = t.id AND es.user_id = ?
      LEFT JOIN leads ld ON ld.id = t.lead_id AND ld.workspace_id = t.workspace_id
      LEFT JOIN inbox_conversation_state ps ON ps.workspace_id = ? AND ps.user_id = ? AND ps.conversation_key = ${key}
     WHERE t.workspace_id = ? AND ${vis}`;
}

/** The union with its derived flags (archived, snoozed, priority) and the SQL params in the order the placeholders appear. */
export function mergedSql(ctx: InboxCtx, baseline: Date, channel: ListQuery["channel"]): { sql: string; params: any[] } {
    const vis = visibleSql(ctx);
    const parts: string[] = [];
    // the pool writes and reads DATETIME as UTC (timezone "Z"), so "now" is a JS Date parameter, never the server's local clock; it is the first placeholder (is_snoozed)
    const params: any[] = [new Date()];
    if (channel !== "email") {
        parts.push(linkedinSql());
        // placeholders of linkedinSql in order: intent workspace, baseline, preview ws, state ws+user, shared ws, drafts ws, leads ws
        params.push(ctx.workspaceId, baseline, ctx.workspaceId, ctx.workspaceId, ctx.userId, ctx.workspaceId, ctx.workspaceId, ctx.workspaceId);
    }
    if (channel !== "linkedin") {
        parts.push(emailSql(vis.sql));
        params.push(ctx.userId, ctx.workspaceId, ctx.userId, ctx.workspaceId, ...vis.params);
    }
    const sql = `
    SELECT u.*,
           (u.archived_at IS NOT NULL AND (u.last_in_at IS NULL OR u.archived_at >= u.last_in_at)) AS is_archived,
           (u.snoozed_until IS NOT NULL AND u.snoozed_until > ?) AS is_snoozed,
           CASE WHEN u.last_from = 'them' THEN (CASE WHEN u.intent_raw IN (${TOP_INTENTS.map((i) => `'${i}'`).join(",")}) THEN 2 WHEN u.hot = 1 THEN 1 ELSE 0 END) ELSE 0 END AS prio
      FROM (${parts.join("\n UNION ALL \n")}) u`;
    return { sql, params };
}

const VIEW_SQL: Record<InboxView, string> = {
    needs_reply: "w.last_from = 'them' AND NOT w.is_archived AND NOT w.is_snoozed",
    bot_drafts: "w.draft_id IS NOT NULL AND NOT w.is_archived AND NOT w.is_snoozed",
    waiting: "w.last_from <> 'them' AND NOT w.is_archived AND NOT w.is_snoozed",
    snoozed: "w.is_snoozed AND NOT w.is_archived",
    done: "w.is_archived",
    all: "1=1",
};

/** Filters other than the view; the same ones narrow the counts. */
function filterSql(ctx: InboxCtx, q: ListQuery): { where: string[]; params: any[] } {
    const where: string[] = [];
    const params: any[] = [];
    if (q.campaign_id) { where.push("w.campaign_id = ?"); params.push(q.campaign_id); }
    if (q.account_id) { where.push("w.account_id = ?"); params.push(q.account_id); }
    if (q.assigned === "me") { where.push("w.assigned_to = ?"); params.push(ctx.userId); }
    if (q.hot) where.push("w.hot = 1");
    if (q.q && q.q.trim()) {
        const like = `%${likeEscape(q.q.trim())}%`;
        where.push("(w.q1 LIKE ? OR w.q2 LIKE ? OR w.q3 LIKE ?)");
        params.push(like, like, like);
    }
    return { where, params };
}

export type InboxItem = Awaited<ReturnType<typeof shapeItems>>[number];

export async function listConversations(ctx: InboxCtx, q: ListQuery) {
    const baseline = await getBaseline(ctx);
    const cursor = decodeCursor(q.cursor);
    const merged = mergedSql(ctx, baseline, q.channel);
    const f = filterSql(ctx, q);
    const where = [VIEW_SQL[q.view], ...f.where];
    const params: any[] = [...merged.params, ...f.params];
    const priorityOrder = q.view === "needs_reply";
    if (cursor) {
        const at = new Date(cursor.at);
        if (priorityOrder) {
            where.push("(w.prio < ? OR (w.prio = ? AND w.last_at > ?) OR (w.prio = ? AND w.last_at = ? AND w.ckey > ?))");
            params.push(cursor.p, cursor.p, at, cursor.p, at, cursor.k);
        } else {
            where.push("(w.last_at < ? OR (w.last_at = ? AND w.ckey < ?))");
            params.push(at, at, cursor.k);
        }
    }
    const order = priorityOrder ? "w.prio DESC, w.last_at ASC, w.ckey ASC" : "w.last_at DESC, w.ckey DESC";
    const listPromise = query(`SELECT w.* FROM (${merged.sql}) w WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${q.limit + 1}`, params) as Promise<any[]>;

    // counts per view under the same secondary filters, not under the view itself
    const cf = filterSql(ctx, q);
    const countsPromise = queryOne(
        `SELECT COUNT(*) AS c_all,
                SUM(${VIEW_SQL.needs_reply}) AS c_needs, SUM(${VIEW_SQL.bot_drafts}) AS c_drafts, SUM(${VIEW_SQL.waiting}) AS c_waiting,
                SUM(${VIEW_SQL.snoozed}) AS c_snoozed, SUM(${VIEW_SQL.done}) AS c_done
           FROM (${merged.sql}) w ${cf.where.length ? `WHERE ${cf.where.join(" AND ")}` : ""}`,
        [...merged.params, ...cf.params],
    ) as Promise<any>;

    const [rows, countRow] = await Promise.all([listPromise, countsPromise]);
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    const items = await shapeItems(ctx, page);
    return {
        items,
        next_cursor: rows.length > q.limit && last ? encodeCursor({ p: Number(last.prio ?? 0), at: new Date(last.last_at).toISOString(), k: String(last.ckey) }) : null,
        counts: {
            needs_reply: Number(countRow?.c_needs ?? 0),
            bot_drafts: Number(countRow?.c_drafts ?? 0),
            waiting: Number(countRow?.c_waiting ?? 0),
            snoozed: Number(countRow?.c_snoozed ?? 0),
            done: Number(countRow?.c_done ?? 0),
            all: Number(countRow?.c_all ?? 0),
        },
    };
}

// ------------------------------------------------------------------------------------------------------------------ shaping

const clip = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function shapeItems(ctx: InboxCtx, rows: any[]) {
    if (rows.length === 0) return [];
    const ws = ctx.workspaceId;
    const leadIds = [...new Set(rows.map((r) => r.lead_id).filter(Boolean))] as string[];
    const campaignIds = [...new Set(rows.map((r) => r.campaign_id).filter(Boolean))] as string[];
    const liAccountIds = [...new Set(rows.filter((r) => r.channel === "linkedin").map((r) => r.account_id).filter(Boolean))] as string[];
    const draftIds = rows.map((r) => r.draft_id).filter(Boolean) as string[];
    const assigneeIds = [...new Set(rows.map((r) => r.assigned_to).filter(Boolean))] as string[];
    const needText = rows.filter((r) => r.channel === "linkedin" && !r.q3 && r.draft_id).map((r) => r.draft_id) as string[];

    const [leads, scores, campaigns, accounts, bookings, people, draftCtx, emailAlso] = await Promise.all([
        leadIds.length ? (query(`SELECT id, name, headline, current_company, profile_picture_url, status, priority_tier, chat_id FROM leads WHERE workspace_id = ? AND id IN (${marks(leadIds.length)})`, [ws, ...leadIds]) as Promise<any[]>) : [],
        leadIds.length ? (query(`SELECT lead_id, total_score FROM lead_scores WHERE workspace_id = ? AND lead_id IN (${marks(leadIds.length)})`, [ws, ...leadIds]) as Promise<any[]>) : [],
        campaignIds.length ? (query(`SELECT id, name FROM campaigns WHERE workspace_id = ? AND id IN (${marks(campaignIds.length)})`, [ws, ...campaignIds]) as Promise<any[]>) : [],
        liAccountIds.length ? (query(`SELECT id, account_name, status FROM linkedin_accounts WHERE removed_at IS NULL AND (workspace_id = ? AND id IN (${marks(liAccountIds.length)}))`, [ws, ...liAccountIds]) as Promise<any[]>) : [],
        leadIds.length
            ? (query(
                  `SELECT id, lead_id, starts_at FROM bookings WHERE workspace_id = ? AND lead_id IN (${marks(leadIds.length)}) AND status IN ('pending','confirmed','rescheduled') AND starts_at > ? ORDER BY starts_at ASC`,
                  [ws, ...leadIds, new Date()],
              ) as Promise<any[]>)
            : [],
        memberRefs(assigneeIds),
        needText.length ? (query(`SELECT id, context_json FROM bot_drafts WHERE workspace_id = ? AND id IN (${marks(needText.length)})`, [ws, ...needText]) as Promise<any[]>) : [],
        // the same person on the other channel: their newest email thread (visible to the caller); the LinkedIn side comes from the lead's chat_id
        leadIds.length
            ? (() => {
                  const vis = visibleSql(ctx);
                  return query(
                      `SELECT t.lead_id, t.id FROM email_threads t ${ACCOUNT_JOIN} WHERE t.workspace_id = ? AND t.lead_id IN (${marks(leadIds.length)}) AND ${vis.sql} ORDER BY t.last_message_at DESC`,
                      [ws, ...leadIds, ...vis.params],
                  ) as Promise<any[]>;
              })()
            : [],
    ]);
    const leadBy = new Map(leads.map((l) => [l.id, l]));
    const scoreBy = new Map(scores.map((s) => [s.lead_id, Number(s.total_score ?? 0)]));
    const campaignBy = new Map(campaigns.map((c) => [c.id, c.name as string]));
    const accountBy = new Map(accounts.map((a) => [a.id, a]));
    const meetingBy = new Map<string, { id: string; starts_at: string }>();
    for (const b of bookings) if (!meetingBy.has(b.lead_id)) meetingBy.set(b.lead_id, { id: b.id, starts_at: iso(b.starts_at) as string });
    const draftText = new Map<string, { text: string; at: string | null; from: "them" | "us" }>();
    for (const d of draftCtx) {
        const msgs = parseJson<{ from: string; text: string; at: string | null }[]>(d.context_json, []);
        const m = [...msgs].reverse().find((x) => x?.text);
        if (m) draftText.set(d.id, { text: String(m.text), at: m.at ?? null, from: m.from === "lead" ? "them" : "us" });
    }
    const emailAlsoBy = new Map<string, string>();
    for (const e of emailAlso) if (!emailAlsoBy.has(e.lead_id)) emailAlsoBy.set(e.lead_id, `em:${e.id}`);
    const nowMs = Date.now();

    return rows.map((r) => {
        const isEmail = r.channel === "email";
        const lead = r.lead_id ? leadBy.get(r.lead_id) : null;
        const participants = isEmail ? parseJson<{ address: string; name: string | null }[]>(r.e_participants, []) : [];
        const other = participants.find((p) => p.address && p.address.toLowerCase() !== String(r.e_account_addr ?? "").toLowerCase()) ?? participants[0];
        const draft = r.draft_id ? draftText.get(r.draft_id) : undefined;
        const text = isEmail ? clip(r.e_snippet, 200) : clip(r.q3 || (r.last_from === "them" && draft?.from === "them" ? draft.text : ""), 200);
        const archived = !!Number(r.is_archived);
        const snoozedUntil = r.snoozed_until && new Date(r.snoozed_until).getTime() > nowMs && !archived ? iso(r.snoozed_until) : null;
        const needsReply = r.last_from === "them" && !archived && !snoozedUntil;
        const intent = r.last_from === "them" ? intentFor(r.intent_raw) : null;
        const li = r.account_id ? accountBy.get(r.account_id) : null;
        const key = String(r.ckey);
        const alsoOn = isEmail ? (lead?.chat_id ? `li:${lead.chat_id}` : null) : r.lead_id ? emailAlsoBy.get(r.lead_id) ?? null : null;
        return {
            id: key,
            channel: (isEmail ? "email" : "linkedin") as "email" | "linkedin",
            lead: {
                id: (r.lead_id ?? null) as string | null,
                name: (lead?.name || (isEmail ? other?.name || other?.address : "") || "Unknown") as string,
                headline: (lead?.headline ?? null) as string | null,
                company: (lead?.current_company ?? null) as string | null,
                avatar_url: (lead?.profile_picture_url ?? null) as string | null,
                stage: (lead?.status ?? null) as string | null,
                hot: !!Number(r.hot),
                score: r.lead_id && scoreBy.has(r.lead_id) ? (scoreBy.get(r.lead_id) as number) : null,
            },
            last_message: {
                text,
                at: iso(r.last_at) as string,
                from: (r.last_from === "them" ? "them" : r.last_from === "bot" ? "bot" : "us") as "them" | "us" | "bot",
            },
            unread: !!Number(r.unread) && !archived,
            needs_reply: needsReply,
            bot_draft_id: (r.draft_id ?? null) as string | null,
            intent: intent ? { label: intent.label, reason: intent.reason } : null,
            snoozed_until: snoozedUntil,
            archived,
            pinned: !!Number(r.pinned),
            assigned_to: r.assigned_to ? { id: r.assigned_to as string, name: people.get(r.assigned_to)?.name ?? "Member" } : null,
            campaign: r.campaign_id && campaignBy.has(r.campaign_id) ? { id: r.campaign_id as string, name: campaignBy.get(r.campaign_id) as string } : null,
            account: isEmail
                ? { id: r.account_id as string, name: (r.e_account_name || r.e_account_addr) as string, kind: "email" }
                : li
                  ? { id: li.id as string, name: li.account_name as string, kind: "linkedin", status: li.status as string }
                  : null,
            // the conversation's LinkedIn account has no row any more: the app asks for an account before sending (never picked here)
            account_removed: !isEmail && !!r.account_id && !li,
            meeting: r.lead_id && meetingBy.has(r.lead_id) ? meetingBy.get(r.lead_id)! : null,
            also_on: alsoOn,
            // additive, for the row and the thread header
            subject: isEmail ? (r.e_subject ?? null) : null,
            message_count: isEmail ? Number(r.e_count ?? 0) : null,
            chat_id: isEmail ? null : (key.slice(3) as string),
            thread_id: isEmail ? (r.thread_id as string) : null,
        };
    });
}

// ------------------------------------------------------------------------------------------------------------------ state changes

const snoozeField = z.union([z.string().max(40), z.null()]);
export const statePatch = z
    .object({
        read: z.boolean().optional(),
        archived: z.boolean().optional(),
        snoozed_until: snoozeField.optional(),
        assigned_to: z.union([z.string().min(1).max(255), z.null()]).optional(),
        pinned: z.boolean().optional(),
    })
    .strict()
    .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Send at least one of read, archived, snoozed_until, assigned_to, pinned" });
export type StatePatch = z.infer<typeof statePatch>;

export const bulkStateBody = z
    .object({
        ids: z.array(z.string().min(4).max(190)).min(1).max(MAX_BULK),
        read: z.boolean().optional(),
        archived: z.boolean().optional(),
        snoozed_until: snoozeField.optional(),
        assigned_to: z.union([z.string().min(1).max(255), z.null()]).optional(),
        pinned: z.boolean().optional(),
    })
    .strict()
    .refine((v) => [v.read, v.archived, v.snoozed_until, v.assigned_to, v.pinned].some((x) => x !== undefined), { message: "Send at least one of read, archived, snoozed_until, assigned_to, pinned" });

function snoozeDate(until: string): Date {
    const d = parseWhen(until);
    if (!d) throw invalid("snoozed_until", "snoozed_until must be a date and time, or null");
    if (d.getTime() <= Date.now()) throw invalid("snoozed_until", "snoozed_until must be in the future");
    if (d.getTime() > Date.now() + MAX_SNOOZE_DAYS * 86400_000) throw invalid("snoozed_until", `snoozed_until can be at most ${MAX_SNOOZE_DAYS} days away`);
    return d;
}

async function assertAssignee(ctx: InboxCtx, userId: string | null | undefined) {
    if (!userId) return;
    const members = await listWorkspaceMembers(null, ctx.workspaceId);
    if (!members.some((m) => m.user_id === userId)) throw invalid("assigned_to", "That person is not a member of this workspace");
}

/** Which of these LinkedIn chat ids exist in this workspace. */
async function existingChats(ctx: InboxCtx, chatIds: string[]): Promise<Set<string>> {
    if (chatIds.length === 0) return new Set();
    const rows = (await query(`SELECT DISTINCT chat_id FROM leads WHERE workspace_id = ? AND chat_id IN (${marks(chatIds.length)})`, [ctx.workspaceId, ...chatIds])) as any[];
    return new Set(rows.map((r) => String(r.chat_id)));
}

async function upsertUserState(ctx: InboxCtx, keys: string[], patch: StatePatch) {
    const cols: string[] = [];
    const vals: any[] = [];
    if (patch.read === true) { cols.push("read_at", "force_unread"); vals.push(new Date(), 0); }
    if (patch.read === false) { cols.push("force_unread"); vals.push(1); }
    if (patch.archived === true) { cols.push("archived_at", "snoozed_until"); vals.push(new Date(), null); }
    if (patch.archived === false) { cols.push("archived_at"); vals.push(null); }
    if (patch.snoozed_until !== undefined && !(patch.archived === true)) { cols.push("snoozed_until"); vals.push(patch.snoozed_until === null ? null : snoozeDate(patch.snoozed_until)); }
    if (patch.pinned !== undefined) { cols.push("pinned"); vals.push(patch.pinned ? 1 : 0); }
    if (cols.length === 0) return;
    const rowSql = `(?, ?, ?, ${cols.map(() => "?").join(", ")})`;
    const params: any[] = [];
    for (const k of keys) params.push(ctx.workspaceId, ctx.userId, k, ...vals);
    await execute(
        `INSERT INTO inbox_conversation_state (workspace_id, user_id, conversation_key, ${cols.join(", ")}) VALUES ${keys.map(() => rowSql).join(", ")}
         ON DUPLICATE KEY UPDATE ${cols.map((c) => `${c} = VALUES(${c})`).join(", ")}`,
        params,
    );
}

async function upsertAssignment(ctx: InboxCtx, keys: string[], assignedTo: string | null) {
    await execute(
        `INSERT INTO inbox_conversation_state (workspace_id, user_id, conversation_key, assigned_to) VALUES ${keys.map(() => "(?, '*', ?, ?)").join(", ")}
         ON DUPLICATE KEY UPDATE assigned_to = VALUES(assigned_to)`,
        keys.flatMap((k) => [ctx.workspaceId, k, assignedTo]),
    );
}

function emailActions(patch: StatePatch): { action: MarkAction; until?: string }[] {
    const out: { action: MarkAction; until?: string }[] = [];
    if (patch.read !== undefined) out.push({ action: patch.read ? "read" : "unread" });
    if (patch.archived !== undefined) out.push({ action: patch.archived ? "archive" : "unarchive" });
    if (patch.snoozed_until !== undefined && patch.archived !== true) {
        if (patch.snoozed_until === null) out.push({ action: "unsnooze" });
        else out.push({ action: "snooze", until: snoozeDate(patch.snoozed_until).toISOString() });
    }
    return out;
}

function signal(ctx: InboxCtx, assignee?: string | null) {
    const audience = [...new Set([ctx.userId, ...(assignee ? [assignee] : [])])];
    void publish(ctx.workspaceId, { type: "inbox.changed", audience });
}

/**
 * Applies the same patch to many conversations. A key that is malformed, missing, in another workspace or an email thread the caller may not open
 * is skipped (one answer for all of them, so ids cannot be probed). Nothing here sends anything anywhere: state is ours only.
 */
export async function applyState(ctx: InboxCtx, keys: string[], patch: StatePatch): Promise<{ updated: string[]; skipped: string[] }> {
    const unique = [...new Set(keys)];
    if (unique.length > MAX_BULK) throw invalid("ids", `At most ${MAX_BULK} conversations at a time`);
    if (patch.assigned_to !== undefined) {
        if (ctx.role === "viewer") throw forbidden("Your role can view the inbox but not assign conversations");
        await assertAssignee(ctx, patch.assigned_to);
    }
    // validate the values once, before anything is written
    if (patch.snoozed_until) snoozeDate(patch.snoozed_until);

    const parsed = unique.map((k) => ({ key: k, p: parseKey(k) }));
    const li = parsed.filter((x) => x.p?.kind === "li").map((x) => ({ key: x.key, ref: x.p!.ref }));
    const em = parsed.filter((x) => x.p?.kind === "em").map((x) => ({ key: x.key, ref: x.p!.ref }));
    const chats = await existingChats(ctx, li.map((x) => x.ref));
    const liOk = li.filter((x) => chats.has(x.ref)).map((x) => x.key);
    const emVisible = em.length ? await visibleThreadIds(ctx, em.map((x) => x.ref)) : new Set<string>();
    const emOk = em.filter((x) => emVisible.has(x.ref));
    const updated: string[] = [];

    if (liOk.length) {
        await upsertUserState(ctx, liOk, patch);
        if (patch.assigned_to !== undefined) await upsertAssignment(ctx, liOk, patch.assigned_to);
        updated.push(...liOk);
    }
    if (emOk.length) {
        const ids = emOk.map((x) => x.ref);
        for (const a of emailActions(patch)) await markThreads(ctx, ids, a.action, a.until);
        if (patch.assigned_to !== undefined) for (const id of ids) await assignThread(ctx, id, patch.assigned_to);
        if (patch.pinned !== undefined) await upsertUserState(ctx, emOk.map((x) => x.key), { pinned: patch.pinned });
        updated.push(...emOk.map((x) => x.key));
    }
    if (updated.length) signal(ctx, patch.assigned_to ?? null);
    const done = new Set(updated);
    return { updated, skipped: unique.filter((k) => !done.has(k)) };
}

/** One conversation: a missing, foreign or invisible id is a 404 (the same answer for all three). */
export async function patchState(ctx: InboxCtx, key: string, patch: StatePatch) {
    const res = await applyState(ctx, [key], patch);
    if (res.updated.length === 0) throw notFound("Conversation");
    return { id: key, state: patch };
}

export async function bulkState(ctx: InboxCtx, body: z.infer<typeof bulkStateBody>) {
    const { ids, ...patch } = body;
    return applyState(ctx, ids, patch);
}

export { EmailInboxError };
