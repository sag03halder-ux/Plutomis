/** Push preferences (migration 92: push_preferences): which categories are on, and the person's quiet hours in their own time zone. One row per user. */
import { execute, queryOne } from "@plutomis/db";
import { DEFAULT_PUSH_CATEGORIES, DEFAULT_TIMEZONE, normalizeCategories, type PushCategories } from "../../lib/mobile-push.js";

export type PushPreferences = {
    categories: PushCategories;
    quiet_hours_start: string | null;
    quiet_hours_end: string | null;
    timezone: string;
    updated_at: string | null;
};

export type PushPreferencesPatch = {
    categories?: Partial<PushCategories>;
    quiet_hours_start?: string | null;
    quiet_hours_end?: string | null;
    timezone?: string;
};

export const defaultPreferences = (): PushPreferences => ({
    categories: { ...DEFAULT_PUSH_CATEGORIES },
    quiet_hours_start: null,
    quiet_hours_end: null,
    timezone: DEFAULT_TIMEZONE,
    updated_at: null,
});

function toIso(v: unknown): string | null {
    if (!v) return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export async function getPreferences(userId: string): Promise<PushPreferences> {
    const row = (await queryOne(`SELECT categories, quiet_hours_start, quiet_hours_end, timezone, updated_at FROM push_preferences WHERE user_id = ? LIMIT 1`, [userId])) as any;
    if (!row) return defaultPreferences();
    return {
        categories: normalizeCategories(row.categories),
        quiet_hours_start: row.quiet_hours_start ?? null,
        quiet_hours_end: row.quiet_hours_end ?? null,
        timezone: row.timezone || DEFAULT_TIMEZONE,
        updated_at: toIso(row.updated_at),
    };
}

/** Merges the patch over what is stored (or the defaults) and saves it. Only the keys sent change. */
export async function savePreferences(userId: string, patch: PushPreferencesPatch): Promise<PushPreferences> {
    const current = await getPreferences(userId);
    const next: PushPreferences = {
        categories: { ...current.categories, ...(patch.categories ?? {}) },
        quiet_hours_start: patch.quiet_hours_start !== undefined ? patch.quiet_hours_start : current.quiet_hours_start,
        quiet_hours_end: patch.quiet_hours_end !== undefined ? patch.quiet_hours_end : current.quiet_hours_end,
        timezone: patch.timezone ?? current.timezone,
        updated_at: null,
    };
    await execute(
        `INSERT INTO push_preferences (user_id, categories, quiet_hours_start, quiet_hours_end, timezone, updated_at) VALUES (?, ?, ?, ?, ?, NOW(3))
         ON DUPLICATE KEY UPDATE categories = VALUES(categories), quiet_hours_start = VALUES(quiet_hours_start), quiet_hours_end = VALUES(quiet_hours_end), timezone = VALUES(timezone), updated_at = NOW(3)`,
        [userId, JSON.stringify(next.categories), next.quiet_hours_start, next.quiet_hours_end, next.timezone],
    );
    return getPreferences(userId);
}
