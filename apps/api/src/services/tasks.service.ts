/**
 * Tasks (feature W1): tasks, projects, comments and links, plus the hourly due reminder.
 *
 * Rules every function here follows:
 *  - the workspace comes from the verified request (ctx.workspaceId); every statement is scoped by workspace_id, and an id
 *    that is missing or belongs to another workspace is the same TaskError (404, same body);
 *  - a task row and its per-workspace number are written in one transaction (task_counters row, see migration 36);
 *  - writes use the version column: a stale write is a TaskError 409 `stale` carrying the current task;
 *  - side effects (activity, mention links, notifications) come after the write and never fail it. They go through the
 *    shared layer: recordActivity, replaceMentions / linkEntities, notify. The actor is never notified.
 */
import { indexTask } from "./search-sources.service.js";
import { randomUUID } from "node:crypto";
import { execute, getPool, query, queryOne } from "@plutomis/db";
import { replaceRefs, uniqueRefs } from "@plutomis/shared-constants";
import type { EntityType } from "@plutomis/shared-constants";
import { describeEntities } from "../lib/entity-labels.js";
import { assertEntitiesInWorkspace, EntityRefError, type EntityRef } from "../lib/entity-resolvers.js";
import "../lib/task-entity-resolvers.js";
import {
    OPEN_STATUSES,
    TASK_LINK_TYPES,
    TASK_STATUSES,
    type CreateTaskBody,
    type LinkBody,
    type TaskStatus,
    type UpdateTaskBody,
} from "../lib/tasks-schemas.js";
import type { Violation } from "../lib/limits-zod.js";
import { resolveWorkspaceAccess } from "../lib/workspace-role.js";
import { listActivityForEntity, recordActivity } from "./activity.service.js";
import { linkEntities, replaceMentions, unlinkEntities } from "./entity-links.service.js";
import { notify } from "./notify.service.js";

export type TaskCtx = { workspaceId: string; userId: string; role: string; log?: any };

/** Everything the routes need to answer an error: status, machine code, and for 400 the violations, for 409 the task. */
export class TaskError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    task?: any;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; task?: any } = {}) {
        super(message);
        this.name = "TaskError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.task = extra.task;
    }
}

const notFound = (what: string) => new TaskError(404, "not_found", `${what} not found`);
const invalid = (field: string, message: string) => new TaskError(400, "invalid_request", message, { violations: [{ field, message }] });
const forbidden = (message: string) => new TaskError(403, "forbidden", message);

const OPEN_SQL = OPEN_STATUSES.map((s) => `'${s}'`).join(",");
/** A reminder fires when due_at passed within this window. A little over the hourly cron period, so scheduling jitter loses nothing. */
export const REMINDER_WINDOW_MS = 65 * 60 * 1000;
const MAX_LINKS_PER_TASK = 100;
const MAX_COMMENTS_LOADED = 500;

