/**
 * Reading and marking threads: accounts, list with filters and search, one thread, counts, per-user marks (read, archive, star, snooze),
 * assignment, linking to a person or lead, drafts. Every statement starts from workspace_id, and every thread or account id is checked
 * against what the caller may see (access.ts): a missing id, another workspace's id and an account the caller may not open all answer
 * the same 404.
 */
import { execute, query, queryOne } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import { ATTACHMENT_NOTE, MAX_SNOOZE_DAYS, parseAddressList, parseWhen, sqlNow, type ThreadFolder } from "../../../lib/email-inbox.js";
import { registerEntityResolver, tableEntityResolver } from "../../../lib/entity-resolvers.js";
import { listWorkspaceMembers } from "../../../lib/workspace-role.js";
import { recordActivity } from "../../activity.service.js";
import { notify } from "../../notify.service.js";
import { memberRefs } from "../../tasks.service.js";
import { personRow } from "../../crm/people.service.js";
import { loadOutreach } from "../../crm/outreach-summary.js";
import { loadTags } from "../../crm/tags-views.service.js";
import { loadValues } from "../../crm/properties.service.js";
import { ACCOUNT_JOIN, EmailInboxError, ensureInboxAccount, forbidden, invalid, isElevated, memberCanSeeAccount, notFound, requireWrite, visibleAccount, visibleSql, visibleThread, visibleThreadIds, type EmailCtx } from "./access.js";
import { reindexAccountThreads } from "./search.js";

registerEntityResolver("email_thread", tableEntityResolver("email_threads"));
registerEntityResolver("email_message", tableEntityResolver("email_messages"));

const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
const parseJson = <T>(s: unknown, fallback: T): T => {
    try {
        return s ? (JSON.parse(String(s)) as T) : fallback;
    } catch {
        return fallback;
    }
};

// SQL fragments over alias t (thread) and s (the caller's state row)
const ARCHIVED_SQL = `(s.archived_at IS NOT NULL AND (t.last_inbound_at IS NULL OR s.archived_at >= t.last_inbound_at))`;
const snoozedSql = () => `(s.snoozed_until IS NOT NULL AND s.snoozed_until > ${sqlNow()})`;
const UNREAD_SQL = `(COALESCE(s.force_unread, 0) = 1 OR (t.last_inbound_at IS NOT NULL AND (s.read_at IS NULL OR s.read_at < t.last_inbound_at)))`;

// ---------------------------------------------------------------------------------------------------------------------
// Accounts
// ---------------------------------------------------------------------------------------------------------------------

export async function listInboxAccounts(ctx: EmailCtx) {
    const vis = visibleSql(ctx);
    const rows = (await query(
        `SELECT ea.id, ea.name, ea.provider, ea.email_address, ea.status, ea.user_id, ea.imap_host, ea.last_sync_at,
            COALESCE(eia.shared, 0) AS shared, COALESCE(eia.enabled, 1) AS enabled, COALESCE(eia.scope, 'all') AS scope,
            COALESCE(eia.kind, IF(ea.provider = 'unipile', 'unipile', 'imap')) AS kind, eia.last_synced_at, eia.last_error
           FROM email_accounts ea LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = ea.workspace_id AND eia.email_account_id = ea.id
          WHERE ea.workspace_id = ? AND ${vis.sql} ORDER BY ea.email_address LIMIT 200`,
        [ctx.workspaceId, ...vis.params],
    )) as any[];
    const owners = await memberRefs(rows.map((r) => r.user_id));
    return rows.map((r) => ({
        id: r.id as string,
        name: r.name as string,
        email_address: r.email_address as string,
        provider: r.provider as string,
        kind: r.kind as string,
        status: r.status as string,
        shared: Number(r.shared) === 1,
        enabled: Number(r.enabled) === 1,
        scope: r.scope as string,
        mine: r.user_id === ctx.userId,
        owner: owners.get(r.user_id) ?? null,
        can_send: ctx.role !== "viewer" && r.status === "active",
        can_manage: isElevated(ctx) || r.user_id === ctx.userId,
        imap_configured: !!r.imap_host,
        last_synced_at: iso(r.last_synced_at ?? r.last_sync_at),
        last_error: r.last_error ?? null,
    }));
}

