/** Agent tools for Tasks. Every call goes through tasks.service.ts as the person in the chat, so its role rules and 404s apply. */
import { z } from "zod";
import { addComment, createTask, deleteComment, deleteTask, getTaskDetail, listTasks, updateTask } from "../../tasks.service.js";
import { asNotFound, clip, errorResult, iso, untrusted, type SuiteCtx, type SuiteTool } from "./kit.js";

export const taskCtx = (c: SuiteCtx) => ({ workspaceId: c.workspaceId, userId: c.userId, role: String(c.role ?? "viewer"), log: c.log });

const id = z.string().min(1).max(64);
const STATUS = z.enum(["backlog", "todo", "in_progress", "in_review", "done", "canceled"]);
const isoDate = z.string().max(40).describe("ISO date or date-time, for example 2026-11-05 or 2026-11-05T09:00:00Z");
const assignee = z.string().min(1).max(255).describe("A member's user id, or the word me");
const asUser = (c: SuiteCtx, v: string) => (v === "me" ? c.userId : v);

const taskLine = (t: any) => ({
    id: t.id, key: t.key, title: clip(t.title, 200), status: t.status, priority: t.priority,
    assignee: t.assignee ? { user_id: t.assignee.user_id, name: t.assignee.name } : null, project: t.project?.name ?? null, due: t.due_at, version: t.version,
});

async function notFoundAware<T>(fn: () => Promise<T>): Promise<T> {
    try {
        return await fn();
    } catch (err) {
        throw asNotFound(err);
    }
}

const LIST = z.object({
    status: z.array(STATUS).max(6).optional(),
    assignee: z.string().min(1).max(255).optional().describe("A member's user id, me, or none for unassigned"),
    project_id: id.optional(),
    q: z.string().trim().max(100).optional().describe("Words in the title"),
    limit: z.number().int().min(1).max(30).default(15),
}).strict();

const CREATE = z.object({
    title: z.string().trim().min(1).max(300),
    description: z.string().max(5000).optional().describe("Markdown. Link records as [Label](gp:type/id)"),
    priority: z.number().int().min(0).max(4).optional().describe("0 none, 1 urgent, 2 high, 3 medium, 4 low"),
    assignee: assignee.optional(),
    due_at: isoDate.optional(),
    project_id: id.optional(),
    links: z.array(z.object({ type: z.enum(["lead", "lead_sheet", "campaign", "post", "proposal", "user", "task"]), id }).strict()).max(10).optional(),
}).strict();

const UPDATE = z.object({
    task_id: id,
    status: STATUS.optional(),
    assignee: assignee.nullable().optional().describe("A member's user id, me, or null to unassign"),
    due_at: isoDate.nullable().optional().describe("null clears the due date"),
    priority: z.number().int().min(0).max(4).optional(),
    title: z.string().trim().min(1).max(300).optional(),
}).strict();

const COMMENT = z.object({ task_id: id, body: z.string().trim().min(1).max(4000) }).strict();
const DELETE = z.object({ task_id: id }).strict();

export const listTasksTool: SuiteTool<z.infer<typeof LIST>> = {
    name: "list_tasks", title: "Tasks", tier: "T0", effect: "read", minRole: "viewer",
    description: "List tasks in this workspace, in board order. Filter by status, assignee (me for the person you are talking to) or words in the title.",
    schema: LIST,
    async run(a, ctx) {
        const out = await notFoundAware(() => listTasks(taskCtx(ctx), { status: a.status?.join(","), assignee: a.assignee, project_id: a.project_id, q: a.q, limit: a.limit }));
        return { result: { ok: true, count: out.tasks.length, has_more: !!out.next_cursor, ...untrusted({ tasks: out.tasks.map(taskLine) }) } };
    },
};

export const createTaskTool: SuiteTool<z.infer<typeof CREATE>> = {
    name: "create_task", title: "Task created", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Create a task. Only when the person asked for one. The assignee is notified by the normal task flow.",
    schema: CREATE,
    async run(a, ctx) {
        const task = await notFoundAware(() => createTask(taskCtx(ctx), {
            title: a.title, description_md: a.description, priority: a.priority, assignee_user_id: a.assignee ? asUser(ctx, a.assignee) : undefined,
            due_at: a.due_at ? (new Date(a.due_at.length === 10 ? `${a.due_at}T00:00:00Z` : a.due_at) as any) : undefined, project_id: a.project_id, links: a.links,
        } as any));
        return {
            result: { ok: true, task: taskLine(task) },
            action: {
                summary: `${task.key}: ${clip(task.title, 120)}`, entity: { type: "task", id: task.id, label: task.key }, openUrl: `/tasks?task=${task.id}`,
                undo: { type: "task_delete", task_id: task.id }, noActivity: false,
                details: [{ label: "Status", value: task.status }, ...(task.assignee ? [{ label: "Assignee", value: task.assignee.name }] : []), ...(task.due_at ? [{ label: "Due", value: task.due_at.slice(0, 10) }] : [])],
            },
        };
    },
};