const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const clip = (s: string, n: number) => {
    const t = String(s ?? "").replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const marks = (items: unknown[]) => items.map(() => "?").join(",");
const plain = (md: string) => replaceRefs(md, (r) => r.label);

function requireWrite(ctx: TaskCtx) {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot change tasks");
}
const isAdmin = (ctx: TaskCtx) => ctx.role === "owner" || ctx.role === "admin";

function tableMissing(err: any) {
    return err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading and shaping
// ---------------------------------------------------------------------------------------------------------------------

const SELECT_TASK = `SELECT t.*, p.name AS project_name, p.\`key\` AS project_key, p.color AS project_color,
    (SELECT COUNT(*) FROM entity_links l WHERE l.workspace_id = t.workspace_id AND l.from_type = 'task' AND l.from_id = t.id AND l.kind = 'association') AS link_count,
    (SELECT COUNT(*) FROM task_comments c WHERE c.workspace_id = t.workspace_id AND c.task_id = t.id AND c.deleted_at IS NULL) AS comment_count
  FROM tasks t
  LEFT JOIN task_projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id`;

export type MemberRef = { user_id: string; name: string; avatar_url: string | null };

/** Names for user ids. No email is selected anywhere. A user without a row is still returned, as "Member". */
export async function memberRefs(ids: string[]): Promise<Map<string, MemberRef>> {
    const out = new Map<string, MemberRef>();
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length > 0) {
        const rows = (await query(
            `SELECT u.id, u.name, u.image, up.full_name, up.avatar_url
         FROM \`user\` u
         LEFT JOIN user_profiles up ON up.auth_user_id COLLATE utf8mb4_unicode_ci = u.id
         WHERE u.id IN (${marks(unique)})`,
            unique,
        )) as any[];
        for (const r of rows) {
            const cur = out.get(r.id);
            out.set(r.id, {
                user_id: r.id,
                name: cur?.name !== "Member" && cur?.name ? cur.name : (r.full_name && String(r.full_name).trim()) || (r.name && String(r.name).trim()) || "Member",
                avatar_url: cur?.avatar_url || r.avatar_url || r.image || null,
            });
        }
    }
    for (const id of unique) if (!out.has(id)) out.set(id, { user_id: id, name: "Member", avatar_url: null });
    return out;
}

export function taskKey(row: any): string {
    return `${row.project_key || "T"}-${row.number}`;
}

async function shapeTasks(rows: any[]) {
    const people = await memberRefs(rows.flatMap((r) => [r.assignee_user_id, r.created_by_type === "user" ? r.created_by_id : null]).filter(Boolean));
    return rows.map((r) => {
        const creator = r.created_by_type === "user" ? people.get(r.created_by_id)?.name ?? "Member" : r.created_by_type === "agent" ? "Agent" : "System";
        return {
            id: r.id as string,
            number: Number(r.number),
            key: taskKey(r),
            title: r.title as string,
            description_md: (r.description_md ?? "") as string,
            status: r.status as TaskStatus,
            priority: Number(r.priority),
            assignee: r.assignee_user_id ? people.get(r.assignee_user_id)! : null,
            project: r.project_id && r.project_key ? { id: r.project_id as string, name: r.project_name as string, key: r.project_key as string, color: (r.project_color ?? null) as string | null } : null,
            due_at: iso(r.due_at),
            created_by: { type: r.created_by_type as "user" | "agent" | "system", id: (r.created_by_id ?? "") as string, name: creator },
            created_at: iso(r.created_at) as string,
            updated_at: iso(r.updated_at) as string,
            completed_at: iso(r.completed_at),
            sort_order: Number(r.sort_order),
            version: Number(r.version),
            link_count: Number(r.link_count ?? 0),
            comment_count: Number(r.comment_count ?? 0),
        };
    });
}

async function loadRow(workspaceId: string, id: string) {
    return (await queryOne(`${SELECT_TASK} WHERE t.workspace_id = ? AND t.id = ? AND t.deleted_at IS NULL LIMIT 1`, [workspaceId, id])) as any | null;
}

async function loadTask(ctx: TaskCtx, id: string) {
    const row = await loadRow(ctx.workspaceId, id);
    if (!row) throw notFound("Task");
    return row;
}

async function shapeOne(workspaceId: string, id: string) {
    const row = await loadRow(workspaceId, id);
    if (!row) throw notFound("Task");
    return (await shapeTasks([row]))[0];
}

// ---------------------------------------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------------------------------------

async function assertAssignee(ctx: TaskCtx, userId: string) {
    const access = await resolveWorkspaceAccess(userId, ctx.workspaceId, ctx.log);
    if (!access) throw notFound("Assignee");
}

async function assertProject(ctx: TaskCtx, projectId: string) {
    const row = await queryOne(`SELECT id FROM task_projects WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, projectId]);
    if (!row) throw notFound("Project");
}

/** References written inside description or comment text must exist in this workspace: 400 naming the field. */
async function assertTextRefs(ctx: TaskCtx, field: string, text: string) {
    const refs = uniqueRefs(text);
    if (refs.length === 0) return;
    try {
        await assertEntitiesInWorkspace(ctx.workspaceId, refs.map((r) => ({ type: r.type, id: r.id })));
    } catch (err) {
        if (err instanceof EntityRefError) {
            throw invalid(field, err.code === "unsupported_entity_type" ? `${field} links to something that cannot be linked yet` : `${field} links to something that does not exist in this workspace`);
        }
        throw err;
    }
}

async function assertLinkTargets(ctx: TaskCtx, links: LinkBody[]) {
    if (links.length === 0) return;
    try {
        await assertEntitiesInWorkspace(ctx.workspaceId, links.map((l) => ({ type: l.type, id: l.id })));
    } catch (err) {
        if (err instanceof EntityRefError) throw err.code === "foreign_entity" ? notFound("Linked item") : invalid("links", err.message);
        throw err;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Side effects: activity, mentions, notifications. Best effort, never fail the write.
// ---------------------------------------------------------------------------------------------------------------------

async function safely(ctx: TaskCtx, what: string, fn: () => Promise<unknown>) {
    try {
        await fn();
    } catch (err: any) {
        ctx.log?.warn?.({ err: err?.message, what }, "[TASKS] side effect failed");
    }
}

async function emit(ctx: TaskCtx, taskId: string, action: string, payload: Record<string, unknown>, also: EntityRef[] = [], sourceRef?: string) {
    await safely(ctx, `activity ${action}`, () =>
        recordActivity(null, {
            workspace_id: ctx.workspaceId,
            actor_type: "user",
            actor_id: ctx.userId,
            entity: { type: "task", id: taskId },
            also,
            action,
            payload,
            source: "task_service",
            source_ref: sourceRef ?? `${taskId}:${randomUUID()}`,
        }),
    );
}

/** Tells one person, once per operation (`told`), and never the actor. */
async function tell(ctx: TaskCtx, told: Set<string>, userId: string | null | undefined, type: string, task: { id: string; key: string }, title: string, body: string) {
    if (!userId || userId === ctx.userId || told.has(userId)) return;
    told.add(userId);
    await safely(ctx, `notify ${type}`, () =>
        notify(null, { workspace_id: ctx.workspaceId, user_id: userId, type, title, body: body || task.key, entity_type: "task", entity_id: task.id, action_url: `/tasks?task=${task.id}` }, ctx.log),
    );
}

async function actorName(ctx: TaskCtx) {
    return (await memberRefs([ctx.userId])).get(ctx.userId)?.name ?? "Someone";
}

const userMentions = (text: string) => uniqueRefs(text).filter((r) => r.type === "user").map((r) => r.id);

/**
 * Makes the mention links out of the task equal to the references in its description and in its live comments, so a
 * description edit never drops a link that only a comment made (and the other way round). A reference that has since
 * disappeared (a deleted lead) is skipped instead of blocking every later save.
 */
async function syncMentions(ctx: TaskCtx, taskId: string, description: string) {
    await safely(ctx, "mentions", async () => {
        const comments = (await query(
            `SELECT body_md FROM task_comments WHERE workspace_id = ? AND task_id = ? AND deleted_at IS NULL ORDER BY created_at LIMIT ${MAX_COMMENTS_LOADED}`,
            [ctx.workspaceId, taskId],
        )) as { body_md: string }[];
        const wanted = new Map<string, EntityRef>();
        for (const text of [description, ...comments.map((c) => c.body_md)]) {
            for (const r of uniqueRefs(text)) wanted.set(`${r.type}/${r.id}`, { type: r.type as EntityType, id: r.id });
        }
        const input = (refs: EntityRef[]) => ({ workspace_id: ctx.workspaceId, from: { type: "task" as const, id: taskId }, refs, actor: { type: "user" as const, id: ctx.userId } });
        try {
            await replaceMentions(null, input([...wanted.values()]), ctx.log);
        } catch (err) {
            if (!(err instanceof EntityRefError) || err.code !== "foreign_entity") throw err;
            const valid: EntityRef[] = [];
            for (const ref of wanted.values()) {
                try {
                    await assertEntitiesInWorkspace(ctx.workspaceId, [ref]);
                    valid.push(ref);
                } catch {
                    /* gone or unsupported: not a link any more */
                }
            }
            await replaceMentions(null, input(valid), ctx.log);
        }
    });
}

// ---------------------------------------------------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------------------------------------------------

export type ListFilters = {
    status?: string;
    assignee?: string;
    project_id?: string;
    priority?: string;
    linked_type?: string;
    linked_id?: string;
    q?: string;
    limit?: number;
    cursor?: string;
};

function parseList<T>(raw: string | undefined, field: string, ok: (v: string) => T | null, hint: string): T[] | null {
    if (raw === undefined || raw === "") return null;
    const out: T[] = [];
    for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
        const v = ok(part);
        if (v === null) throw invalid(field, `${field} must be ${hint}`);
        out.push(v);
    }
    return out.length ? out : null;
}

const rankOf = (status: string) => TASK_STATUSES.indexOf(status as TaskStatus) + 1;

function decodeCursor(raw: string): [number, number, number] {
    try {
        const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
        if (Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n))) return [v[0], v[1], v[2]];
    } catch {
        /* falls through */
    }
    throw invalid("cursor", "cursor is not valid");
}

/** Order: status in the order of the status list, then sort_order, then number descending (newest first). */
export async function listTasks(ctx: TaskCtx, f: ListFilters) {
    const where = ["t.workspace_id = ?", "t.deleted_at IS NULL"];
    const params: (string | number)[] = [ctx.workspaceId];

    const statuses = parseList(f.status, "status", (v) => ((TASK_STATUSES as readonly string[]).includes(v) ? v : null), `a comma list of ${TASK_STATUSES.join(", ")}`);
    if (statuses) {
        where.push(`t.status IN (${marks(statuses)})`);
        params.push(...statuses);
    }
    const priorities = parseList(f.priority, "priority", (v) => (/^[0-4]$/.test(v) ? Number(v) : null), "a comma list of 0 to 4");
    if (priorities) {
        where.push(`t.priority IN (${marks(priorities)})`);
        params.push(...priorities);
    }
    if (f.assignee === "none") where.push("t.assignee_user_id IS NULL");
    else if (f.assignee) {
        where.push("t.assignee_user_id = ?");
        params.push(f.assignee === "me" ? ctx.userId : f.assignee);
    }
    if (f.project_id) {
        await assertProject(ctx, f.project_id);
        where.push("t.project_id = ?");
        params.push(f.project_id);
    }
    if ((f.linked_type && !f.linked_id) || (!f.linked_type && f.linked_id)) throw invalid("linked_type", "linked_type and linked_id go together");
    if (f.linked_type && f.linked_id) {
        if (!(TASK_LINK_TYPES as readonly string[]).includes(f.linked_type)) throw invalid("linked_type", `linked_type must be one of ${TASK_LINK_TYPES.join(", ")}`);
        await assertLinkTargets(ctx, [{ type: f.linked_type as LinkBody["type"], id: f.linked_id }]);
        where.push(
            `EXISTS (SELECT 1 FROM entity_links l WHERE l.workspace_id = t.workspace_id AND l.from_type = 'task' AND l.from_id = t.id AND l.to_type = ? AND l.to_id = ?)`,
        );
        params.push(f.linked_type, f.linked_id);
    }
    if (f.q && f.q.trim()) {
        where.push("t.title LIKE ?");
        params.push(`%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    }
    if (f.cursor) {
        const [rank, sort, number] = decodeCursor(f.cursor);
        where.push("(t.status + 0 > ? OR (t.status + 0 = ? AND (t.sort_order > ? OR (t.sort_order = ? AND t.number < ?))))");
        params.push(rank, rank, sort, sort, number);
    }
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 100), 1), 500);
    const rows = (await query(`${SELECT_TASK} WHERE ${where.join(" AND ")} ORDER BY t.status + 0, t.sort_order, t.number DESC LIMIT ${limit + 1}`, params)) as any[];
    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;
    const last = page[page.length - 1];
    return {
        tasks: await shapeTasks(page),
        next_cursor: more && last ? Buffer.from(JSON.stringify([rankOf(last.status), Number(last.sort_order), Number(last.number)])).toString("base64url") : null,
    };
}

