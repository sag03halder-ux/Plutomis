/**
 * Pluto settings and the daily model call budget (migration 69).
 *
 *   - one row per workspace; no row means the defaults (name "Pluto", on, 300 calls a day, every domain on suggest, AI-created marking on, Efficient mode off)
 *   - viewers and members read; only owners and admins change it
 *   - the kill switch and the budget are enforced HERE on the server (chat route, plan runner); the page only shows them
 *   - budget counter: copilot_usage, one row per workspace per UTC day
 */
import { z } from "zod";
import {
    COPILOT_BUDGET, COPILOT_DOMAINS, COPILOT_MODES, COPILOT_NAME_MAX, COPILOT_NAME_RE, defaultCopilotSettings, parseModes, type CopilotDomain, type CopilotSettings,
} from "../../lib/copilot.js";
import { realDb, type Db } from "../business-profile/profile.service.js";
import type { Violation } from "../../lib/limits-zod.js";

export class CopilotError extends Error {
    status: number;
    code: string;
    violations?: Violation[];
    constructor(status: number, code: string, message: string, violations?: Violation[]) {
        super(message);
        this.name = "CopilotError";
        this.status = status;
        this.code = code;
        this.violations = violations;
    }
}

export type CopilotCtx = { workspaceId: string; userId: string; role: string; log?: any };

const rowToSettings = (r: any): CopilotSettings => ({
    name: String(r.name),
    enabled: !!Number(r.enabled),
    daily_call_budget: Number(r.daily_call_budget),
    modes: parseModes(r.modes_json),
    ai_marking: !!Number(r.ai_marking),
    efficient_mode: !!Number(r.efficient_mode ?? 0), // migration 107; a database without it reads as off
    revision: Number(r.revision),
    exists: true,
});

