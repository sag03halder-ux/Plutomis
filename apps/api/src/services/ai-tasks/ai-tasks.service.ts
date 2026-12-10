/**
 * AI tasks that outlive the page. "Compile from my SOPs" and "Read my SOPs" take minutes. They used to be one request the browser waited on, so a
 * refresh lost both the spinner and the answer. Now the browser only STARTS a task; the server runs it and keeps one row (ai_tasks, migration 106) with
 * its stage and its result, and the page asks for the latest row of a kind, so a refresh shows what is running or what it found.
 *
 *   - One running task per workspace and kind: a second start returns the running one (nothing is paid for twice).
 *   - The task runs inside this server process. It writes a heartbeat every 15 s. A task whose heartbeat stopped for 90 s, or that was running when the
 *     server started, is marked failed ("interrupted"), so nothing stays "running" for ever. The jobs change nothing until they finish, so running
 *     one again is safe.
 *   - What each kind may do is decided by the kind's own service (who may run it, its model budget): this file only keeps the record.
 */
import { randomUUID } from "node:crypto";
import { execute, queryOne } from "@plutomis/db";

export const STALE_SECONDS = 90;
export const HEARTBEAT_MS = 15_000;
const RESULT_MAX_CHARS = 400_000;
const INTERRUPTED = "This was interrupted before it finished (the server restarted). Nothing was changed. Run it again.";

export type TaskStatus = "running" | "done" | "failed";
export type StageNote = { stage: string; at: string; detail?: string };
export type TaskView = {
    id: string; kind: string; status: TaskStatus; stage: string | null; stages: StageNote[]; params: Record<string, unknown>;
    result: unknown | null; error: { code: string | null; message: string; status: number | null } | null;
    created_at: string; updated_at: string; finished_at: string | null;
};
export type TaskCtx = { workspaceId: string; userId: string; role?: string; log?: any };
export type Report = (stage: string, detail?: string) => Promise<void>;
export type TaskRunner = (report: Report) => Promise<unknown>;

const iso = (v: unknown) => (v ? new Date(v as any).toISOString() : null);
const parse = <T>(s: unknown, fallback: T): T => { try { return s ? (JSON.parse(String(s)) as T) : fallback; } catch { return fallback; } };

export function viewOf(r: any): TaskView {
    return {
        id: String(r.id), kind: String(r.kind), status: r.status, stage: r.stage ?? null, stages: parse<StageNote[]>(r.stages_json, []), params: parse<Record<string, unknown>>(r.params_json, {}),
        result: r.status === "done" ? parse<unknown>(r.result_json, null) : null,
        error: r.status === "failed" ? { code: r.error_code ?? null, message: String(r.error_message ?? INTERRUPTED), status: r.error_status === null || r.error_status === undefined ? null : Number(r.error_status) } : null,
        created_at: iso(r.created_at)!, updated_at: iso(r.updated_at)!, finished_at: iso(r.finished_at),
    };
}

/** A task whose heartbeat stopped is not "running": it is failed so the person can run it again. */
export async function sweepStale(workspaceId: string): Promise<void> {
    await execute(
        `UPDATE ai_tasks SET status = 'failed', active_key = NULL, error_code = 'interrupted', error_message = ?, finished_at = NOW(3)
          WHERE workspace_id = ? AND status = 'running' AND updated_at < (NOW(3) - INTERVAL ${STALE_SECONDS} SECOND)`,
        [INTERRUPTED, workspaceId],
    );
}

/** At server start nothing can still be running here: every "running" row belonged to the process that just ended. */
export async function failInterruptedAtBoot(): Promise<number> {
    const r: any = await execute(`UPDATE ai_tasks SET status = 'failed', active_key = NULL, error_code = 'interrupted', error_message = ?, finished_at = NOW(3) WHERE status = 'running'`, [INTERRUPTED]);
    return Number(r?.affectedRows ?? 0);
}

export async function latestTask(ctx: TaskCtx, kind: string): Promise<TaskView | null> {
    await sweepStale(ctx.workspaceId);
    const r = await queryOne(`SELECT * FROM ai_tasks WHERE workspace_id = ? AND kind = ? AND dismissed_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`, [ctx.workspaceId, kind]);
    return r ? viewOf(r) : null;
}