// ---------------------------------------------------------------------------------------------------------------------
// One task
// ---------------------------------------------------------------------------------------------------------------------

async function linkList(workspaceId: string, taskId: string) {
    const rows = (await query(
        `SELECT to_type, to_id FROM entity_links WHERE workspace_id = ? AND from_type = 'task' AND from_id = ? AND kind = 'association' ORDER BY created_at, id LIMIT ${MAX_LINKS_PER_TASK}`,
        [workspaceId, taskId],
    )) as { to_type: string; to_id: string }[];
    return describeEntities(workspaceId, rows.map((r) => ({ type: r.to_type, id: r.to_id })));
}

async function commentList(workspaceId: string, taskId: string) {
    const rows = (await query(
        `SELECT * FROM task_comments WHERE workspace_id = ? AND task_id = ? AND deleted_at IS NULL ORDER BY created_at, id LIMIT ${MAX_COMMENTS_LOADED}`,
        [workspaceId, taskId],
    )) as any[];
    return shapeComments(rows);
}

async function shapeComments(rows: any[]) {
    const people = await memberRefs(rows.map((r) => r.author_user_id));
    return rows.map((r) => ({
        id: r.id as string,
        task_id: r.task_id as string,
        author: people.get(r.author_user_id)!,
        body_md: r.body_md as string,
        created_at: iso(r.created_at) as string,
        updated_at: iso(r.updated_at) as string,
        edited: Boolean(r.edited_at),
    }));
}