export async function loadSettings(db: Db, workspaceId: string): Promise<CopilotSettings> {
    try {
        const r = await db.queryOne(`SELECT * FROM copilot_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]);
        return r ? rowToSettings(r) : defaultCopilotSettings();
    } catch (err: any) {
        if (err?.code === "ER_NO_SUCH_TABLE") return defaultCopilotSettings(); // migration 69 not applied yet: Pluto runs with its defaults
        throw err;
    }
}

export const settingsPatch = z.object({
    name: z.string().trim().min(1, "name is required").max(COPILOT_NAME_MAX, `name can be at most ${COPILOT_NAME_MAX} characters`).regex(COPILOT_NAME_RE, "name can use letters, numbers, spaces and . _ ' -").optional(),
    enabled: z.boolean().optional(),
    daily_call_budget: z.number({ invalid_type_error: `daily_call_budget is a whole number from ${COPILOT_BUDGET.min} to ${COPILOT_BUDGET.max}` })
        .int(`daily_call_budget is a whole number from ${COPILOT_BUDGET.min} to ${COPILOT_BUDGET.max}`)
        .min(COPILOT_BUDGET.min, `daily_call_budget is a whole number from ${COPILOT_BUDGET.min} to ${COPILOT_BUDGET.max}`)
        .max(COPILOT_BUDGET.max, `daily_call_budget is a whole number from ${COPILOT_BUDGET.min} to ${COPILOT_BUDGET.max}`).optional(),
    modes: z.record(z.enum(COPILOT_DOMAINS), z.enum(COPILOT_MODES)).optional(),
    ai_marking: z.boolean().optional(),
    efficient_mode: z.boolean().optional(),
}).strict();
export type SettingsPatch = z.infer<typeof settingsPatch>;

export async function saveSettings(db: Db, ctx: CopilotCtx, rawPatch: unknown, expectRevision?: number | null): Promise<CopilotSettings> {
    if (ctx.role !== "owner" && ctx.role !== "admin") throw new CopilotError(403, "forbidden", "Only workspace owners and admins can change Pluto settings.");
    const parsed = settingsPatch.safeParse(rawPatch ?? {});
    if (!parsed.success) {
        const violations = parsed.error.issues.map((i) => ({ field: i.path.join(".") || "request", message: i.code === "unrecognized_keys" ? `${i.keys.join(", ")} is not a setting you can change` : i.message }));
        throw new CopilotError(400, "invalid_request", violations.map((v) => v.message).join("; "), violations);
    }
    const patch = parsed.data;
    const current = await loadSettings(db, ctx.workspaceId);
    if (current.exists && expectRevision !== undefined && expectRevision !== null && expectRevision !== current.revision) throw new CopilotError(409, "stale", "Pluto settings were changed by someone else. Reload to see them.");
    const next: CopilotSettings = {
        ...current,
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.daily_call_budget !== undefined ? { daily_call_budget: patch.daily_call_budget } : {}),
        ...(patch.ai_marking !== undefined ? { ai_marking: patch.ai_marking } : {}),
        ...(patch.efficient_mode !== undefined ? { efficient_mode: patch.efficient_mode } : {}),
        modes: { ...current.modes, ...(patch.modes ?? {}) } as Record<CopilotDomain, any>,
    };
    // efficient_mode lives in a column added by migration 107: it is only written when the request changes it, so saving the other settings still
    // works on a database that does not have the column yet
    const withEfficient = patch.efficient_mode !== undefined;
    try {
        await db.execute(
            `INSERT INTO copilot_settings (workspace_id, name, enabled, daily_call_budget, modes_json, ai_marking, ${withEfficient ? "efficient_mode, " : ""}revision, updated_by) VALUES (?, ?, ?, ?, ?, ?, ${withEfficient ? "?, " : ""}1, ?)
             ON DUPLICATE KEY UPDATE name = VALUES(name), enabled = VALUES(enabled), daily_call_budget = VALUES(daily_call_budget), modes_json = VALUES(modes_json), ai_marking = VALUES(ai_marking),${withEfficient ? " efficient_mode = VALUES(efficient_mode)," : ""}
               revision = revision + 1, updated_by = VALUES(updated_by)`,
            [ctx.workspaceId, next.name, next.enabled ? 1 : 0, next.daily_call_budget, JSON.stringify(next.modes), next.ai_marking ? 1 : 0, ...(withEfficient ? [next.efficient_mode ? 1 : 0] : []), ctx.userId],
        );
    } catch (err: any) {
        if (withEfficient && (err?.code === "ER_BAD_FIELD_ERROR" || err?.errno === 1054) && /efficient_mode/.test(String(err?.message))) {
            throw new CopilotError(503, "migration_missing", "Efficient mode needs database migration 107.");
        }
        throw err;
    }
    return loadSettings(db, ctx.workspaceId);
}

// ---- budget -------------------------------------------------------------------------------------------------------------------------------

export type Usage = { used: number; budget: number; remaining: number; exhausted: boolean; resets_at: string };

const nextUtcMidnight = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString();

export async function loadUsage(db: Db, workspaceId: string, budget: number, now = new Date()): Promise<Usage> {
    let used = 0;
    try {
        const r = await db.queryOne(`SELECT calls FROM copilot_usage WHERE workspace_id = ? AND day = UTC_DATE() LIMIT 1`, [workspaceId]);
        used = Number(r?.calls ?? 0);
    } catch (err: any) {
        if (err?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
    return { used, budget, remaining: Math.max(0, budget - used), exhausted: used >= budget, resets_at: nextUtcMidnight(now) };
}

/** Counts one model call against today's budget. Returns false (and counts nothing) when the budget is used up. */
export async function consumeModelCall(db: Db, workspaceId: string, budget: number): Promise<boolean> {
    const u = await loadUsage(db, workspaceId, budget);
    if (u.exhausted) return false;
    await db.execute(`INSERT INTO copilot_usage (workspace_id, day, calls) VALUES (?, UTC_DATE(), 1) ON DUPLICATE KEY UPDATE calls = calls + 1`, [workspaceId]);
    return true;
}

/** What the chat route and the plan runner call before any work: the kill switch and the budget, enforced on the server. */
export async function assertCopilotAvailable(db: Db, workspaceId: string): Promise<{ settings: CopilotSettings; usage: Usage }> {
    const settings = await loadSettings(db, workspaceId);
    if (!settings.enabled) throw new CopilotError(403, "copilot_disabled", `${settings.name} is switched off for this workspace. An owner or admin can switch it on in Settings > Pluto.`);
    const usage = await loadUsage(db, workspaceId, settings.daily_call_budget);
    if (usage.exhausted) throw new CopilotError(429, "copilot_budget_exhausted", `${settings.name} used today's model call budget (${settings.daily_call_budget}). It resets at 00:00 UTC, or an owner or admin can raise the budget in Settings > Pluto.`);
    return { settings, usage };
}

export { realDb };
