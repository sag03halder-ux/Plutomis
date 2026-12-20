/** Shared types and helpers of the proactive Pluto services (migration 71). */
import type { Violation } from "../../lib/limits-zod.js";
import type { Db } from "../business-profile/profile.service.js";

export type { Db };
export type ProCtx = { workspaceId: string; userId: string; role: string; log?: any; queues?: any };

export class ProactiveError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    constructor(status: number, code: string, message: string, violations?: Violation[]) {
        super(message);
        this.name = "ProactiveError";
        this.status = status;
        this.code = code;
        this.violations = violations;
    }
}
export const notFound = (what: string) => new ProactiveError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new ProactiveError(403, "forbidden", message);
export const invalid = (violations: { field: string; message: string }[]) => new ProactiveError(400, "invalid_request", violations.map((v) => v.message).join("; "), violations as Violation[]);

export const isAdmin = (ctx: Pick<ProCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";

export const iso = (d: unknown): string | null => {
    if (!d) return null;
    const v = d instanceof Date ? d : new Date(String(d).includes("T") ? String(d) : `${String(d).replace(" ", "T")}Z`);
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
};
export const parseJson = <T>(v: unknown, fallback: T): T => {
    if (v == null || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try {
        return JSON.parse(v) as T;
    } catch {
        return fallback;
    }
};
export const num = (v: unknown) => Number(v ?? 0) || 0;
export const toDb = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");
export const missingTable = (err: any) => err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146;
export const missingColumn = (err: any) => err?.code === "ER_BAD_FIELD_ERROR" || err?.errno === 1054;

/** A source whose table or column does not exist yet (its migration is not applied) counts as empty; any other failure is thrown. */
export async function optional<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
        return await fn();
    } catch (err: any) {
        if (missingTable(err) || missingColumn(err)) return fallback;
        throw err;
    }
}

export const migrationMissing = (err: any) => missingTable(err) && /copilot_(briefings|user_prefs|alert|setup|interviews)/.test(String(err?.message ?? ""));