export async function getTaskDetail(ctx: TaskCtx, id: string) {
    const row = await loadTask(ctx, id);
    const [task] = await shapeTasks([row]);
    const [links, comments, events] = await Promise.all([
        linkList(ctx.workspaceId, id),
        commentList(ctx.workspaceId, id),
        listActivityForEntity(null, { workspace_id: ctx.workspaceId, entity: { type: "task", id }, limit: 50 }, ctx.log),
    ]);
    const people = await memberRefs(events.filter((e) => e.actor_type === "user" && e.actor_id).map((e) => e.actor_id as string));
    const activity = events.map((e) => ({
        id: e.id,
        action: e.action,
        actor: {
            type: e.actor_type as string,
            id: e.actor_id ?? "",
            name: e.actor_type === "user" ? people.get(e.actor_id ?? "")?.name ?? "Member" : e.actor_type === "agent" ? e.actor_id || "Agent" : "System",
        },
        payload: e.payload,
        occurred_at: iso(e.occurred_at) as string,
    }));
    return { task, links, comments, activity };
}

// ---------------------------------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------------------------------

async function withTransaction<T>(fn: (conn: any) => Promise<T>): Promise<T> {
    const conn = await getPool().getConnection();
    try {
        await conn.beginTransaction();
        const result = await fn(conn);
        await conn.commit();
        return result;
    } catch (err) {
        try {
            await conn.rollback();
        } catch {
            /* connection already gone */
        }
        throw err;
    } finally {
        conn.release();
    }
}

/** Makes sure the workspace has a counter row. Outside the create transaction on purpose, see allocateTaskNumber. */
async function ensureCounter(workspaceId: string) {
    await execute(`INSERT IGNORE INTO task_counters (workspace_id, last_number) VALUES (?, 0)`, [workspaceId]);
}

/**
 * Next number for the workspace, inside the caller's transaction. The UPDATE takes the counter row's lock, which the
 * transaction keeps until commit, so parallel creates queue up and each reads its own value. The row must already
 * exist (ensureCounter): an INSERT IGNORE inside the transaction takes a shared lock first and two creates then
 * deadlock trying to upgrade it.
 */
export async function allocateTaskNumber(conn: any, workspaceId: string): Promise<number> {
    await conn.execute(`UPDATE task_counters SET last_number = last_number + 1 WHERE workspace_id = ?`, [workspaceId]);
    const [rows] = await conn.query(`SELECT last_number FROM task_counters WHERE workspace_id = ?`, [workspaceId]);
    return Number(rows[0].last_number);
}

const isDeadlock = (err: any) => err?.code === "ER_LOCK_DEADLOCK" || err?.errno === 1213 || err?.code === "ER_LOCK_WAIT_TIMEOUT" || err?.errno === 1205;

