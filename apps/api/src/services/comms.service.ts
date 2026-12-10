/**
 * Team communication: channels, direct messages and comments on records, on one store (migration 38).
 *
 * Every function takes a CommsContext built from the VERIFIED request (workspace id, user id, workspace role).
 * Every statement filters by workspace_id; a conversation or message id that is missing, belongs to another
 * workspace, or is a private channel / DM the caller is not in answers the same CommsError(404).
 *
 * Writes: refs in the text go through replaceMentions (from = the message, entity type "message"); mentioned
 * users and DM recipients go through notify() and never the author; every change publishes a realtime SIGNAL
 * (services/realtime.service.ts); a comment on a record writes an activity event on that record.
 * `@agent` in a message only sets agent_requested (and, on a record, an `agent_proposed` activity placeholder):
 * nothing runs the agent yet, and bots cannot trigger bots because only people post through these functions.
 */
import { createHash, randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { isEntityType, isValidEntityId, replaceRefs, uniqueRefs, type EntityType } from "@plutomis/shared-constants";
import { listWorkspaceMembers } from "../lib/workspace-role.js";
import { assertEntitiesInWorkspace, EntityRefError, registerEntityResolver, tableEntityResolver, type EntityRef } from "../lib/entity-resolvers.js";
import { replaceMentions } from "./entity-links.service.js";
import { recordActivity } from "./activity.service.js";
import { notify } from "./notify.service.js";
import { publish } from "./realtime.service.js";

// A message is an entity so its mentions are stored links with a verified source ("what mentions this lead").
registerEntityResolver("message", tableEntityResolver("comms_messages"));

export class CommsError extends Error {
    status: number;
    code: string;
    constructor(status: number, code: string, message: string) {
        super(message);
        this.name = "CommsError";
        this.status = status;
        this.code = code;
    }
}
const notFound = (what = "Conversation") => new CommsError(404, "not_found", `${what} not found`);

export type CommsContext = { workspaceId: string; userId: string; role?: string | null; log?: any };

export const EMOJIS = ["👍", "❤️", "😂", "🎉", "👀", "🙏", "✅", "🚀"] as const;
export const MAX_BODY = 10_000;
/** Record types a thread can hang on. The entity resolver decides whether the record exists in the workspace. */
export const COMMENTABLE_TYPES: EntityType[] = ["lead", "lead_sheet", "campaign", "task", "post", "proposal", "doc", "canvas", "file", "call"];

const isAdmin = (ctx: CommsContext) => ctx.role === "owner" || ctx.role === "admin";
const noopLog = { info() {}, warn() {}, error() {} };
const logOf = (ctx: CommsContext) => ctx.log ?? noopLog;

type ConversationRow = {
    id: string; workspace_id: string; kind: "channel" | "dm" | "record"; unique_key: string; name: string | null; topic: string | null;
    visibility: "public" | "private"; parent_type: string | null; parent_id: string | null; created_by: string | null;
    archived_at: Date | null; created_at: Date; updated_at: Date;
};
type MemberRow = { conversation_id: string; user_id: string; role: "owner" | "member"; last_read_seq: number | string; muted: number; notify_level: "all" | "mentions" | "none" };

const iso = (d: unknown) => (d ? new Date(d as any).toISOString() : null);
const num = (v: unknown) => Number(v ?? 0);
const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");

// ── access ──────────────────────────────────────────────────────────────────────────────────────────────

type Access = { conv: ConversationRow; member: MemberRow | null };

/**
 * The conversation AND the caller's relationship to it, or 404. Public channels and record threads can be read by
 * any workspace member; private channels and DMs only by their members.
 */
export async function getAccess(ctx: CommsContext, conversationId: string): Promise<Access> {
    if (typeof conversationId !== "string" || conversationId.length === 0 || conversationId.length > 64) throw notFound();
    const conv = (await queryOne(`SELECT * FROM comms_conversations WHERE id = ? AND workspace_id = ? LIMIT 1`, [conversationId, ctx.workspaceId])) as ConversationRow | null;
    if (!conv) throw notFound();
    const member = (await queryOne(`SELECT * FROM comms_members WHERE conversation_id = ? AND workspace_id = ? AND user_id = ? LIMIT 1`, [conv.id, ctx.workspaceId, ctx.userId])) as MemberRow | null;
    const open = conv.kind === "record" || (conv.kind === "channel" && conv.visibility === "public");
    if (!member && !open) throw notFound();
    return { conv, member };
}

/** Throws unless the caller may post here. A record thread gets the caller's member row on first use. */
async function assertCanPost(ctx: CommsContext, access: Access): Promise<MemberRow | null> {
    const { conv, member } = access;
    if (conv.archived_at) throw new CommsError(409, "archived", "This channel is archived");
    if (conv.kind === "record") {
        if (member) return member;
        await execute(`INSERT IGNORE INTO comms_members (conversation_id, workspace_id, user_id, notify_level) VALUES (?, ?, ?, 'mentions')`, [conv.id, ctx.workspaceId, ctx.userId]);
        return (await queryOne(`SELECT * FROM comms_members WHERE conversation_id = ? AND user_id = ? LIMIT 1`, [conv.id, ctx.userId])) as MemberRow | null;
    }
    if (!member) throw new CommsError(403, "join_required", "Join this channel to post in it");
    return member;
}

async function workspaceMemberIds(ctx: CommsContext): Promise<Set<string>> {
    const members = await listWorkspaceMembers(null, ctx.workspaceId);
    return new Set(members.map((m) => m.user_id));
}

async function displayName(userId: string): Promise<string> {
    try {
        const row = (await queryOne(
            `SELECT COALESCE(NULLIF(TRIM(up.full_name), ''), NULLIF(TRIM(u.name), '')) AS name
         FROM user u LEFT JOIN user_profiles up ON up.auth_user_id COLLATE utf8mb4_unicode_ci = u.id WHERE u.id = ? LIMIT 1`,
            [userId],
        )) as any;
        return row?.name || "Someone";
    } catch {
        return "Someone";
    }
}

async function memberIds(conversationId: string): Promise<string[]> {
    const rows = (await query(`SELECT user_id FROM comms_members WHERE conversation_id = ?`, [conversationId])) as any[];
    return rows.map((r) => r.user_id);
}

/** Who may receive realtime signals for this conversation: its members when private, everyone otherwise. */
async function audienceOf(conv: ConversationRow): Promise<string[] | null> {
    if (conv.kind === "dm" || (conv.kind === "channel" && conv.visibility === "private")) return memberIds(conv.id);
    return null;
}

// ── shapes ──────────────────────────────────────────────────────────────────────────────────────────────

function shapeConversation(row: ConversationRow, extra: Record<string, unknown> = {}) {
    return {
        id: row.id,
        kind: row.kind,
        name: row.name,
        topic: row.topic,
        visibility: row.visibility,
        archived: !!row.archived_at,
        parent_type: row.parent_type,
        parent_id: row.parent_id,
        created_by: row.created_by,
        created_at: iso(row.created_at),
        ...extra,
    };
}

// ── conversations ───────────────────────────────────────────────────────────────────────────────────────

const UNREAD_SQL = `(SELECT COUNT(*) FROM comms_messages x
       WHERE x.workspace_id = c.workspace_id AND x.conversation_id = c.id AND x.seq > m.last_read_seq
         AND x.deleted_at IS NULL AND (x.author_user_id IS NULL OR x.author_user_id <> m.user_id))`;

/** My channels and DMs with unread counts (scope "mine"), or public channels I have not joined (scope "browse"). */
export async function listConversations(ctx: CommsContext, opts: { scope?: "mine" | "browse" } = {}) {
    if (opts.scope === "browse") {
        const rows = (await query(
            `SELECT c.* FROM comms_conversations c
         WHERE c.workspace_id = ? AND c.kind = 'channel' AND c.visibility = 'public' AND c.archived_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM comms_members m WHERE m.conversation_id = c.id AND m.user_id = ?)
         ORDER BY c.name LIMIT 200`,
            [ctx.workspaceId, ctx.userId],
        )) as ConversationRow[];
        const counts = await memberCounts(rows.map((r) => r.id));
        return { conversations: rows.map((r) => shapeConversation(r, { member_count: counts.get(r.id) ?? 0, joined: false, unread_count: 0 })), unread_total: 0 };
    }
    const rows = (await query(
        `SELECT c.*, m.role AS my_role, m.muted, m.notify_level, ${UNREAD_SQL} AS unread_count,
            (SELECT MAX(x.created_at) FROM comms_messages x WHERE x.workspace_id = c.workspace_id AND x.conversation_id = c.id AND x.deleted_at IS NULL) AS last_message_at
       FROM comms_members m
       JOIN comms_conversations c ON c.id = m.conversation_id AND c.workspace_id = m.workspace_id
       WHERE m.workspace_id = ? AND m.user_id = ? AND c.kind IN ('channel','dm') AND c.archived_at IS NULL
       ORDER BY COALESCE(last_message_at, c.created_at) DESC LIMIT 500`,
        [ctx.workspaceId, ctx.userId],
    )) as any[];
    const ids = rows.map((r) => r.id);
    const counts = await memberCounts(ids);
    const dmIds = rows.filter((r) => r.kind === "dm").map((r) => r.id);
    const dmMembers = new Map<string, string[]>();
    if (dmIds.length > 0) {
        const ms = (await query(`SELECT conversation_id, user_id FROM comms_members WHERE workspace_id = ? AND conversation_id IN (${marks(dmIds.length)})`, [ctx.workspaceId, ...dmIds])) as any[];
        for (const r of ms) dmMembers.set(r.conversation_id, [...(dmMembers.get(r.conversation_id) ?? []), r.user_id]);
    }
    let unreadTotal = 0;
    const conversations = rows.map((r) => {
        const unread = num(r.unread_count);
        if (!r.muted) unreadTotal += unread;
        return shapeConversation(r, {
            joined: true,
            member_count: counts.get(r.id) ?? 0,
            member_ids: r.kind === "dm" ? dmMembers.get(r.id) ?? [] : undefined,
            unread_count: unread,
            last_message_at: iso(r.last_message_at),
            my_role: r.my_role,
            muted: !!r.muted,
            notify_level: r.notify_level,
        });
    });
    return { conversations, unread_total: unreadTotal };
}

async function memberCounts(ids: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (ids.length === 0) return out;
    const rows = (await query(`SELECT conversation_id, COUNT(*) AS n FROM comms_members WHERE conversation_id IN (${marks(ids.length)}) GROUP BY conversation_id`, ids)) as any[];
    for (const r of rows) out.set(r.conversation_id, num(r.n));
    return out;
}

/** The unread total for the sidebar badge (muted conversations excluded). */
export async function unreadTotal(ctx: CommsContext): Promise<number> {
    const row = (await queryOne(
        `SELECT COUNT(*) AS n FROM comms_members m
       JOIN comms_conversations c ON c.id = m.conversation_id AND c.workspace_id = m.workspace_id
       JOIN comms_messages x ON x.workspace_id = m.workspace_id AND x.conversation_id = m.conversation_id
       WHERE m.workspace_id = ? AND m.user_id = ? AND m.muted = 0 AND c.kind IN ('channel','dm') AND c.archived_at IS NULL
         AND x.seq > m.last_read_seq AND x.deleted_at IS NULL AND (x.author_user_id IS NULL OR x.author_user_id <> m.user_id)`,
        [ctx.workspaceId, ctx.userId],
    )) as any;
    return num(row?.n);
}

export function normalizeChannelName(raw: unknown): string {
    const name = String(raw ?? "").trim().replace(/^#+/, "").toLowerCase().replace(/\s+/g, "-");
    if (!/^[a-z0-9][a-z0-9_-]{0,59}$/.test(name)) {
        throw new CommsError(400, "invalid_name", "Channel names use letters, numbers, dashes and underscores (up to 60 characters)");
    }
    return name;
}

async function requireWorkspaceMembers(ctx: CommsContext, userIds: string[]) {
    const known = await workspaceMemberIds(ctx);
    for (const id of userIds) {
        if (!known.has(id)) throw new CommsError(400, "invalid_member", "Only members of this workspace can be added");
    }
}

export async function createChannel(ctx: CommsContext, input: { name: string; topic?: string | null; visibility?: "public" | "private"; member_ids?: string[] }) {
    const name = normalizeChannelName(input.name);
    const visibility = input.visibility === "private" ? "private" : "public";
    const topic = input.topic ? String(input.topic).trim().slice(0, 250) || null : null;
    const others = [...new Set((input.member_ids ?? []).filter((id) => id !== ctx.userId))];
    if (others.length > 200) throw new CommsError(400, "too_many_members", "Add up to 200 people at creation; invite the rest later");
    await requireWorkspaceMembers(ctx, others);
    const id = randomUUID();
    try {
        await execute(
            `INSERT INTO comms_conversations (id, workspace_id, kind, unique_key, name, topic, visibility, created_by) VALUES (?, ?, 'channel', ?, ?, ?, ?, ?)`,
            [id, ctx.workspaceId, `c:${name}`, name, topic, visibility, ctx.userId],
        );
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") throw new CommsError(409, "name_taken", `A channel named #${name} already exists`);
        throw err;
    }
    await execute(`INSERT INTO comms_members (conversation_id, workspace_id, user_id, role) VALUES (?, ?, ?, 'owner')`, [id, ctx.workspaceId, ctx.userId]);
    for (const userId of others) {
        await execute(`INSERT IGNORE INTO comms_members (conversation_id, workspace_id, user_id) VALUES (?, ?, ?)`, [id, ctx.workspaceId, userId]);
    }
    const conv = (await queryOne(`SELECT * FROM comms_conversations WHERE id = ? AND workspace_id = ?`, [id, ctx.workspaceId])) as ConversationRow;
    const audience = visibility === "private" ? [ctx.userId, ...others] : null;
    void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: id, reason: "created", audience });
    if (others.length > 0) void notifyInvited(ctx, conv, others);
    return shapeConversation(conv, { joined: true, member_count: others.length + 1, my_role: "owner", unread_count: 0 });
}

