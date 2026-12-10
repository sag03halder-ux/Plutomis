/** Shared pieces of the playbooks services (migration 70): the caller context, errors, roles, small helpers and the workspace settings. */
import { execute, queryOne } from "@plutomis/db";
import type { Violation } from "../../lib/limits-zod.js";
import { PLAYBOOK_LIMITS } from "../../lib/playbooks.js";

export type PbCtx = { workspaceId: string; userId: string; role: string; log?: any };

export class PlaybookError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    data?: Record<string, unknown>;
    constructor(status: number, code: string, message: string, extra: { violations?: Violation[]; data?: Record<string, unknown> } = {}) {
        super(message);
        this.name = "PlaybookError";
        this.status = status;
        this.code = code;
        this.violations = extra.violations;
        this.data = extra.data;
    }
}
export const notFound = (what: string) => new PlaybookError(404, "not_found", `${what} not found`);
export const forbidden = (message: string) => new PlaybookError(403, "forbidden", message);
export const invalid = (field: string, message: string) => new PlaybookError(400, "invalid_request", message, { violations: [{ field, message }] });
export const conflict = (code: string, message: string, data?: Record<string, unknown>) => new PlaybookError(409, code, message, { data });
export const unprocessable = (code: string, message: string, data?: Record<string, unknown>) => new PlaybookError(422, code, message, { data });

export const isAdmin = (ctx: Pick<PbCtx, "role">) => ctx.role === "owner" || ctx.role === "admin";
export const canApprove = (ctx: Pick<PbCtx, "role">) => ctx.role === "owner" || ctx.role === "admin" || ctx.role === "member";
export const requireAdmin = (ctx: PbCtx, what = "do this") => {
    if (!isAdmin(ctx)) throw forbidden(`Only workspace admins and owners can ${what}`);
};
export const requireApprover = (ctx: PbCtx) => {
    if (!canApprove(ctx)) throw forbidden("Viewers can look at playbooks but not approve what they propose");
};
export const permissionsOf = (ctx: Pick<PbCtx, "role">) => ({ role: ctx.role, can_edit: isAdmin(ctx), can_approve: canApprove(ctx) });

export const missingTable = (err: any) => (err?.code === "ER_NO_SUCH_TABLE" || err?.errno === 1146) && /playbook/.test(String(err?.message ?? ""));

export const iso = (d: unknown): string | null => {
    if (!d) return null;
    const v = d instanceof Date ? d : new Date(String(d).includes("T") ? String(d) : `${String(d).replace(" ", "T")}Z`);
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
};
export const ms = (d: unknown): number => {
    const v = iso(d);
    return v ? Date.parse(v) : NaN;
};
export const parseJson = <T>(v: unknown, fallback: T): T => {
    if (v === null || v === undefined || v === "") return fallback;
    if (typeof v !== "string") return v as T;
    try { return JSON.parse(v) as T; } catch { return fallback; }
};
export const dbTime = (t: number) => new Date(t).toISOString().replace("T", " ").replace("Z", "");
export const marks = (n: number) => Array(n).fill("?").join(",");
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

// ---------------------------------------------------------------------------------------------------------------------
// Settings: kill switch, daily cap, quiet window
// ---------------------------------------------------------------------------------------------------------------------

export type PlaybookSettings = { kill_switch: boolean; daily_cap: number; quiet_start: number | null; quiet_end: number | null; timezone: string };
export const DEFAULT_SETTINGS: PlaybookSettings = { kill_switch: false, daily_cap: PLAYBOOK_LIMITS.daily_cap.default, quiet_start: null, quiet_end: null, timezone: "UTC" };

export async function getSettings(workspaceId: string): Promise<PlaybookSettings> {
    const r = (await queryOne(`SELECT * FROM playbook_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId])) as any;
    if (!r) return { ...DEFAULT_SETTINGS };
    return {
        kill_switch: Boolean(r.kill_switch), daily_cap: Number(r.daily_cap), quiet_start: r.quiet_start === null ? null : Number(r.quiet_start), quiet_end: r.quiet_end === null ? null : Number(r.quiet_end), timezone: String(r.timezone || "UTC"),
    };
}

export async function updateSettings(ctx: PbCtx, body: Partial<PlaybookSettings>): Promise<PlaybookSettings> {
    requireAdmin(ctx, "change the playbook settings");
    const cur = await getSettings(ctx.workspaceId);
    const next: PlaybookSettings = { ...cur, ...Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) } as PlaybookSettings;
    if ((next.quiet_start === null) !== (next.quiet_end === null)) throw invalid("quiet_start", "Set both the start and the end of the quiet window, or neither");
    try {
        new Intl.DateTimeFormat("en-GB", { timeZone: next.timezone });
    } catch {
        throw invalid("timezone", "That is not a time zone name such as Europe/Berlin");
    }
    await execute(
        `INSERT INTO playbook_settings (workspace_id, kill_switch, daily_cap, quiet_start, quiet_end, timezone, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE kill_switch = VALUES(kill_switch), daily_cap = VALUES(daily_cap), quiet_start = VALUES(quiet_start), quiet_end = VALUES(quiet_end), timezone = VALUES(timezone), updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, next.kill_switch ? 1 : 0, next.daily_cap, next.quiet_start, next.quiet_end, next.timezone, ctx.userId],
    );
    return getSettings(ctx.workspaceId);
}

/** Access to hidden people: a member never sees a playbook action about a hidden person. SQL condition for an alias of playbook_actions. */
export function visibleActionSql(ctx: Pick<PbCtx, "role">, a = "pa"): string {
    if (isAdmin(ctx)) return "1=1";
    return `(NOT EXISTS (SELECT 1 FROM people hp WHERE hp.workspace_id = ${a}.workspace_id AND hp.id = ${a}.person_id AND hp.hidden = 1)
      AND NOT EXISTS (SELECT 1 FROM leads hl JOIN people hp2 ON hp2.workspace_id = hl.workspace_id AND hp2.id = hl.person_id WHERE hl.workspace_id = ${a}.workspace_id AND hl.id = ${a}.lead_id AND hp2.hidden = 1))`;
}