export async function createTask(ctx: TaskCtx, body: CreateTaskBody) {
    requireWrite(ctx);
    if (body.project_id) await assertProject(ctx, body.project_id);
    if (body.assignee_user_id) await assertAssignee(ctx, body.assignee_user_id);
    const links = [...new Map((body.links ?? []).map((l) => [`${l.type}/${l.id}`, l])).values()];
    await assertLinkTargets(ctx, links);
    const description = body.description_md ?? "";
    await assertTextRefs(ctx, "description_md", description);

    const id = randomUUID();
    const status = body.status ?? "todo";
    const now = new Date();
    let number = 0;
    await ensureCounter(ctx.workspaceId);
    for (let attempt = 1; ; attempt++) {
        try {
            number = await withTransaction(async (conn) => {
                const n = await allocateTaskNumber(conn, ctx.workspaceId);
                await conn.execute(
                    `INSERT INTO tasks (id, workspace_id, number, project_id, title, description_md, status, priority, assignee_user_id, due_at,
                       created_by_type, created_by_id, sort_order, version, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, 0, 1, ?, ?, ?)`,
                    [id, ctx.workspaceId, n, body.project_id ?? null, body.title, description, status, body.priority ?? 0, body.assignee_user_id ?? null, body.due_at ?? null, ctx.userId, status === "done" ? now : null, now, now],
                );
                return n;
            });
            break;
        } catch (err) {
            if (attempt < 4 && isDeadlock(err)) continue;
            throw err;
        }
    }

    const alsoRefs: EntityRef[] = links.map((l) => ({ type: l.type, id: l.id }));
    for (const l of links) {
        await safely(ctx, "link", () => linkEntities(null, { workspace_id: ctx.workspaceId, from: { type: "task", id }, to: { type: l.type, id: l.id }, kind: "association", actor: { type: "user", id: ctx.userId } }, ctx.log));
    }
    if (uniqueRefs(description).length > 0) await syncMentions(ctx, id, description);

    const task = await shapeOne(ctx.workspaceId, id);
    await emit(ctx, id, "task_created", { number, key: task.key, title: task.title, status, assignee_user_id: body.assignee_user_id ?? null }, alsoRefs, `create:${id}`);
    if (status === "done") await emit(ctx, id, "task_done", { key: task.key }, [], `done:${id}:1`);
    await indexTask(ctx.workspaceId, id, ctx.log);

    const told = new Set<string>();
    const who = await actorName(ctx);
    await tell(ctx, told, body.assignee_user_id, "task_assigned", task, `${who} assigned you ${task.key}`, task.title);
    for (const uid of userMentions(description)) await tell(ctx, told, uid, "task_mentioned", task, `${who} mentioned you in ${task.key}`, clip(plain(description), 200));
    return task;
}

// ---------------------------------------------------------------------------------------------------------------------
// Update and delete
// ---------------------------------------------------------------------------------------------------------------------

export async function updateTask(ctx: TaskCtx, id: string, body: UpdateTaskBody) {
    requireWrite(ctx);
    const current = await loadTask(ctx, id);
    const stale = async () => new TaskError(409, "stale", "This task changed since you opened it. Reload and try again.", { task: await shapeOne(ctx.workspaceId, id) });
    if (Number(current.version) !== body.version) throw await stale();

    if (body.project_id) await assertProject(ctx, body.project_id);
    if (body.assignee_user_id) await assertAssignee(ctx, body.assignee_user_id);
    if (body.description_md !== undefined) await assertTextRefs(ctx, "description_md", body.description_md);

    const sets: string[] = [];
    const params: (string | number | Date | null)[] = [];
    const set = (column: string, value: string | number | Date | null) => {
        sets.push(`${column} = ?`);
        params.push(value);
    };
    const changed: { field: string; from: unknown; to: unknown }[] = [];
    const now = new Date();

    if (body.title !== undefined && body.title !== current.title) {
        set("title", body.title);
        changed.push({ field: "title", from: current.title, to: body.title });
    }
    if (body.description_md !== undefined && body.description_md !== current.description_md) {
        set("description_md", body.description_md);
        changed.push({ field: "description_md", from: null, to: null });
    }
    if (body.status !== undefined && body.status !== current.status) {
        set("status", body.status);
        set("completed_at", body.status === "done" ? now : null);
        changed.push({ field: "status", from: current.status, to: body.status });
    }
    if (body.priority !== undefined && body.priority !== Number(current.priority)) {
        set("priority", body.priority);
        changed.push({ field: "priority", from: Number(current.priority), to: body.priority });
    }
    if (body.assignee_user_id !== undefined && (body.assignee_user_id ?? null) !== (current.assignee_user_id ?? null)) {
        set("assignee_user_id", body.assignee_user_id ?? null);
        set("reminded_at", null);
        changed.push({ field: "assignee", from: current.assignee_user_id ?? null, to: body.assignee_user_id ?? null });
    }
    if (body.project_id !== undefined && (body.project_id ?? null) !== (current.project_id ?? null)) {
        set("project_id", body.project_id ?? null);
        changed.push({ field: "project", from: current.project_id ?? null, to: body.project_id ?? null });
    }
    if (body.due_at !== undefined) {
        const next = body.due_at ?? null;
        const prev = current.due_at ? new Date(current.due_at).getTime() : null;
        if ((next ? next.getTime() : null) !== prev) {
            set("due_at", next);
            set("reminded_at", null);
            changed.push({ field: "due_at", from: iso(current.due_at), to: iso(next) });
        }
    }
    if (body.sort_order !== undefined && body.sort_order !== Number(current.sort_order)) set("sort_order", body.sort_order);

    if (sets.length === 0) return (await shapeTasks([current]))[0];

    const result = await execute(
        `UPDATE tasks SET ${sets.join(", ")}, version = version + 1 WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL AND version = ?`,
        [...params, id, ctx.workspaceId, body.version],
    );
    if (!result.affectedRows) {
        const still = await loadRow(ctx.workspaceId, id);
        if (!still) throw notFound("Task");
        throw await stale();
    }
    const nextVersion = body.version + 1;

    if (body.description_md !== undefined && changed.some((c) => c.field === "description_md")) await syncMentions(ctx, id, body.description_md);

    const task = await shapeOne(ctx.workspaceId, id);
    const textFields = changed.filter((c) => c.field === "title" || c.field === "description_md").map((c) => c.field);
    if (textFields.length > 0) await emit(ctx, id, "updated", { fields: textFields, key: task.key }, [], `update:${id}:v${nextVersion}`);
    if (changed.some((c) => c.field === "title" || c.field === "description_md" || c.field === "status")) await indexTask(ctx.workspaceId, id, ctx.log);
    for (const c of changed) {
        if (c.field === "status") {
            await emit(ctx, id, "status_changed", { from: c.from, to: c.to, key: task.key }, [], `status:${id}:v${nextVersion}`);
            if (c.to === "done") await emit(ctx, id, "task_done", { key: task.key }, [], `done:${id}:v${nextVersion}`);
        } else if (c.field !== "title" && c.field !== "description_md") {
            await emit(ctx, id, "property_changed", { property: c.field, from: c.from, to: c.to, key: task.key }, [], `prop:${id}:v${nextVersion}:${c.field}`);
        }
    }

    const told = new Set<string>();
    const who = await actorName(ctx);
    if (changed.some((c) => c.field === "assignee")) await tell(ctx, told, body.assignee_user_id, "task_assigned", task, `${who} assigned you ${task.key}`, task.title);
    if (body.description_md !== undefined && changed.some((c) => c.field === "description_md")) {
        const before = new Set(userMentions(current.description_md ?? ""));
        for (const uid of userMentions(body.description_md)) {
            if (!before.has(uid)) await tell(ctx, told, uid, "task_mentioned", task, `${who} mentioned you in ${task.key}`, clip(plain(body.description_md), 200));
        }
    }
    return task;
}

