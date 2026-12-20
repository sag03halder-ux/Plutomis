/**
 * Preferences of the proactive Pluto (migration 71).
 *   per person   briefing cadence, hour, time zone, quiet days, bell, whether the setup card on Today was closed (copilot_user_prefs)
 *   per workspace  the alert switches and thresholds (copilot_alert_settings), changed by owners and admins only
 * No row means the defaults. Every value is validated against the registry (lib/proactive.ts, lib/proactive-alerts.ts) and the server is the only judge.
 */
import { DEFAULT_PREFS, checkPrefsPatch, parseQuietDays, type UserPrefs } from "../../lib/proactive.js";
import { checkAlertPatch, mergeAlertConfig, readAlertConfig, type AlertConfig } from "../../lib/proactive-alerts.js";
import { ProactiveError, forbidden, invalid, isAdmin, optional, type Db, type ProCtx } from "./common.js";

export const defaultPrefs = (): UserPrefs => ({ ...DEFAULT_PREFS, quiet_days: [...DEFAULT_PREFS.quiet_days], setup_card_closed: false });

const rowToPrefs = (r: any): UserPrefs => ({
    briefing_cadence: r.briefing_cadence, briefing_hour: Number(r.briefing_hour), tz: String(r.tz), quiet_days: parseQuietDays(r.quiet_days_json), bell: !!Number(r.bell), setup_card_closed: !!r.setup_card_closed_at,
});

export async function loadPrefs(db: Db, workspaceId: string, userId: string): Promise<UserPrefs & { exists: boolean }> {
    const r = await optional(() => db.queryOne(`SELECT * FROM copilot_user_prefs WHERE workspace_id = ? AND user_id = ? LIMIT 1`, [workspaceId, userId]), null);
    return r ? { ...rowToPrefs(r), exists: true } : { ...defaultPrefs(), exists: false };
}

export async function savePrefs(db: Db, ctx: ProCtx, raw: unknown): Promise<UserPrefs> {
    if (ctx.role === "viewer") throw forbidden("Viewers do not get briefings.");
    const checked = checkPrefsPatch(raw ?? {});
    if (!checked.ok) throw invalid(checked.violations);
    const cur = await loadPrefs(db, ctx.workspaceId, ctx.userId);
    const next = { ...cur, ...checked.patch };
    await db.execute(
        `INSERT INTO copilot_user_prefs (workspace_id, user_id, briefing_cadence, briefing_hour, tz, quiet_days_json, bell) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE briefing_cadence = VALUES(briefing_cadence), briefing_hour = VALUES(briefing_hour), tz = VALUES(tz), quiet_days_json = VALUES(quiet_days_json), bell = VALUES(bell)`,
        [ctx.workspaceId, ctx.userId, next.briefing_cadence, next.briefing_hour, next.tz, JSON.stringify(next.quiet_days), next.bell ? 1 : 0],
    );
    return loadPrefs(db, ctx.workspaceId, ctx.userId);
}

/** The person closed (or reopened) the setup card on Today. Only they see the effect. */
export async function setSetupCardClosed(db: Db, ctx: ProCtx, closed: boolean): Promise<void> {
    await db.execute(
        `INSERT INTO copilot_user_prefs (workspace_id, user_id, setup_card_closed_at) VALUES (?, ?, ${closed ? "NOW(3)" : "NULL"})
         ON DUPLICATE KEY UPDATE setup_card_closed_at = ${closed ? "NOW(3)" : "NULL"}`,
        [ctx.workspaceId, ctx.userId],
    );
}

// ---- alert settings (workspace) -----------------------------------------------------------------------------------------------------

export async function loadAlertConfig(db: Db, workspaceId: string): Promise<AlertConfig & { revision: number; exists: boolean }> {
    const r = await optional(() => db.queryOne(`SELECT config_json, revision FROM copilot_alert_settings WHERE workspace_id = ? LIMIT 1`, [workspaceId]), null);
    return { ...readAlertConfig(r?.config_json), revision: Number(r?.revision ?? 0), exists: !!r };
}

export async function saveAlertConfig(db: Db, ctx: ProCtx, raw: unknown, expectRevision?: number | null): Promise<AlertConfig & { revision: number; exists: boolean }> {
    if (!isAdmin(ctx)) throw forbidden("Only workspace owners and admins can change the alert settings.");
    const checked = checkAlertPatch(raw ?? {});
    if (!checked.ok) throw invalid(checked.violations);
    const cur = await loadAlertConfig(db, ctx.workspaceId);
    if (cur.exists && expectRevision !== undefined && expectRevision !== null && expectRevision !== cur.revision) throw new ProactiveError(409, "stale", "The alert settings were changed by someone else. Reload to see them.");
    const next = mergeAlertConfig(cur, checked.patch);
    await db.execute(
        `INSERT INTO copilot_alert_settings (workspace_id, config_json, revision, updated_by) VALUES (?, ?, 1, ?)
         ON DUPLICATE KEY UPDATE config_json = VALUES(config_json), revision = revision + 1, updated_by = VALUES(updated_by)`,
        [ctx.workspaceId, JSON.stringify(next), ctx.userId],
    );
    return loadAlertConfig(db, ctx.workspaceId);
}
