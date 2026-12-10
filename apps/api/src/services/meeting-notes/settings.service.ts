/** Workspace settings (monthly minutes cap, retention) and the monthly usage counter. */
import { execute, query, queryOne } from "@plutomis/db";
import { CONSENT_VERSION, MN_LIMITS, periodOf } from "../../lib/meeting-notes.js";
import { capReached } from "./errors.js";
import { DEFAULT_ACTION_SETTINGS, normalizeActionSettings, type ActionSettings } from "../../lib/meeting-note-actions.js";

export type MeetingNotesSettings = { monthly_minutes_cap: number; retention_days: number | null; allow_other_recordings: boolean; allow_auto_record: boolean; actions: ActionSettings };

export async function getSettings(workspaceId: string): Promise<MeetingNotesSettings> {
    const row = await queryOne<any>(`SELECT monthly_minutes_cap, retention_days, allow_other_recordings, allow_auto_record, actions_json FROM meeting_notes_settings WHERE workspace_id = ?`, [workspaceId]);
    if (!row) return { monthly_minutes_cap: MN_LIMITS.defaultMonthlyMinutes, retention_days: MN_LIMITS.defaultRetentionDays, allow_other_recordings: false, allow_auto_record: false, actions: { ...DEFAULT_ACTION_SETTINGS } };
    let actions: unknown = null;
    try {
        actions = row.actions_json ? JSON.parse(row.actions_json) : null;
    } catch {
        actions = null;
    }
    return { monthly_minutes_cap: Number(row.monthly_minutes_cap), retention_days: row.retention_days === null ? null : Number(row.retention_days), allow_other_recordings: Number(row.allow_other_recordings) === 1, allow_auto_record: Number(row.allow_auto_record) === 1, actions: normalizeActionSettings(actions) };
}

export async function putSettings(workspaceId: string, userId: string, patch: { monthly_minutes_cap?: number; retention_days?: number | null; allow_other_recordings?: boolean; allow_auto_record?: boolean; actions?: Partial<ActionSettings> }): Promise<MeetingNotesSettings> {
    const cur = await getSettings(workspaceId);
    const next = {
        monthly_minutes_cap: patch.monthly_minutes_cap ?? cur.monthly_minutes_cap,
        retention_days: patch.retention_days === undefined ? cur.retention_days : patch.retention_days,
        allow_other_recordings: patch.allow_other_recordings ?? cur.allow_other_recordings,
        allow_auto_record: patch.allow_auto_record ?? cur.allow_auto_record,
        actions: normalizeActionSettings({ ...cur.actions, ...(patch.actions ?? {}) }),
    };
    await execute(
        `INSERT INTO meeting_notes_settings (workspace_id, monthly_minutes_cap, retention_days, allow_other_recordings, allow_auto_record, actions_json, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE monthly_minutes_cap = VALUES(monthly_minutes_cap), retention_days = VALUES(retention_days), allow_other_recordings = VALUES(allow_other_recordings), allow_auto_record = VALUES(allow_auto_record), actions_json = VALUES(actions_json), updated_by = VALUES(updated_by)`,
        [workspaceId, next.monthly_minutes_cap, next.retention_days, next.allow_other_recordings ? 1 : 0, next.allow_auto_record ? 1 : 0, JSON.stringify(next.actions), userId],
    );
    return next;
}

export async function usedSeconds(workspaceId: string, now = Date.now()): Promise<number> {
    const row = await queryOne<any>(`SELECT seconds_used FROM meeting_notes_usage WHERE workspace_id = ? AND period = ?`, [workspaceId, periodOf(now)]);
    return row ? Number(row.seconds_used) : 0;
}

export async function addUsage(workspaceId: string, seconds: number, now = Date.now()): Promise<void> {
    const s = Math.max(0, Math.round(seconds));
    if (s === 0) return;
    await execute(
        `INSERT INTO meeting_notes_usage (workspace_id, period, seconds_used) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE seconds_used = seconds_used + VALUES(seconds_used)`,
        [workspaceId, periodOf(now), s],
    );
}

export async function usageSummary(workspaceId: string, now = Date.now()) {
    const [settings, used] = await Promise.all([getSettings(workspaceId), usedSeconds(workspaceId, now)]);
    return { period: periodOf(now), used_minutes: Math.ceil(used / 60), cap_minutes: settings.monthly_minutes_cap, retention_days: settings.retention_days };
}

/** Throws the 402 when the month's minutes (plus what the current recording already holds, in ms) reach the cap. */
export async function assertWithinCap(workspaceId: string, extraMs = 0, now = Date.now()): Promise<void> {
    const [settings, used] = await Promise.all([getSettings(workspaceId), usedSeconds(workspaceId, now)]);
    const totalSeconds = used + extraMs / 1000;
    if (settings.monthly_minutes_cap === 0 || totalSeconds >= settings.monthly_minutes_cap * 60) throw capReached(Math.ceil(totalSeconds / 60), settings.monthly_minutes_cap);
}

export async function workspacesWithRetention(): Promise<{ workspace_id: string; retention_days: number }[]> {
    const rows = await query<any>(`SELECT workspace_id, retention_days FROM meeting_notes_settings WHERE retention_days IS NOT NULL`);
    return rows.map((r) => ({ workspace_id: r.workspace_id, retention_days: Number(r.retention_days) }));
}

export async function hasConsent(workspaceId: string, userId: string): Promise<boolean> {
    return !!(await queryOne<any>(`SELECT 1 AS x FROM meeting_notes_consents WHERE workspace_id = ? AND user_id = ? AND version = ?`, [workspaceId, userId, CONSENT_VERSION]));
}

/** Records that this person accepted the current disclosure (once per version; accepting again keeps the first time). */
export async function acceptConsent(workspaceId: string, userId: string, deviceId: string | null = null): Promise<void> {
    await execute(`INSERT IGNORE INTO meeting_notes_consents (workspace_id, user_id, version, device_id) VALUES (?, ?, ?, ?)`, [workspaceId, userId, CONSENT_VERSION, deviceId]);
}