export async function deleteTask(ctx: TaskCtx, id: string) {
    requireWrite(ctx);
    const row = await loadTask(ctx, id);
    const isCreator = row.created_by_type === "user" && row.created_by_id === ctx.userId;
    if (!isCreator && !isAdmin(ctx)) throw forbidden("Only the person who created a task, or an owner or admin, can delete it");
    // The event goes first: once deleted_at is set the task no longer resolves as an entity, so the shared layer would refuse it.
    await emit(ctx, id, "updated", { deleted: true, key: taskKey(row), title: row.title }, [], `delete:${id}`);
    const result = await execute(
        `UPDATE tasks SET deleted_at = ?, version = version + 1 WHERE id = ? AND workspace_id = ? AND deleted_at IS NULL`,
        [new Date(), id, ctx.workspaceId],
    );
    if (!result.affectedRows) throw notFound("Task");
    await indexTask(ctx.workspaceId, id, ctx.log); // deleted: removes the entry
}

// ---------------------------------------------------------------------------------------------------------------------
// Comments
// ---------------------------------------------------------------------------------------------------------------------

async function loadComment(ctx: TaskCtx, taskId: string, commentId: string) {
    const row = (await queryOne(`SELECT * FROM task_comments WHERE workspace_id = ? AND task_id = ? AND id = ? AND deleted_at IS NULL LIMIT 1`, [ctx.workspaceId, taskId, commentId])) as any | null;
    if (!row) throw notFound("Comment");
    return row;
}

