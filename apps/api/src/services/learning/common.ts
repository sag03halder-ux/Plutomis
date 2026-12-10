/** Shared pieces of the learning loop (migration 72): the caller context, errors, roles, JSON and time helpers, the missing table check. */
import type { Violation } from "../../lib/limits-zod.js";
export { iso, parseJson, dbTime } from "../brain-check/common.js";

export type LearningCtx = { workspaceId: string; userId: string; role: string; log?: any };

export class LearningError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    data?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "LearningError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.data = extra.data;
    }
}
export const notFound = (what: string) => new LearningError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new LearningError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new LearningError(400, "invalid_request", message, { violations: [{ field, message }] });
export const conflict = (code: string, message: string, data?: Record<string, unknown>) => new LearningError(409, code, message, { data });

export const isAdmin = (ctx: Pick<LearningCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";
export const canRun = (ctx: Pick<LearningCtx, "role">) => ctx.role === "owner" || ctx.role === "admin" || ctx.role === "member";
export const requireAdmin = (ctx: LearningCtx, what = "do this") => {
    if (!isAdmin(ctx)) throw forbidden(`Only workspace admins and owners can ${what}`);
};
export const requireMember = (ctx: LearningCtx, what = "do this") => {
    if (!canRun(ctx)) throw forbidden(`Viewers can read this but cannot ${what}`);
};
/** Members dismiss and scan; admins and owners accept and configure. */
export const permissionsOf = (ctx: Pick<LearningCtx, "role">) => ({ role: ctx.role, can_dismiss: canRun(ctx), can_scan: canRun(ctx), can_accept: isAdmin(ctx), can_configure: isAdmin(ctx) });

export const missingTable = (err: any) =>
    (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /learning_|improvement_proposals|experiment|ai_quality_runs/.test(String(err?.message ?? ""));

export const dayKey = (d: unknown): string => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d ?? "").slice(0, 10));
export const num = (v: unknown) => Number(v ?? 0) || 0;