export async function updateInboxAccount(ctx: EmailCtx, accountId: string, patch: { shared?: boolean; enabled?: boolean; scope?: string }) {
    requireWrite(ctx);
    const account = await visibleAccount(ctx, accountId);
    if (!account) throw notFound("Email account");
    if (!isElevated(ctx) && account.user_id !== ctx.userId) throw forbidden("Only the account owner, an admin or the workspace owner can change this account");
    await ensureInboxAccount(account as any);
    const sets: string[] = [];
    const params: any[] = [];
    if (patch.shared !== undefined) { sets.push("shared = ?"); params.push(patch.shared ? 1 : 0); }
    if (patch.enabled !== undefined) { sets.push("enabled = ?"); params.push(patch.enabled ? 1 : 0); }
    if (patch.scope !== undefined) { sets.push("scope = ?"); params.push(patch.scope); }
    if (sets.length > 0) {
        await execute(`UPDATE email_inbox_accounts SET ${sets.join(", ")} WHERE workspace_id = ? AND email_account_id = ?`, [...params, ctx.workspaceId, accountId]);
        if (patch.shared !== undefined) await reindexAccountThreads(ctx.workspaceId, accountId);
    }
    return (await listInboxAccounts(ctx)).find((a) => a.id === accountId)!;
}

// ---------------------------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------------------------

export type ListQuery = {
    folder: ThreadFolder;
    email_account_id?: string;
    assignee?: string;
    unread?: boolean;
    linked?: boolean;
    lead_id?: string;
    person_id?: string;
    q?: string;
    cursor?: string;
    limit: number;
};

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

function decodeCursor(c: string | undefined): { at: string; id: string } | null {
    if (!c) return null;
    try {
        const v = JSON.parse(Buffer.from(c, "base64url").toString("utf8"));
        if (typeof v?.at === "string" && typeof v?.id === "string" && !Number.isNaN(new Date(v.at).getTime())) return v;
    } catch {
        /* fall through */
    }
    throw invalid("cursor", "The cursor is not valid");
}

const SELECT_ROW = `t.id, t.email_account_id, t.subject, t.snippet, t.participants_json, t.message_count, t.last_message_at, t.last_inbound_at, t.last_outbound_at,
    t.has_attachments, t.person_id, t.lead_id, t.link_source, t.assignee_user_id, ea.email_address AS account_address, ea.name AS account_name,
    COALESCE(eia.shared, 0) AS account_shared, s.starred AS starred, s.snoozed_until AS snoozed_until,
    ${UNREAD_SQL} AS unread, ${ARCHIVED_SQL} AS archived, p.full_name AS person_name, l.name AS lead_name`;

async function shapeRows(ctx: EmailCtx, rows: any[]) {
    const people = await memberRefs(rows.map((r) => r.assignee_user_id).filter(Boolean));
    return rows.map((r) => ({
        id: r.id as string,
        email_account_id: r.email_account_id as string,
        account: { id: r.email_account_id as string, email_address: r.account_address as string, name: r.account_name as string, shared: Number(r.account_shared) === 1 },
        subject: (r.subject ?? "") as string,
        snippet: (r.snippet ?? "") as string,
        participants: parseJson<{ address: string; name: string | null }[]>(r.participants_json, []),
        message_count: Number(r.message_count),
        last_message_at: iso(r.last_message_at) as string,
        last_inbound_at: iso(r.last_inbound_at),
        last_outbound_at: iso(r.last_outbound_at),
        has_attachments: Number(r.has_attachments) === 1,
        unread: !!Number(r.unread),
        starred: Number(r.starred ?? 0) === 1,
        archived: !!Number(r.archived),
        snoozed_until: r.snoozed_until && new Date(r.snoozed_until).getTime() > Date.now() ? iso(r.snoozed_until) : null,
        needs_reply: !!r.last_inbound_at && (!r.last_outbound_at || new Date(r.last_inbound_at).getTime() > new Date(r.last_outbound_at).getTime()),
        assignee: r.assignee_user_id ? people.get(r.assignee_user_id) ?? null : null,
        person_id: (r.person_id ?? null) as string | null,
        lead_id: (r.lead_id ?? null) as string | null,
        link_source: (r.link_source ?? null) as string | null,
        linked_name: (r.person_name || r.lead_name || null) as string | null,
    }));
}