export async function getTask(ctx: TaskCtx, id: string): Promise<TaskView | null> {
    await sweepStale(ctx.workspaceId);
    const r = await queryOne(`SELECT * FROM ai_tasks WHERE workspace_id = ? AND id = ? LIMIT 1`, [ctx.workspaceId, id]);
    return r ? viewOf(r) : null;
}

/** Hide a finished task (the result card goes away; the work it did stays). A running task cannot be dismissed. */
export async function dismissTask(ctx: TaskCtx, id: string): Promise<boolean> {
    const r: any = await execute(`UPDATE ai_tasks SET dismissed_at = NOW(3) WHERE workspace_id = ? AND id = ? AND status <> 'running' AND dismissed_at IS NULL`, [ctx.workspaceId, id]);
    return Number(r?.affectedRows ?? 0) > 0;
}

export async function startTask(ctx: TaskCtx, kind: string, params: Record<string, unknown>, runner: TaskRunner): Promise<{ task: TaskView; started: boolean }> {
    await sweepStale(ctx.workspaceId);
    const id = randomUUID();
    try {
        await execute(`INSERT INTO ai_tasks (id, workspace_id, kind, status, active_key, params_json, created_by) VALUES (?, ?, ?, 'running', 'running', ?, ?)`, [id, ctx.workspaceId, kind, JSON.stringify(params), ctx.userId]);
    } catch (err: any) {
        if (err?.code === "ER_DUP_ENTRY" || err?.errno === 1062) {
            const running = await queryOne(`SELECT * FROM ai_tasks WHERE workspace_id = ? AND kind = ? AND status = 'running' ORDER BY created_at DESC LIMIT 1`, [ctx.workspaceId, kind]);
            if (running) return { task: viewOf(running), started: false };
        }
        throw err;
    }
    void runTask(ctx, id, runner);
    return { task: viewOf(await queryOne(`SELECT * FROM ai_tasks WHERE id = ?`, [id])), started: true };
}

async function runTask(ctx: TaskCtx, id: string, runner: TaskRunner): Promise<void> {
    const stages: StageNote[] = [];
    const beat = setInterval(() => { void execute(`UPDATE ai_tasks SET updated_at = NOW(3) WHERE id = ? AND status = 'running'`, [id]).catch(() => undefined); }, HEARTBEAT_MS);
    beat.unref?.();
    const report: Report = async (stage, detail) => {
        stages.push({ stage, at: new Date().toISOString(), ...(detail ? { detail: detail.slice(0, 200) } : {}) });
        await execute(`UPDATE ai_tasks SET stage = ?, stages_json = ?, updated_at = NOW(3) WHERE id = ? AND status = 'running'`, [stage.slice(0, 40), JSON.stringify(stages), id]).catch(() => undefined);
    };
    try {
        const out = await runner(report);
        let json = JSON.stringify(out ?? null);
        if (json.length > RESULT_MAX_CHARS) json = JSON.stringify({ truncated: true });
        await execute(`UPDATE ai_tasks SET status = 'done', active_key = NULL, result_json = ?, stage = NULL, finished_at = NOW(3), updated_at = NOW(3) WHERE id = ?`, [json, id]);
    } catch (err: any) {
        const known = typeof err?.status === "number" && typeof err?.code === "string";
        if (!known) ctx.log?.error?.({ err, taskId: id }, "[ai-tasks] task failed");
        await execute(
            `UPDATE ai_tasks SET status = 'failed', active_key = NULL, error_code = ?, error_message = ?, error_status = ?, finished_at = NOW(3), updated_at = NOW(3) WHERE id = ?`,
            [known ? String(err.code).slice(0, 60) : "failed", (known ? String(err.message) : "Something went wrong on our side. Nothing was changed. Try again in a few minutes.").slice(0, 600), known ? err.status : 500, id],
        ).catch(() => undefined);
    } finally {
        clearInterval(beat);
    }
}
