/** Shared pieces of the Company Brain P2 services (migration 68): the caller context, errors, roles and the missing table check. */
import type { Violation } from "../../lib/limits-zod.js";

export type BrainCtx = { workspaceId: string; userId: string; role: string; log?: any };

export class BrainError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    data?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "BrainError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.data = extra.data;
    }
}
export const notFound = (what: string) => new BrainError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new BrainError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new BrainError(400, "invalid_request", message, { violations: [{ field, message }] });
export const conflict = (code: string, message: string, data?: Record<string, unknown>) => new BrainError(409, code, message, { data });

export const isAdmin = (ctx: Pick<BrainCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";
export const canRun = (ctx: Pick<BrainCtx, "role">) => ctx.role === "owner" || ctx.role === "admin" || ctx.role === "member";
export const requireAdmin = (ctx: BrainCtx, what = "do this") => {
    if (!isAdmin(ctx)) throw forbidden(`Only workspace admins and owners can ${what}`);
};
export const requireRunner = (ctx: BrainCtx) => {
    if (!canRun(ctx)) throw forbidden("Viewers can read the Brain check but not run it");
};

export const permissionsOf = (ctx: Pick<BrainCtx, "role">) => ({ role: ctx.role, can_run: canRun(ctx), can_apply: isAdmin(ctx), can_configure: isAdmin(ctx) });

export const missingTable = (err: any) => (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /brain_|profile_proposals/.test(String(err?.message ?? ""));

export const iso = (d: unknown): string | null => {
    if (!d) return null;
    const v = d instanceof Date ? d : new Date(String(d).includes("T") ? String(d) : `${String(d).replace(" ", "T")}Z`);
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
};
export const parseJson = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try { return JSON.parse(v) as T; } catch { return fallback; }
};
export const dbTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