export async function listThreads(ctx: EmailCtx, q: ListQuery) {
    const vis = visibleSql(ctx);
    const where: string[] = ["t.workspace_id = ?", vis.sql];
    const params: any[] = [ctx.workspaceId, ...vis.params];
    switch (q.folder) {
        case "inbox": where.push("t.last_inbound_at IS NOT NULL", `NOT ${ARCHIVED_SQL}`, `NOT ${snoozedSql()}`); break;
        case "sent": where.push("t.last_outbound_at IS NOT NULL"); break;
        case "starred": where.push("s.starred = 1"); break;
        case "snoozed": where.push(snoozedSql()); break;
        case "archived": where.push(ARCHIVED_SQL); break;
        case "all": break;
    }
    if (q.email_account_id) { where.push("t.email_account_id = ?"); params.push(q.email_account_id); }
    if (q.assignee === "me") { where.push("t.assignee_user_id = ?"); params.push(ctx.userId); }
    else if (q.assignee === "unassigned") where.push("t.assignee_user_id IS NULL");
    else if (q.assignee) { where.push("t.assignee_user_id = ?"); params.push(q.assignee); }
    if (q.unread) where.push(UNREAD_SQL);
    if (q.linked) where.push("(t.person_id IS NOT NULL OR t.lead_id IS NOT NULL)");
    if (q.lead_id) { where.push("t.lead_id = ?"); params.push(q.lead_id); }
    if (q.person_id) { where.push("t.person_id = ?"); params.push(q.person_id); }
    if (q.q) {
        const like = `%${likeEscape(q.q)}%`;
        where.push(`(t.subject LIKE ? OR t.snippet LIKE ? OR EXISTS (SELECT 1 FROM email_participants ep WHERE ep.thread_id = t.id AND ep.workspace_id = t.workspace_id AND (ep.address LIKE ? OR ep.name LIKE ?)))`);
        params.push(like, like, like, like);
    }
    const cur = decodeCursor(q.cursor);
    if (cur) {
        where.push("(t.last_message_at < ? OR (t.last_message_at = ? AND t.id < ?))");
        params.push(new Date(cur.at), new Date(cur.at), cur.id);
    }
    const rows = (await query(
        `SELECT ${SELECT_ROW}
           FROM email_threads t ${ACCOUNT_JOIN}
           LEFT JOIN email_thread_user_state s ON s.workspace_id = t.workspace_id AND s.thread_id = t.id AND s.user_id = ?
           LEFT JOIN people p ON p.id = t.person_id AND p.workspace_id = t.workspace_id
           LEFT JOIN leads l ON l.id = t.lead_id AND l.workspace_id = t.workspace_id
          WHERE ${where.join(" AND ")} ORDER BY t.last_message_at DESC, t.id DESC LIMIT ${q.limit + 1}`,
        [ctx.userId, ...params],
    )) as any[];
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return {
        threads: await shapeRows(ctx, page),
        next_cursor: rows.length > q.limit && last ? Buffer.from(JSON.stringify({ at: new Date(last.last_message_at).toISOString(), id: last.id })).toString("base64url") : null,
    };
}