export async function addComment(ctx: TaskCtx, taskId: string, bodyMd: string) {
    requireWrite(ctx);
    const row = await loadTask(ctx, taskId);
    await assertTextRefs(ctx, "body_md", bodyMd);
    const id = randomUUID();
    const now = new Date();
    await execute(`INSERT INTO task_comments (id, workspace_id, task_id, author_user_id, body_md, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, [id, ctx.workspaceId, taskId, ctx.userId, bodyMd, now, now]);

    if (uniqueRefs(bodyMd).length > 0) await syncMentions(ctx, taskId, row.description_md ?? "");
    await emit(ctx, taskId, "note_added", { comment_id: id, key: taskKey(row), excerpt: clip(plain(bodyMd), 200) }, [], `comment:${id}`);

    const task = { id: taskId, key: taskKey(row) };
    const told = new Set<string>();
    const who = await actorName(ctx);
    const excerpt = clip(plain(bodyMd), 200);
    for (const uid of userMentions(bodyMd)) await tell(ctx, told, uid, "task_mentioned", task, `${who} mentioned you in ${task.key}`, excerpt);
    await tell(ctx, told, row.assignee_user_id, "task_commented", task, `${who} commented on ${task.key}`, excerpt);
    if (row.created_by_type === "user") await tell(ctx, told, row.created_by_id, "task_commented", task, `${who} commented on ${task.key}`, excerpt);

    return (await shapeComments([await loadComment(ctx, taskId, id)]))[0];
}

export async function editComment(ctx: TaskCtx, taskId: string, commentId: string, bodyMd: string) {
    requireWrite(ctx);
    const row = await loadTask(ctx, taskId);
    const comment = await loadComment(ctx, taskId, commentId);
    if (comment.author_user_id !== ctx.userId) throw forbidden("Only the author can edit a comment");
    await assertTextRefs(ctx, "body_md", bodyMd);
    if (bodyMd !== comment.body_md) {
        const now = new Date();
        await execute(`UPDATE task_comments SET body_md = ?, edited_at = ?, updated_at = ? WHERE id = ? AND workspace_id = ? AND task_id = ? AND deleted_at IS NULL`, [bodyMd, now, now, commentId, ctx.workspaceId, taskId]);
        await syncMentions(ctx, taskId, row.description_md ?? "");
        await emit(ctx, taskId, "updated", { comment_id: commentId, comment_edited: true, key: taskKey(row) });
        const before = new Set(userMentions(comment.body_md));
        const told = new Set<string>();
        const who = await actorName(ctx);
        for (const uid of userMentions(bodyMd)) {
            if (!before.has(uid)) await tell(ctx, told, uid, "task_mentioned", { id: taskId, key: taskKey(row) }, `${who} mentioned you in ${taskKey(row)}`, clip(plain(bodyMd), 200));
        }
    }
    return (await shapeComments([await loadComment(ctx, taskId, commentId)]))[0];
}

export async function deleteComment(ctx: TaskCtx, taskId: string, commentId: string) {
    requireWrite(ctx);
    const row = await loadTask(ctx, taskId);
    const comment = await loadComment(ctx, taskId, commentId);
    if (comment.author_user_id !== ctx.userId && !isAdmin(ctx)) throw forbidden("Only the author, an owner or an admin can delete a comment");
    await execute(`UPDATE task_comments SET deleted_at = ? WHERE id = ? AND workspace_id = ? AND task_id = ? AND deleted_at IS NULL`, [new Date(), commentId, ctx.workspaceId, taskId]);
    await syncMentions(ctx, taskId, row.description_md ?? "");
    await emit(ctx, taskId, "updated", { comment_id: commentId, comment_deleted: true, key: taskKey(row) });
}

// ---------------------------------------------------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------------------------------------------------

export async function addLink(ctx: TaskCtx, taskId: string, link: LinkBody) {
    requireWrite(ctx);
    const row = await loadTask(ctx, taskId);
    const count = (await queryOne(`SELECT COUNT(*) AS n FROM entity_links WHERE workspace_id = ? AND from_type = 'task' AND from_id = ? AND kind = 'association'`, [ctx.workspaceId, taskId])) as any;
    if (Number(count?.n ?? 0) >= MAX_LINKS_PER_TASK) throw invalid("links", `A task can have at most ${MAX_LINKS_PER_TASK} links`);
    try {
        const { created } = await linkEntities(null, { workspace_id: ctx.workspaceId, from: { type: "task", id: taskId }, to: { type: link.type, id: link.id }, kind: "association", actor: { type: "user", id: ctx.userId } }, ctx.log);
        if (created) await emit(ctx, taskId, "property_changed", { property: "links", added: { type: link.type, id: link.id }, key: taskKey(row) }, [{ type: link.type, id: link.id }]);
    } catch (err) {
        if (err instanceof EntityRefError) throw err.code === "foreign_entity" ? notFound("Linked item") : invalid("id", err.message);
        throw err;
    }
    return linkList(ctx.workspaceId, taskId);
}

export async function removeLink(ctx: TaskCtx, taskId: string, link: LinkBody) {
    requireWrite(ctx);
    const row = await loadTask(ctx, taskId);
    const { removed } = await unlinkEntities(null, { workspace_id: ctx.workspaceId, from: { type: "task", id: taskId }, to: { type: link.type, id: link.id }, kind: "association" }, ctx.log);
    if (!removed) throw notFound("Link");
    await emit(ctx, taskId, "property_changed", { property: "links", removed: { type: link.type, id: link.id }, key: taskKey(row) }, [{ type: link.type, id: link.id }]);
    return linkList(ctx.workspaceId, taskId);
}

// ---------------------------------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------------------------------

const shapeProject = (r: any) => ({
    id: r.id as string,
    name: r.name as string,
    key: r.key as string,
    color: (r.color ?? null) as string | null,
    archived: Boolean(r.archived_at),
    open_count: Number(r.open_count ?? 0),
});

const SELECT_PROJECT = `SELECT p.*, (SELECT COUNT(*) FROM tasks t WHERE t.workspace_id = p.workspace_id AND t.project_id = p.id AND t.deleted_at IS NULL AND t.status IN (${OPEN_SQL})) AS open_count FROM task_projects p`;

export async function listProjects(ctx: TaskCtx, includeArchived = false) {
    const rows = (await query(`${SELECT_PROJECT} WHERE p.workspace_id = ?${includeArchived ? "" : " AND p.archived_at IS NULL"} ORDER BY p.name, p.id LIMIT 500`, [ctx.workspaceId])) as any[];
    return rows.map(shapeProject);
}

/** KEY from a name: initials of several words, or the first three letters of one word; two letters minimum. */
export function deriveProjectKey(name: string): string {
    const words = name.toUpperCase().replace(/[^A-Z\s]/g, " ").split(/\s+/).filter(Boolean);
    let key = words.length >= 2 ? words.map((w) => w[0]).join("").slice(0, 6) : (words[0] ?? "").slice(0, 3);
    if (key.length < 2) key = (words.join("") + "PRJ").slice(0, 3);
    return key;
}

const isDuplicate = (err: any) => err?.code === "ER_DUP_ENTRY" || err?.errno === 1062;

export async function createProject(ctx: TaskCtx, body: { name: string; key?: string; color?: string | null }) {
    requireWrite(ctx);
    const id = randomUUID();
    const base = body.key ?? deriveProjectKey(body.name);
    const candidates = body.key ? [base] : [base, ...Array.from({ length: 26 }, (_, i) => `${base.slice(0, 5)}${String.fromCharCode(65 + i)}`)];
    for (const key of candidates) {
        try {
            const now = new Date();
            await execute(`INSERT INTO task_projects (id, workspace_id, name, \`key\`, color, created_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, ctx.workspaceId, body.name, key, body.color ?? null, ctx.userId, now, now]);
            const row = await queryOne(`${SELECT_PROJECT} WHERE p.workspace_id = ? AND p.id = ? LIMIT 1`, [ctx.workspaceId, id]);
            return shapeProject(row);
        } catch (err) {
            if (!isDuplicate(err)) throw err;
        }
    }
    throw new TaskError(409, "key_taken", body.key ? `The key ${body.key} is already used by another project` : "Could not find a free project key, choose one");
}

export async function updateProject(ctx: TaskCtx, id: string, body: { name?: string; color?: string | null; archived?: boolean }) {
    requireWrite(ctx);
    const row = (await queryOne(`${SELECT_PROJECT} WHERE p.workspace_id = ? AND p.id = ? LIMIT 1`, [ctx.workspaceId, id])) as any | null;
    if (!row) throw notFound("Project");
    const sets: string[] = [];
    const params: (string | Date | null)[] = [];
    if (body.name !== undefined && body.name !== row.name) {
        sets.push("name = ?");
        params.push(body.name);
    }
    if (body.color !== undefined && (body.color ?? null) !== (row.color ?? null)) {
        sets.push("color = ?");
        params.push(body.color ?? null);
    }
    if (body.archived !== undefined && body.archived !== Boolean(row.archived_at)) {
        sets.push("archived_at = ?");
        params.push(body.archived ? new Date() : null);
    }
    if (sets.length > 0) await execute(`UPDATE task_projects SET ${sets.join(", ")} WHERE id = ? AND workspace_id = ?`, [...params, id, ctx.workspaceId]);
    return shapeProject(await queryOne(`${SELECT_PROJECT} WHERE p.workspace_id = ? AND p.id = ? LIMIT 1`, [ctx.workspaceId, id]));
}

// ---------------------------------------------------------------------------------------------------------------------
// Due reminders (cron, hourly)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Tells each assignee once that a task they own came due in the last REMINDER_WINDOW_MS and is still open. Idempotent:
 * a row is claimed with an UPDATE on reminded_at IS NULL before anyone is notified, so a second run, or a second
 * worker, finds nothing to do. If the notification fails outright the claim is released so the next run retries
 * (within the window). Changing due_at or the assignee clears reminded_at, so a moved deadline reminds again.
 */
export async function runTaskDueReminders(log: any, now: Date = new Date()) {
    const from = new Date(now.getTime() - REMINDER_WINDOW_MS);
    let rows: any[];
    try {
        rows = (await query(
            `SELECT t.id, t.workspace_id, t.number, t.title, t.assignee_user_id, p.\`key\` AS project_key
         FROM tasks t LEFT JOIN task_projects p ON p.workspace_id = t.workspace_id AND p.id = t.project_id
         WHERE t.deleted_at IS NULL AND t.status IN (${OPEN_SQL}) AND t.assignee_user_id IS NOT NULL AND t.reminded_at IS NULL
           AND t.due_at <= ? AND t.due_at > ?
         ORDER BY t.due_at LIMIT 1000`,
            [now, from],
        )) as any[];
    } catch (err: any) {
        if (tableMissing(err)) return { success: true, scanned: 0, reminded: 0, skipped: 0 };
        throw err;
    }
    let reminded = 0;
    let skipped = 0;
    for (const t of rows) {
        const claim = await execute(
            `UPDATE tasks SET reminded_at = ? WHERE id = ? AND workspace_id = ? AND reminded_at IS NULL AND deleted_at IS NULL AND assignee_user_id = ? AND status IN (${OPEN_SQL})`,
            [now, t.id, t.workspace_id, t.assignee_user_id],
        );
        if (!claim.affectedRows) continue; // another run got it, or it changed meanwhile
        const key = taskKey(t);
        const result = await notify(
            null,
            { workspace_id: t.workspace_id, user_id: t.assignee_user_id, type: "task_due", title: `${key} is due`, body: t.title, entity_type: "task", entity_id: t.id, action_url: `/tasks?task=${t.id}` },
            log,
        );
        if (!result.success) {
            await execute(`UPDATE tasks SET reminded_at = NULL WHERE id = ? AND workspace_id = ?`, [t.id, t.workspace_id]);
            log?.warn?.({ task_id: t.id, error: result.error }, "[TASK_REMINDERS] notify failed, will retry");
            continue;
        }
        if (result.skipped) skipped++;
        else reminded++;
    }
    log?.info?.({ scanned: rows.length, reminded, skipped }, "[TASK_REMINDERS] done");
    return { success: true, scanned: rows.length, reminded, skipped };
}