export const updateTaskTool: SuiteTool<z.infer<typeof UPDATE>> = {
    name: "update_task", title: "Task updated", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Change a task's status, assignee, due date, priority or title. Uses the task's latest version, so read it first if the person is unsure which task they mean.",
    schema: UPDATE,
    async run(a, ctx) {
        const c = taskCtx(ctx);
        const before = (await notFoundAware(() => getTaskDetail(c, a.task_id))).task as any;
        const body: any = { version: before.version };
        const undoSet: any = {};
        if (a.status !== undefined) { body.status = a.status; undoSet.status = before.status; }
        if (a.title !== undefined) { body.title = a.title; undoSet.title = before.title; }
        if (a.priority !== undefined) { body.priority = a.priority; undoSet.priority = before.priority; }
        if (a.assignee !== undefined) { body.assignee_user_id = a.assignee === null ? null : asUser(ctx, a.assignee); undoSet.assignee_user_id = before.assignee?.user_id ?? null; }
        if (a.due_at !== undefined) {
            body.due_at = a.due_at === null ? null : new Date(a.due_at.length === 10 ? `${a.due_at}T00:00:00Z` : a.due_at);
            undoSet.due_at = before.due_at ?? null;
        }
        if (Object.keys(undoSet).length === 0) return { result: { ok: false, error: "Nothing to change. Say what to update." } };
        const task = await notFoundAware(() => updateTask(c, a.task_id, body));
        const changed = task.version !== before.version;
        const parts = Object.keys(undoSet).map((k) => k.replace("_user_id", "").replace("_at", ""));
        return {
            result: { ok: true, changed, task: taskLine(task) },
            action: changed ? {
                summary: `${task.key}: updated ${parts.join(", ")}`, entity: { type: "task", id: task.id, label: task.key }, openUrl: `/tasks?task=${task.id}`,
                undo: { type: "task_restore", task_id: task.id, set: undoSet, expect_version: task.version },
                details: [{ label: "Status", value: task.status }, { label: "Assignee", value: task.assignee?.name ?? "Unassigned" }, { label: "Due", value: task.due_at ? task.due_at.slice(0, 10) : "None" }],
            } : undefined,
        };
    },
};

export const commentOnTaskTool: SuiteTool<z.infer<typeof COMMENT>> = {
    name: "comment_on_task", title: "Comment added", tier: "T1", effect: "internal_write", minRole: "member",
    description: "Add a comment to a task as the person you are talking to. Mentions use [Name](gp:user/<id>).",
    schema: COMMENT,
    async run(a, ctx) {
        const c = taskCtx(ctx);
        const comment = await notFoundAware(() => addComment(c, a.task_id, a.body));
        const detail = (await notFoundAware(() => getTaskDetail(c, a.task_id))).task as any;
        return {
            result: { ok: true, comment_id: comment.id },
            action: {
                summary: `Comment on ${detail.key}: ${clip(a.body, 100)}`, entity: { type: "task", id: a.task_id, label: detail.key }, openUrl: `/tasks?task=${a.task_id}`,
                undo: { type: "task_comment_delete", task_id: a.task_id, comment_id: comment.id }, noActivity: false,
            },
        };
    },
};

export const deleteTaskTool: SuiteTool<z.infer<typeof DELETE>> = {
    name: "delete_task", title: "Task deleted", tier: "T1", effect: "internal_write", minRole: "member", destructive: true, confirmLabel: "Delete task", pendingTitle: "Delete this task?",
    description: "Delete a task. This always waits for the person to press Confirm on a card; you cannot confirm it yourself.",
    schema: DELETE,
    confirm: () => "Deleting a task removes it for everyone.",
    async preflight(a, ctx) {
        const t = (await notFoundAware(() => getTaskDetail(taskCtx(ctx), a.task_id))).task as any;
        return { summary: `Delete ${t.key}: ${clip(t.title, 120)}`, entity: { type: "task", id: t.id, label: t.key }, details: [{ label: "Status", value: t.status }] };
    },
    async run(a, ctx) {
        const c = taskCtx(ctx);
        const t = (await notFoundAware(() => getTaskDetail(c, a.task_id))).task as any;
        await notFoundAware(() => deleteTask(c, a.task_id));
        return { result: { ok: true, deleted: t.key }, action: { summary: `Deleted ${t.key}: ${clip(t.title, 100)}`, entity: { type: "task", id: t.id, label: t.key }, noActivity: true } };
    },
};

export const TASK_TOOLS: SuiteTool<any>[] = [listTasksTool, createTaskTool, updateTaskTool, commentOnTaskTool, deleteTaskTool];
export { iso };