export async function threadCounts(ctx: EmailCtx) {
    const vis = visibleSql(ctx);
    const row = (await queryOne(
        `SELECT
            SUM(t.last_inbound_at IS NOT NULL AND NOT ${ARCHIVED_SQL} AND NOT ${snoozedSql()} AND ${UNREAD_SQL}) AS inbox_unread,
            SUM(t.last_inbound_at IS NOT NULL AND NOT ${ARCHIVED_SQL} AND NOT ${snoozedSql()}) AS inbox,
            SUM(COALESCE(s.starred, 0) = 1) AS starred,
            SUM(${snoozedSql()}) AS snoozed,
            SUM(t.assignee_user_id = ? AND NOT ${ARCHIVED_SQL}) AS assigned_to_me
           FROM email_threads t ${ACCOUNT_JOIN}
           LEFT JOIN email_thread_user_state s ON s.workspace_id = t.workspace_id AND s.thread_id = t.id AND s.user_id = ?
          WHERE t.workspace_id = ? AND ${vis.sql}`,
        [ctx.userId, ctx.userId, ctx.workspaceId, ...vis.params],
    )) as any;
    const drafts = (await queryOne(`SELECT COUNT(*) AS n FROM email_drafts WHERE workspace_id = ? AND user_id = ?`, [ctx.workspaceId, ctx.userId])) as any;
    return {
        inbox_unread: Number(row?.inbox_unread ?? 0),
        inbox: Number(row?.inbox ?? 0),
        starred: Number(row?.starred ?? 0),
        snoozed: Number(row?.snoozed ?? 0),
        assigned_to_me: Number(row?.assigned_to_me ?? 0),
        drafts: Number(drafts?.n ?? 0),
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// One thread
// ---------------------------------------------------------------------------------------------------------------------

function shapeMessage(m: any, atts: any[]) {
    return {
        id: m.id as string,
        direction: m.direction as "in" | "out",
        from: { address: m.from_address as string, name: (m.from_name ?? null) as string | null },
        to: parseJson(m.to_json, []),
        cc: parseJson(m.cc_json, []),
        bcc: parseJson(m.bcc_json, []),
        subject: (m.subject ?? "") as string,
        sent_at: iso(m.sent_at) as string,
        body_text: (m.body_text ?? "") as string,
        /** sanitised; remote images are not in src (see data-blocked-src) */
        body_html: (m.body_html ?? null) as string | null,
        remote_images: Number(m.remote_images),
        trackers_removed: Number(m.trackers_removed),
        source: m.source as string,
        sent_by_user_id: (m.sent_by_user_id ?? null) as string | null,
        attachments: atts.filter((a) => a.message_id === m.id).map(shapeAttachment),
    };
}

export function shapeAttachment(a: any) {
    return {
        id: a.id as string,
        message_id: a.message_id as string,
        name: a.name as string,
        mime: (a.mime ?? null) as string | null,
        size_bytes: Number(a.size_bytes),
        inline: Number(a.is_inline) === 1,
        content_id: (a.content_id ?? null) as string | null,
        status: a.status as "stored" | "provider" | "blocked",
        blocked_reason: (a.blocked_reason ?? null) as string | null,
        downloadable: a.status === "stored" || a.status === "provider",
    };
}

export async function getThread(ctx: EmailCtx, threadId: string) {
    const thread = await visibleThread(ctx, threadId);
    if (!thread) throw notFound();
    const [messages, atts, state, drafts, participants, row] = (await Promise.all([
        query(`SELECT * FROM email_messages WHERE workspace_id = ? AND thread_id = ? ORDER BY sent_at ASC, created_at ASC LIMIT 500`, [ctx.workspaceId, threadId]),
        query(`SELECT * FROM email_attachments WHERE workspace_id = ? AND thread_id = ? ORDER BY created_at`, [ctx.workspaceId, threadId]),
        queryOne(`SELECT * FROM email_thread_user_state WHERE workspace_id = ? AND user_id = ? AND thread_id = ?`, [ctx.workspaceId, ctx.userId, threadId]),
        query(`SELECT * FROM email_drafts WHERE workspace_id = ? AND user_id = ? AND thread_id = ? ORDER BY updated_at DESC`, [ctx.workspaceId, ctx.userId, threadId]),
        query(`SELECT address, name, is_self FROM email_participants WHERE workspace_id = ? AND thread_id = ? ORDER BY is_self, address LIMIT 100`, [ctx.workspaceId, threadId]),
        queryOne(
            `SELECT ${SELECT_ROW} FROM email_threads t ${ACCOUNT_JOIN}
               LEFT JOIN email_thread_user_state s ON s.workspace_id = t.workspace_id AND s.thread_id = t.id AND s.user_id = ?
               LEFT JOIN people p ON p.id = t.person_id AND p.workspace_id = t.workspace_id
               LEFT JOIN leads l ON l.id = t.lead_id AND l.workspace_id = t.workspace_id
              WHERE t.id = ? AND t.workspace_id = ?`,
            [ctx.userId, threadId, ctx.workspaceId],
        ),
    ])) as any[];
    const [shaped] = await shapeRows(ctx, [row]);
    return {
        thread: shaped,
        messages: (messages as any[]).map((m) => shapeMessage(m, atts as any[])),
        participants: (participants as any[]).map((p) => ({ address: p.address, name: p.name ?? null, is_self: Number(p.is_self) === 1 })),
        drafts: (drafts as any[]).map(shapeDraft),
        state: { read_at: iso((state as any)?.read_at), force_unread: Number((state as any)?.force_unread ?? 0) === 1 },
        permissions: { can_reply: ctx.role !== "viewer", can_manage: ctx.role !== "viewer" },
        attachment_note: ATTACHMENT_NOTE,
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// Per-user marks
// ---------------------------------------------------------------------------------------------------------------------

export type MarkAction = "read" | "unread" | "archive" | "unarchive" | "star" | "unstar" | "snooze" | "unsnooze";

function snoozeDate(until: string | null | undefined): Date {
    const d = parseWhen(until);
    if (!d) throw invalid("until", "until must be a date and time");
    if (d.getTime() <= Date.now()) throw invalid("until", "until must be in the future");
    if (d.getTime() > Date.now() + MAX_SNOOZE_DAYS * 86400_000) throw invalid("until", `until can be at most ${MAX_SNOOZE_DAYS} days away`);
    return d;
}

/** Marks one or many threads for the caller. Every id must be visible to the caller, or nothing changes (404). */
export async function markThreads(ctx: EmailCtx, ids: string[], action: MarkAction, until?: string | null): Promise<{ updated: number }> {
    const unique = [...new Set(ids)];
    const visible = await visibleThreadIds(ctx, unique);
    if (visible.size !== unique.length) throw notFound();
    const snooze = action === "snooze" ? snoozeDate(until) : null;
    for (const id of unique) {
        await execute(`INSERT IGNORE INTO email_thread_user_state (workspace_id, user_id, thread_id) VALUES (?, ?, ?)`, [ctx.workspaceId, ctx.userId, id]);
    }
    const set: Record<MarkAction, [string, any[]]> = {
        read: [`read_at = ${sqlNow()}, force_unread = 0`, []],
        unread: ["force_unread = 1", []],
        archive: [`archived_at = ${sqlNow()}, snoozed_until = NULL`, []],
        unarchive: ["archived_at = NULL", []],
        star: ["starred = 1", []],
        unstar: ["starred = 0", []],
        snooze: ["snoozed_until = ?", [snooze]],
        unsnooze: ["snoozed_until = NULL", []],
    };
    const [sql, extra] = set[action];
    await execute(`UPDATE email_thread_user_state SET ${sql} WHERE workspace_id = ? AND user_id = ? AND thread_id IN (${marks(unique.length)})`, [...extra, ctx.workspaceId, ctx.userId, ...unique]);
    return { updated: unique.length };
}

// ---------------------------------------------------------------------------------------------------------------------
// Assignment and linking
// ---------------------------------------------------------------------------------------------------------------------

export async function assignThread(ctx: EmailCtx, threadId: string, userId: string | null) {
    requireWrite(ctx);
    const thread = await visibleThread(ctx, threadId);
    if (!thread) throw notFound();
    if (userId) {
        const members = await listWorkspaceMembers(null, ctx.workspaceId);
        if (!members.some((m) => m.user_id === userId)) throw invalid("user_id", "That person is not a member of this workspace");
        if (!(await memberCanSeeAccount(ctx.workspaceId, userId, thread.email_account_id))) throw invalid("user_id", "That person cannot open this mailbox. Share the account with the workspace first.");
    }
    await execute(`UPDATE email_threads SET assignee_user_id = ?, assigned_at = ${userId ? sqlNow() : "NULL"} WHERE id = ? AND workspace_id = ?`, [userId, threadId, ctx.workspaceId]);
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId, actor_type: "user", actor_id: ctx.userId, entity: { type: "email_thread", id: threadId }, also: thread.lead_id ? [{ type: "lead", id: thread.lead_id }] : [],
            action: "updated", payload: { change: "assigned", to: userId }, source: "email_inbox", source_ref: `assign:${threadId}:${randomUUID().slice(0, 8)}`,
        });
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message }, "[email-inbox] assign activity failed");
    }
    if (userId && userId !== ctx.userId) {
        await notify(null, {
            workspace_id: ctx.workspaceId, user_id: userId, type: "email_assigned", title: "An email thread was assigned to you", body: String(thread.subject || "(no subject)").slice(0, 300),
            entity_type: "email_thread", entity_id: threadId, action_url: `/inbox?channel=email&thread=${threadId}`,
        }, ctx.log);
    }
    return (await getThread(ctx, threadId)).thread;
}