async function notifyInvited(ctx: CommsContext, conv: ConversationRow, userIds: string[]) {
    const who = await displayName(ctx.userId);
    await Promise.allSettled(
        userIds
            .filter((u) => u !== ctx.userId)
            .map((userId) =>
                notify(null, {
                    workspace_id: ctx.workspaceId,
                    user_id: userId,
                    type: "channel_invite",
                    title: `${who} added you to #${conv.name}`,
                    body: conv.topic || `You can now read and post in #${conv.name}.`,
                    action_url: `/messages/${conv.id}`,
                }, logOf(ctx)),
            ),
    );
}

export async function updateChannel(ctx: CommsContext, conversationId: string, patch: { name?: string; topic?: string | null; archived?: boolean }) {
    const { conv, member } = await getAccess(ctx, conversationId);
    if (conv.kind !== "channel") throw new CommsError(400, "not_a_channel", "Only channels can be changed");
    if (!(member?.role === "owner" || isAdmin(ctx))) throw new CommsError(403, "forbidden", "Only the channel owner or a workspace admin can change this channel");
    const sets: string[] = [];
    const params: (string | null | Date)[] = [];
    if (patch.name !== undefined) {
        const name = normalizeChannelName(patch.name);
        sets.push("name = ?", "unique_key = ?");
        params.push(name, `c:${name}`);
    }
    if (patch.topic !== undefined) {
        sets.push("topic = ?");
        params.push(patch.topic ? String(patch.topic).trim().slice(0, 250) || null : null);
    }
    if (patch.archived !== undefined) {
        sets.push("archived_at = ?");
        params.push(patch.archived ? new Date() : null);
    }
    if (sets.length === 0) throw new CommsError(400, "bad_request", "Nothing to change");
    try {
        await execute(`UPDATE comms_conversations SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, conv.id, ctx.workspaceId]);
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY") throw new CommsError(409, "name_taken", "A channel with that name already exists");
        throw err;
    }
    const fresh = (await queryOne(`SELECT * FROM comms_conversations WHERE id = ? AND workspace_id = ?`, [conv.id, ctx.workspaceId])) as ConversationRow;
    void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "updated", audience: await audienceOf(fresh) });
    return shapeConversation(fresh, { joined: !!member, my_role: member?.role });
}

export async function joinChannel(ctx: CommsContext, conversationId: string) {
    const { conv, member } = await getAccess(ctx, conversationId);
    if (conv.kind !== "channel") throw new CommsError(400, "not_a_channel", "Only channels can be joined");
    if (conv.archived_at) throw new CommsError(409, "archived", "This channel is archived");
    if (!member) {
        // getAccess already hid private channels from non-members, so only public ones reach here
        await execute(`INSERT IGNORE INTO comms_members (conversation_id, workspace_id, user_id) VALUES (?, ?, ?)`, [conv.id, ctx.workspaceId, ctx.userId]);
        // joining shows the history, so start the read pointer at the latest message instead of flagging all of it unread
        await execute(
            `UPDATE comms_members SET last_read_seq = (SELECT COALESCE(MAX(seq), 0) FROM comms_messages WHERE conversation_id = ?) WHERE conversation_id = ? AND user_id = ? AND last_read_seq = 0`,
            [conv.id, conv.id, ctx.userId],
        );
        void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "joined", audience: null });
    }
    return shapeConversation(conv, { joined: true });
}

export async function leaveChannel(ctx: CommsContext, conversationId: string) {
    const { conv, member } = await getAccess(ctx, conversationId);
    if (conv.kind !== "channel") throw new CommsError(400, "not_a_channel", "You can only leave channels");
    if (member) {
        const audience = await audienceOf(conv);
        await execute(`DELETE FROM comms_members WHERE conversation_id = ? AND user_id = ?`, [conv.id, ctx.userId]);
        void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "left", audience: audience ? [...new Set([...audience, ctx.userId])] : null });
    }
    return { left: !!member };
}

export async function inviteMember(ctx: CommsContext, conversationId: string, userId: string) {
    const { conv, member } = await getAccess(ctx, conversationId);
    if (conv.kind !== "channel") throw new CommsError(400, "not_a_channel", "People can only be invited to channels; start a new direct message instead");
    if (!member) throw new CommsError(403, "join_required", "Join this channel before inviting people");
    if (conv.archived_at) throw new CommsError(409, "archived", "This channel is archived");
    await requireWorkspaceMembers(ctx, [userId]);
    const result = await execute(`INSERT IGNORE INTO comms_members (conversation_id, workspace_id, user_id) VALUES (?, ?, ?)`, [conv.id, ctx.workspaceId, userId]);
    const added = (result.affectedRows ?? 0) > 0;
    if (added) {
        // an invitee sees the history; do not flag it all as unread
        await execute(`UPDATE comms_members SET last_read_seq = (SELECT COALESCE(MAX(seq), 0) FROM comms_messages WHERE conversation_id = ?) WHERE conversation_id = ? AND user_id = ?`, [conv.id, conv.id, userId]);
        void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "member_added", audience: await audienceOf(conv) });
        void notifyInvited(ctx, conv, [userId]);
    }
    return { added };
}

export async function listMembers(ctx: CommsContext, conversationId: string) {
    const { conv } = await getAccess(ctx, conversationId);
    const rows = (await query(`SELECT user_id, role, joined_at FROM comms_members WHERE conversation_id = ? AND workspace_id = ? ORDER BY joined_at LIMIT 500`, [conv.id, ctx.workspaceId])) as any[];
    return rows.map((r) => ({ user_id: r.user_id, role: r.role, joined_at: iso(r.joined_at) }));
}

/** Open the DM with exactly this set of people (plus the caller), or create it. */
export async function openDm(ctx: CommsContext, userIds: string[]) {
    const others = [...new Set(userIds.filter((id) => id && id !== ctx.userId))];
    if (others.length === 0) throw new CommsError(400, "bad_request", "Pick at least one other person");
    if (others.length > 8) throw new CommsError(400, "too_many_members", "A direct message can have up to 9 people; use a channel for more");
    await requireWorkspaceMembers(ctx, others);
    const all = [ctx.userId, ...others].sort();
    const key = `d:${createHash("sha256").update(all.join("\n")).digest("hex")}`;
    let conv = (await queryOne(`SELECT * FROM comms_conversations WHERE workspace_id = ? AND unique_key = ?`, [ctx.workspaceId, key])) as ConversationRow | null;
    let created = false;
    if (!conv) {
        const result = await execute(
            `INSERT IGNORE INTO comms_conversations (id, workspace_id, kind, unique_key, visibility, created_by) VALUES (?, ?, 'dm', ?, 'private', ?)`,
            [randomUUID(), ctx.workspaceId, key, ctx.userId],
        );
        created = (result.affectedRows ?? 0) > 0;
        conv = (await queryOne(`SELECT * FROM comms_conversations WHERE workspace_id = ? AND unique_key = ?`, [ctx.workspaceId, key])) as ConversationRow;
    }
    // (re)attach every member: a crash between the two inserts, or a member row that was removed, heals here
    for (const userId of all) {
        await execute(`INSERT IGNORE INTO comms_members (conversation_id, workspace_id, user_id, notify_level) VALUES (?, ?, ?, 'all')`, [conv.id, ctx.workspaceId, userId]);
    }
    if (created) void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "created", audience: all });
    return { conversation: shapeConversation(conv, { joined: true, member_ids: all, member_count: all.length, unread_count: 0 }), created };
}

// ── messages ────────────────────────────────────────────────────────────────────────────────────────────

type MessageRow = {
    id: string; seq: number | string; conversation_id: string; thread_root_id: string | null; author_kind: "user" | "agent";
    author_user_id: string | null; body_md: string; mentions_json: string | null; agent_requested: number; edited_at: Date | null;
    deleted_at: Date | null; created_at: Date; reply_count?: number | string; last_reply_at?: Date | null;
};

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
    if (!raw) return fallback;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
}

async function reactionsFor(ctx: CommsContext, messageIds: string[]) {
    const out = new Map<string, { emoji: string; count: number; reacted_by_me: boolean; user_ids: string[] }[]>();
    if (messageIds.length === 0) return out;
    const rows = (await query(
        `SELECT message_id, emoji, user_id FROM comms_reactions WHERE workspace_id = ? AND message_id IN (${marks(messageIds.length)}) ORDER BY created_at`,
        [ctx.workspaceId, ...messageIds],
    )) as any[];
    const byMessage = new Map<string, Map<string, string[]>>();
    for (const r of rows) {
        const m = byMessage.get(r.message_id) ?? new Map<string, string[]>();
        m.set(r.emoji, [...(m.get(r.emoji) ?? []), r.user_id]);
        byMessage.set(r.message_id, m);
    }
    for (const [id, m] of byMessage) {
        out.set(id, [...m].map(([emoji, users]) => ({ emoji, count: users.length, reacted_by_me: users.includes(ctx.userId), user_ids: users.slice(0, 20) })));
    }
    return out;
}

async function shapeMessages(ctx: CommsContext, rows: MessageRow[]) {
    const reactions = await reactionsFor(ctx, rows.filter((r) => !r.deleted_at).map((r) => r.id));
    return rows.map((r) => ({
        id: r.id,
        seq: num(r.seq),
        conversation_id: r.conversation_id,
        thread_root_id: r.thread_root_id,
        author_kind: r.author_kind,
        author_user_id: r.author_user_id,
        body_md: r.deleted_at ? null : r.body_md,
        deleted: !!r.deleted_at,
        edited_at: iso(r.edited_at),
        created_at: iso(r.created_at),
        agent_requested: !!r.agent_requested,
        reply_count: num(r.reply_count),
        last_reply_at: iso(r.last_reply_at),
        reactions: reactions.get(r.id) ?? [],
    }));
}

const REPLY_STATS_SQL = `(SELECT COUNT(*) FROM comms_messages r WHERE r.thread_root_id = m.id AND r.deleted_at IS NULL) AS reply_count,
       (SELECT MAX(r.created_at) FROM comms_messages r WHERE r.thread_root_id = m.id AND r.deleted_at IS NULL) AS last_reply_at`;

function pageLimit(limit: unknown, fallback = 50) {
    return Math.min(Math.max(Math.trunc(Number(limit) || fallback), 1), 100);
}

/** Top-level messages, newest first. `before` is the `next_cursor` of the previous page (a seq). */
export async function listMessages(ctx: CommsContext, conversationId: string, opts: { before?: string | number; limit?: number } = {}) {
    const { conv } = await getAccess(ctx, conversationId);
    return pageOfMessages(ctx, conv, opts);
}

async function pageOfMessages(ctx: CommsContext, conv: ConversationRow, opts: { before?: string | number; limit?: number }) {
    const limit = pageLimit(opts.limit);
    const before = opts.before !== undefined && opts.before !== "" ? Number(opts.before) : null;
    if (before !== null && (!Number.isFinite(before) || before < 0)) throw new CommsError(400, "bad_request", "before must be a cursor from a previous page");
    const params: (string | number)[] = [ctx.workspaceId, conv.id];
    let cursorSql = "";
    if (before !== null) {
        cursorSql = " AND m.seq < ?";
        params.push(before);
    }
    params.push(limit + 1);
    // a deleted message stays as a tombstone only while replies hang from it
    const rows = (await query(
        `SELECT m.*, ${REPLY_STATS_SQL} FROM comms_messages m
       WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.thread_root_id IS NULL${cursorSql}
         AND (m.deleted_at IS NULL OR EXISTS (SELECT 1 FROM comms_messages r WHERE r.thread_root_id = m.id AND r.deleted_at IS NULL))
       ORDER BY m.seq DESC LIMIT ?`,
        params,
    )) as MessageRow[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const messages = await shapeMessages(ctx, page);
    return { messages, has_more: hasMore, next_cursor: hasMore ? String(messages[messages.length - 1]!.seq) : null };
}

/** The root and its replies, oldest first. `after` is the previous page's `next_cursor`. */
export async function listReplies(ctx: CommsContext, conversationId: string, rootId: string, opts: { after?: string | number; limit?: number } = {}) {
    const { conv } = await getAccess(ctx, conversationId);
    const root = (await queryOne(
        `SELECT m.*, ${REPLY_STATS_SQL} FROM comms_messages m WHERE m.id = ? AND m.workspace_id = ? AND m.conversation_id = ? AND m.thread_root_id IS NULL`,
        [rootId, ctx.workspaceId, conv.id],
    )) as MessageRow | null;
    if (!root) throw notFound("Message");
    const limit = pageLimit(opts.limit, 100);
    const after = opts.after !== undefined && opts.after !== "" ? Number(opts.after) : 0;
    if (!Number.isFinite(after) || after < 0) throw new CommsError(400, "bad_request", "after must be a cursor from a previous page");
    const rows = (await query(
        `SELECT m.* FROM comms_messages m WHERE m.workspace_id = ? AND m.conversation_id = ? AND m.thread_root_id = ? AND m.seq > ? AND m.deleted_at IS NULL ORDER BY m.seq ASC LIMIT ?`,
        [ctx.workspaceId, conv.id, root.id, after, limit + 1],
    )) as MessageRow[];
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const shaped = await shapeMessages(ctx, [root, ...page]);
    return { root: shaped[0], replies: shaped.slice(1), has_more: hasMore, next_cursor: hasMore ? String(num(page[page.length - 1]!.seq)) : null };
}

type Parsed = { refs: EntityRef[]; userIds: string[]; agent: boolean };

const AGENT_MENTION = /(^|[\s(])@agent\b/i;

/** Validates the text of a message: refs exist in the workspace, mentioned people may see this conversation. */
async function parseBody(ctx: CommsContext, conv: ConversationRow, raw: unknown): Promise<{ body: string; parsed: Parsed }> {
    const body = String(raw ?? "").trim();
    if (!body) throw new CommsError(400, "bad_request", "Write something first");
    if (body.length > MAX_BODY) throw new CommsError(400, "too_long", `Messages can be up to ${MAX_BODY} characters`);
    const refs: EntityRef[] = uniqueRefs(body).map((r) => ({ type: r.type, id: r.id }));
    try {
        await assertEntitiesInWorkspace(ctx.workspaceId, refs);
    } catch (err) {
        if (err instanceof EntityRefError) {
            throw new CommsError(400, "invalid_mention", err.code === "foreign_entity" ? "A mention points at something that is not in this workspace" : err.message);
        }
        throw err;
    }
    const userIds = refs.filter((r) => r.type === "user").map((r) => r.id);
    if (userIds.length > 0 && (conv.kind === "dm" || (conv.kind === "channel" && conv.visibility === "private"))) {
        const inside = new Set(await memberIds(conv.id));
        if (userIds.some((id) => !inside.has(id))) {
            throw new CommsError(400, "mention_not_in_conversation", "That person is not in this conversation. Invite them first.");
        }
    }
    const withoutRefs = replaceRefs(body, () => "");
    return { body, parsed: { refs, userIds, agent: AGENT_MENTION.test(withoutRefs) } };
}

const plain = (body: string) => replaceRefs(body, (r) => r.label || r.type).replace(/\s+/g, " ").trim();

function recordPath(type: string | null, id: string | null): string {
    if (!type || !id) return "/messages";
    const q = encodeURIComponent(id);
    if (type === "campaign") return `/campaigndetails?id=${q}&comments=1`;
    if (type === "lead_sheet") return `/lead-sheets/${q}?comments=1`;
    if (type === "lead") return `/leads?lead=${q}`;
    return "/messages";
}

export async function postMessage(ctx: CommsContext, conversationId: string, input: { body_md: string; thread_root_id?: string | null }) {
    const access = await getAccess(ctx, conversationId);
    const { conv } = access;
    await assertCanPost(ctx, access);
    const { body, parsed } = await parseBody(ctx, conv, input.body_md);

    let root: MessageRow | null = null;
    if (input.thread_root_id) {
        root = (await queryOne(`SELECT * FROM comms_messages WHERE id = ? AND workspace_id = ? AND conversation_id = ? AND thread_root_id IS NULL`, [input.thread_root_id, ctx.workspaceId, conv.id])) as MessageRow | null;
        if (!root) throw notFound("Message");
    }

    const id = randomUUID();
    const result = await execute(
        `INSERT INTO comms_messages (id, workspace_id, conversation_id, thread_root_id, author_kind, author_user_id, body_md, mentions_json, agent_requested)
       VALUES (?, ?, ?, ?, 'user', ?, ?, ?, ?)`,
        [id, ctx.workspaceId, conv.id, root?.id ?? null, ctx.userId, body, parsed.refs.length ? JSON.stringify(parsed.refs) : null, parsed.agent ? 1 : 0],
    );
    const seq = num(result.insertId) || num(((await queryOne(`SELECT seq FROM comms_messages WHERE id = ?`, [id])) as any)?.seq);
    // posting means the author has read everything before it
    await execute(`UPDATE comms_members SET last_read_seq = GREATEST(last_read_seq, ?), last_read_message_id = ? WHERE conversation_id = ? AND user_id = ?`, [seq, id, conv.id, ctx.userId]);
    await execute(`UPDATE comms_conversations SET updated_at = NOW(3) WHERE id = ? AND workspace_id = ?`, [conv.id, ctx.workspaceId]);

    await syncMentionLinks(ctx, id, parsed.refs);
    if (conv.kind === "record") await recordCommentActivity(ctx, conv, id, parsed.agent);

    await notifyForMessage(ctx, conv, { id, seq, body, parsed, root });
    void publishMessage(ctx, conv, "message.created", id, root?.id ?? null);

    const [message] = await shapeMessages(ctx, [{ ...(await loadMessage(ctx, conv.id, id))!, reply_count: 0 }]);
    return message;
}

async function loadMessage(ctx: CommsContext, conversationId: string, id: string): Promise<MessageRow | null> {
    return (await queryOne(`SELECT * FROM comms_messages WHERE id = ? AND workspace_id = ? AND conversation_id = ?`, [id, ctx.workspaceId, conversationId])) as MessageRow | null;
}

async function syncMentionLinks(ctx: CommsContext, messageId: string, refs: EntityRef[]) {
    try {
        await replaceMentions(null, { workspace_id: ctx.workspaceId, from: { type: "message", id: messageId }, refs, actor: { type: "user", id: ctx.userId } });
    } catch (err: any) {
        // the message is saved; a missing link must not fail it
        logOf(ctx).warn?.({ err: err?.message, messageId }, "[COMMS] could not store mention links");
    }
}

async function recordCommentActivity(ctx: CommsContext, conv: ConversationRow, messageId: string, agent: boolean) {
    if (!conv.parent_type || !conv.parent_id || !isEntityType(conv.parent_type)) return;
    const entity = { type: conv.parent_type as EntityType, id: conv.parent_id };
    try {
        await recordActivity(null, {
            workspace_id: ctx.workspaceId, actor_type: "user", actor_id: ctx.userId, entity, action: "note_added",
            payload: { kind: "comment", message_id: messageId, conversation_id: conv.id }, source: "comms", source_ref: `comment:${messageId}`,
        });
        if (agent) {
            // placeholder: a later agent hook picks up rows with payload.status "requested"; nothing is run now
            await recordActivity(null, {
                workspace_id: ctx.workspaceId, actor_type: "agent", actor_id: "comms-mention", on_behalf_of_user_id: ctx.userId, entity, action: "agent_proposed",
                payload: { kind: "agent_mention", status: "requested", message_id: messageId, conversation_id: conv.id }, source: "comms", source_ref: `agent-mention:${messageId}`,
            });
        }
    } catch (err: any) {
        logOf(ctx).warn?.({ err: err?.message, messageId }, "[COMMS] could not record activity");
    }
}

async function publishMessage(ctx: CommsContext, conv: ConversationRow, type: "message.created" | "message.updated", messageId: string, threadRootId: string | null) {
    if (conv.kind === "record") {
        await publish(ctx.workspaceId, { type: "comment.changed", parent_type: conv.parent_type, parent_id: conv.parent_id, conversation_id: conv.id, message_id: messageId, audience: null });
        return;
    }
    await publish(ctx.workspaceId, { type, conversation_id: conv.id, message_id: messageId, thread_root_id: threadRootId, kind: conv.kind, audience: await audienceOf(conv) });
}

/** Mentions always notify; DM recipients and 'all' watchers do too, once per unread run; the author never does. */
async function notifyForMessage(ctx: CommsContext, conv: ConversationRow, m: { id: string; seq: number; body: string; parsed: Parsed; root: MessageRow | null }, onlyUsers?: Set<string>) {
    try {
        const who = await displayName(ctx.userId);
        const excerpt = plain(m.body).slice(0, 200) || "(no text)";
        const place = conv.kind === "channel" ? `#${conv.name}` : conv.kind === "dm" ? "a direct message" : "a comment";
        const actionUrl = conv.kind === "record" ? recordPath(conv.parent_type, conv.parent_id) : `/messages/${conv.id}?m=${m.id}`;
        const entity = conv.kind === "record" && conv.parent_type && isEntityType(conv.parent_type) ? { entity_type: conv.parent_type as EntityType, entity_id: conv.parent_id } : {};
        const sent = new Set<string>([ctx.userId]);
        const send = async (userId: string, type: string, title: string) => {
            if (sent.has(userId)) return;
            sent.add(userId);
            await notify(null, { workspace_id: ctx.workspaceId, user_id: userId, type, title, body: excerpt, action_url: actionUrl, ...entity }, logOf(ctx));
        };
        for (const userId of m.parsed.userIds) {
            if (onlyUsers && !onlyUsers.has(userId)) continue;
            await send(userId, "mention", `${who} mentioned you in ${place}`);
        }
        if (onlyUsers) return;
        if (m.root?.author_user_id && m.root.author_kind === "user") {
            await send(m.root.author_user_id, "reply", `${who} replied to your message in ${place}`);
        }
        if (conv.kind === "record") return;
        const members = (await query(`SELECT user_id, muted, notify_level, last_read_seq FROM comms_members WHERE conversation_id = ?`, [conv.id])) as MemberRow[];
        for (const member of members) {
            if (sent.has(member.user_id) || member.muted || member.notify_level !== "all") continue;
            if (conv.kind === "dm") {
                // one bell entry per unread run: skip when something from someone else is already waiting
                const waiting = (await queryOne(
                    `SELECT COUNT(*) AS n FROM comms_messages WHERE conversation_id = ? AND seq > ? AND seq < ? AND deleted_at IS NULL AND (author_user_id IS NULL OR author_user_id <> ?)`,
                    [conv.id, num(member.last_read_seq), m.seq, member.user_id],
                )) as any;
                if (num(waiting?.n) > 0) continue;
                await send(member.user_id, "message", `${who} sent you a message`);
            } else {
                await send(member.user_id, "channel_message", `${who} in ${place}`);
            }
        }
    } catch (err: any) {
        logOf(ctx).warn?.({ err: err?.message }, "[COMMS] notifications failed");
    }
}

export async function editMessage(ctx: CommsContext, conversationId: string, messageId: string, bodyMd: string) {
    const access = await getAccess(ctx, conversationId);
    const { conv } = access;
    const row = await loadMessage(ctx, conv.id, messageId);
    if (!row || row.deleted_at) throw notFound("Message");
    if (row.author_user_id !== ctx.userId || row.author_kind !== "user") throw new CommsError(403, "not_author", "You can only edit your own messages");
    await assertCanPost(ctx, access);
    const { body, parsed } = await parseBody(ctx, conv, bodyMd);
    const before = new Set((parseJson<EntityRef[]>(row.mentions_json, [])).filter((r) => r.type === "user").map((r) => r.id));
    await execute(
        `UPDATE comms_messages SET body_md = ?, mentions_json = ?, agent_requested = ?, edited_at = NOW(3) WHERE id = ? AND workspace_id = ?`,
        [body, parsed.refs.length ? JSON.stringify(parsed.refs) : null, parsed.agent || row.agent_requested ? 1 : 0, messageId, ctx.workspaceId],
    );
    await syncMentionLinks(ctx, messageId, parsed.refs);
    if (conv.kind === "record" && parsed.agent && !row.agent_requested) await recordCommentActivity(ctx, conv, messageId, true);
    // only people who were not mentioned before get a new bell entry
    const added = new Set(parsed.userIds.filter((u) => !before.has(u)));
    if (added.size > 0) await notifyForMessage(ctx, conv, { id: messageId, seq: num(row.seq), body, parsed, root: null }, added);
    void publishMessage(ctx, conv, "message.updated", messageId, row.thread_root_id);
    const fresh = (await queryOne(`SELECT m.*, ${REPLY_STATS_SQL} FROM comms_messages m WHERE m.id = ? AND m.workspace_id = ?`, [messageId, ctx.workspaceId])) as MessageRow;
    return (await shapeMessages(ctx, [fresh]))[0];
}

export async function deleteMessage(ctx: CommsContext, conversationId: string, messageId: string) {
    const { conv } = await getAccess(ctx, conversationId);
    const row = await loadMessage(ctx, conv.id, messageId);
    if (!row || row.deleted_at) throw notFound("Message");
    const own = row.author_user_id === ctx.userId && row.author_kind === "user";
    if (!own && !isAdmin(ctx)) throw new CommsError(403, "forbidden", "You can only delete your own messages");
    // keep the row as a tombstone (replies survive) but drop the text, the mentions and the reactions
    await execute(`UPDATE comms_messages SET deleted_at = NOW(3), body_md = '', mentions_json = NULL, agent_requested = 0 WHERE id = ? AND workspace_id = ?`, [messageId, ctx.workspaceId]);
    await execute(`DELETE FROM comms_reactions WHERE message_id = ? AND workspace_id = ?`, [messageId, ctx.workspaceId]);
    await syncMentionLinks(ctx, messageId, []);
    void publishMessage(ctx, conv, "message.updated", messageId, row.thread_root_id);
    return { deleted: true };
}

export async function setReaction(ctx: CommsContext, conversationId: string, messageId: string, emoji: string, on: boolean) {
    if (!(EMOJIS as readonly string[]).includes(emoji)) throw new CommsError(400, "bad_emoji", "That reaction is not available");
    const access = await getAccess(ctx, conversationId);
    const { conv } = access;
    const row = await loadMessage(ctx, conv.id, messageId);
    if (!row || row.deleted_at) throw notFound("Message");
    if (on) {
        // reacting in a public channel you have not joined is fine to read but not to write
        await assertCanPost(ctx, access);
        await execute(`INSERT IGNORE INTO comms_reactions (message_id, user_id, emoji, workspace_id) VALUES (?, ?, ?, ?)`, [messageId, ctx.userId, emoji, ctx.workspaceId]);
    } else {
        await execute(`DELETE FROM comms_reactions WHERE message_id = ? AND user_id = ? AND emoji = ? AND workspace_id = ?`, [messageId, ctx.userId, emoji, ctx.workspaceId]);
    }
    void publishMessage(ctx, conv, "message.updated", messageId, row.thread_root_id);
    return { reactions: (await reactionsFor(ctx, [messageId])).get(messageId) ?? [] };
}

/** Moves the caller's read pointer forward (never back) and returns the new unread count. */
export async function markRead(ctx: CommsContext, conversationId: string, opts: { upto_seq?: number | string; message_id?: string } = {}) {
    const access = await getAccess(ctx, conversationId);
    const { conv } = access;
    const latest = (await queryOne(`SELECT id, seq FROM comms_messages WHERE conversation_id = ? AND workspace_id = ? ORDER BY seq DESC LIMIT 1`, [conv.id, ctx.workspaceId])) as any;
    if (!access.member) {
        if (conv.kind !== "record") throw new CommsError(403, "join_required", "Join this channel first");
        await assertCanPost(ctx, access);
    }
    let target = latest ? num(latest.seq) : 0;
    let targetId: string | null = latest?.id ?? null;
    if (opts.message_id) {
        const m = (await queryOne(`SELECT id, seq FROM comms_messages WHERE id = ? AND workspace_id = ? AND conversation_id = ?`, [opts.message_id, ctx.workspaceId, conv.id])) as any;
        if (!m) throw notFound("Message");
        target = Math.min(target, num(m.seq));
        targetId = m.id;
    } else if (opts.upto_seq !== undefined) {
        const asked = Number(opts.upto_seq);
        if (!Number.isFinite(asked) || asked < 0) throw new CommsError(400, "bad_request", "upto_seq must be a number");
        target = Math.min(target, asked);
        targetId = null;
    }
    // monotone: GREATEST means a late or replayed request can never mark messages unread again
    await execute(
        `UPDATE comms_members SET last_read_message_id = CASE WHEN ? > last_read_seq THEN COALESCE(?, last_read_message_id) ELSE last_read_message_id END,
         last_read_seq = GREATEST(last_read_seq, ?) WHERE conversation_id = ? AND workspace_id = ? AND user_id = ?`,
        [target, targetId, target, conv.id, ctx.workspaceId, ctx.userId],
    );
    const row = (await queryOne(
        `SELECT ${UNREAD_SQL} AS unread_count FROM comms_members m JOIN comms_conversations c ON c.id = m.conversation_id AND c.workspace_id = m.workspace_id
       WHERE m.conversation_id = ? AND m.workspace_id = ? AND m.user_id = ?`,
        [conv.id, ctx.workspaceId, ctx.userId],
    )) as any;
    // other tabs of the same person refresh their badges
    void publish(ctx.workspaceId, { type: "channel.changed", conversation_id: conv.id, reason: "read", audience: [ctx.userId] });
    return { unread_count: num(row?.unread_count) };
}

// ── record comments ─────────────────────────────────────────────────────────────────────────────────────

/** Proves the record exists in the workspace. Foreign and missing answer the same 404. */
export async function assertRecord(ctx: CommsContext, type: string, id: string): Promise<{ type: EntityType; id: string }> {
    if (!isEntityType(type) || !COMMENTABLE_TYPES.includes(type)) throw new CommsError(400, "unsupported_type", "Comments are not available on that kind of record");
    if (!isValidEntityId(id)) throw notFound("Record");
    try {
        await assertEntitiesInWorkspace(ctx.workspaceId, [{ type, id }]);
    } catch (err) {
        if (err instanceof EntityRefError) {
            if (err.code === "foreign_entity") throw notFound("Record");
            throw new CommsError(400, "unsupported_type", "Comments are not available on that kind of record yet");
        }
        throw err;
    }
    return { type, id };
}

async function findRecordThread(ctx: CommsContext, rec: { type: string; id: string }): Promise<ConversationRow | null> {
    return (await queryOne(`SELECT * FROM comms_conversations WHERE workspace_id = ? AND unique_key = ?`, [ctx.workspaceId, `r:${rec.type}:${rec.id}`])) as ConversationRow | null;
}

export async function listRecordComments(ctx: CommsContext, type: string, id: string, opts: { before?: string | number; limit?: number } = {}) {
    const rec = await assertRecord(ctx, type, id);
    const conv = await findRecordThread(ctx, rec);
    if (!conv) return { conversation_id: null, messages: [], has_more: false, next_cursor: null, total: 0 };
    const page = await pageOfMessages(ctx, conv, opts);
    const total = (await queryOne(`SELECT COUNT(*) AS n FROM comms_messages WHERE conversation_id = ? AND workspace_id = ? AND deleted_at IS NULL`, [conv.id, ctx.workspaceId])) as any;
    return { conversation_id: conv.id, ...page, total: num(total?.n) };
}

export async function postRecordComment(ctx: CommsContext, type: string, id: string, input: { body_md: string; thread_root_id?: string | null }) {
    const rec = await assertRecord(ctx, type, id);
    let conv = await findRecordThread(ctx, rec);
    if (!conv) {
        await execute(
            `INSERT IGNORE INTO comms_conversations (id, workspace_id, kind, unique_key, visibility, parent_type, parent_id, created_by) VALUES (?, ?, 'record', ?, 'public', ?, ?, ?)`,
            [randomUUID(), ctx.workspaceId, `r:${rec.type}:${rec.id}`, rec.type, rec.id, ctx.userId],
        );
        conv = (await findRecordThread(ctx, rec))!;
    }
    const message = await postMessage(ctx, conv.id, input);
    return { conversation_id: conv.id, message };
}