/** The explicit "link to person" action. lead_id or person_id links; unlink switches automatic matching off for the thread. */
export async function linkThread(ctx: EmailCtx, threadId: string, input: { lead_id?: string | null; person_id?: string | null; unlink?: boolean }) {
    requireWrite(ctx);
    const thread = await visibleThread(ctx, threadId);
    if (!thread) throw notFound();
    if (input.unlink) {
        await execute(`UPDATE email_threads SET person_id = NULL, lead_id = NULL, link_source = 'unlinked', linked_by_user_id = ? WHERE id = ? AND workspace_id = ?`, [ctx.userId, threadId, ctx.workspaceId]);
        return (await getThread(ctx, threadId)).thread;
    }
    let personId: string | null = null;
    let leadId: string | null = null;
    if (input.lead_id) {
        const lead = (await queryOne(`SELECT id, person_id FROM leads WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.lead_id, ctx.workspaceId])) as any;
        if (!lead) throw notFound("Lead");
        leadId = lead.id;
        personId = lead.person_id ?? null;
    }
    if (input.person_id) {
        const person = (await queryOne(`SELECT id, merged_into FROM people WHERE id = ? AND workspace_id = ? LIMIT 1`, [input.person_id, ctx.workspaceId])) as any;
        if (!person || person.merged_into) throw notFound("Person");
        if (personId && personId !== person.id) throw invalid("person_id", "That lead belongs to a different person");
        personId = person.id;
        if (!leadId) {
            const l = (await queryOne(`SELECT id FROM leads WHERE workspace_id = ? AND person_id = ? ORDER BY updated_at DESC LIMIT 1`, [ctx.workspaceId, personId])) as any;
            leadId = l?.id ?? null;
        }
    }
    if (!personId && !leadId) throw invalid("lead_id", "Give a lead_id or a person_id, or unlink");
    await execute(`UPDATE email_threads SET person_id = ?, lead_id = ?, link_source = 'manual', linked_by_user_id = ? WHERE id = ? AND workspace_id = ?`, [personId, leadId, ctx.userId, threadId, ctx.workspaceId]);
    return (await getThread(ctx, threadId)).thread;
}

/** The Outreach-view row of the lead or person a thread is linked to (what the lead modal opens), or null. */
export async function outreachRowForThread(ctx: EmailCtx, threadId: string) {
    const thread = await visibleThread(ctx, threadId);
    if (!thread) throw notFound();
    if (thread.person_id) {
        const p = (await queryOne(`SELECT p.*, c.name AS company_label FROM people p LEFT JOIN companies c ON c.id = p.company_id AND c.workspace_id = p.workspace_id WHERE p.id = ? AND p.workspace_id = ? AND p.merged_into IS NULL`, [thread.person_id, ctx.workspaceId])) as any;
        if (p && (!p.hidden || isElevated(ctx))) {
            const [tags, props, summaries] = await Promise.all([loadTags(ctx.workspaceId, "person", [p.id]), loadValues(ctx.workspaceId, "person", [p.id]), loadOutreach(ctx.workspaceId, { personIds: [p.id], leadIds: [] })]);
            const o = summaries.get(p.id) ?? null;
            return { ...personRow(p, tags.get(p.id) ?? [], props.get(p.id) ?? {}, o?.lead_count ?? 0), unlinked: false, outreach: o };
        }
    }
    if (thread.lead_id) {
        const summaries = await loadOutreach(ctx.workspaceId, { personIds: [], leadIds: [thread.lead_id] });
        const o = summaries.get(`lead:${thread.lead_id}`) ?? null;
        if (!o) return null;
        const l: any = o.leads[0] ?? {};
        return {
            id: `lead:${thread.lead_id}`, unlinked: true, lead_id: thread.lead_id, lead_sheet_id: l.lead_sheet_id ?? null, full_name: l.name ?? "", headline: l.headline ?? l.occupation ?? null,
            location: l.location ?? null, avatar_url: l.profile_picture_url ?? null, profile_url: l.profile_url ?? null, company: null, company_name: l.current_company ?? null,
            primary_email: l.email ?? null, owner_user_id: null, hidden: false, last_interaction_at: o.last_activity_at ?? null, created_at: l.created_at ?? null, lead_count: 1, tags: [], properties: {}, outreach: o,
        };
    }
    return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Drafts (autosave)
// ---------------------------------------------------------------------------------------------------------------------

export function shapeDraft(d: any) {
    return {
        id: d.id as string,
        email_account_id: d.email_account_id as string,
        thread_id: (d.thread_id ?? null) as string | null,
        kind: d.kind as "compose" | "reply" | "forward",
        to: parseJson(d.to_json, []),
        cc: parseJson(d.cc_json, []),
        bcc: parseJson(d.bcc_json, []),
        subject: (d.subject ?? "") as string,
        body: (d.body_text ?? "") as string,
        version: Number(d.version),
        updated_at: iso(d.updated_at) as string,
    };
}

export async function saveDraft(ctx: EmailCtx, draftId: string, input: { email_account_id: string; thread_id?: string | null; kind: string; to?: unknown; cc?: unknown; bcc?: unknown; subject?: string; body: string }) {
    requireWrite(ctx);
    const account = await visibleAccount(ctx, input.email_account_id);
    if (!account) throw notFound("Email account");
    if (input.thread_id) {
        const t = await visibleThread(ctx, input.thread_id);
        if (!t || t.email_account_id !== account.id) throw notFound();
    }
    const existing = (await queryOne(`SELECT id, user_id, workspace_id FROM email_drafts WHERE id = ?`, [draftId])) as any;
    if (existing && (existing.workspace_id !== ctx.workspaceId || existing.user_id !== ctx.userId)) throw notFound("Draft");
    const to = JSON.stringify(parseAddressList(input.to));
    const cc = JSON.stringify(parseAddressList(input.cc));
    const bcc = JSON.stringify(parseAddressList(input.bcc));
    if (existing) {
        await execute(
            `UPDATE email_drafts SET email_account_id = ?, thread_id = ?, kind = ?, to_json = ?, cc_json = ?, bcc_json = ?, subject = ?, body_text = ?, version = version + 1 WHERE id = ? AND workspace_id = ? AND user_id = ?`,
            [account.id, input.thread_id ?? null, input.kind, to, cc, bcc, input.subject ?? null, input.body, draftId, ctx.workspaceId, ctx.userId],
        );
    } else {
        // one reply or forward draft per user and thread: a second autosave of the same thread replaces it instead of piling up
        await execute(
            `INSERT INTO email_drafts (id, workspace_id, user_id, email_account_id, thread_id, kind, to_json, cc_json, bcc_json, subject, body_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE to_json = VALUES(to_json), cc_json = VALUES(cc_json), bcc_json = VALUES(bcc_json), subject = VALUES(subject), body_text = VALUES(body_text), version = version + 1`,
            [draftId, ctx.workspaceId, ctx.userId, account.id, input.thread_id ?? null, input.kind, to, cc, bcc, input.subject ?? null, input.body],
        );
    }
    const row = (await queryOne(`SELECT * FROM email_drafts WHERE workspace_id = ? AND user_id = ? AND (id = ? OR (thread_id <=> ? AND kind = ?)) ORDER BY (id = ?) DESC LIMIT 1`, [ctx.workspaceId, ctx.userId, draftId, input.thread_id ?? null, input.kind, draftId])) as any;
    return shapeDraft(row);
}

export async function listDrafts(ctx: EmailCtx, opts: { thread_id?: string; limit: number }) {
    const vis = visibleSql(ctx);
    const rows = (await query(
        `SELECT d.* FROM email_drafts d JOIN email_accounts ea ON ea.id = d.email_account_id AND ea.workspace_id = d.workspace_id
           LEFT JOIN email_inbox_accounts eia ON eia.workspace_id = d.workspace_id AND eia.email_account_id = d.email_account_id
          WHERE d.workspace_id = ? AND d.user_id = ? AND ${vis.sql}${opts.thread_id ? " AND d.thread_id = ?" : ""} ORDER BY d.updated_at DESC LIMIT ${opts.limit}`,
        [ctx.workspaceId, ctx.userId, ...vis.params, ...(opts.thread_id ? [opts.thread_id] : [])],
    )) as any[];
    return rows.map(shapeDraft);
}

export async function deleteDraft(ctx: EmailCtx, draftId: string) {
    const res = await execute(`DELETE FROM email_drafts WHERE id = ? AND workspace_id = ? AND user_id = ?`, [draftId, ctx.workspaceId, ctx.userId]);
    if ((res?.affectedRows ?? 0) === 0) throw notFound("Draft");
}

// ---------------------------------------------------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------------------------------------------------

export async function visibleAttachment(ctx: EmailCtx, attachmentId: string) {
    const a = (await queryOne(`SELECT * FROM email_attachments WHERE id = ? AND workspace_id = ?`, [attachmentId, ctx.workspaceId])) as any;
    if (!a) throw notFound("Attachment");
    const thread = await visibleThread(ctx, a.thread_id);
    if (!thread) throw notFound("Attachment");
    return { attachment: a, thread };
}

export { EmailInboxError };
