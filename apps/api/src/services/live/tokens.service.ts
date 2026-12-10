/**
 * Live Activity tokens and the person's kind switches (migration 95: live_activity_tokens, live_activity_prefs).
 * A token belongs to one signed in user and every query that changes one is keyed by that user. No foreign keys (see the migration).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { DEFAULT_LIVE_KINDS, normalizeKinds, type LiveKind, type LiveKinds } from "../../lib/live-activities.js";

export type LiveTokenType = "update" | "push_to_start" | "fcm";
export type LiveTokenInput = {
    userId: string;
    workspaceId?: string | null;
    platform: "ios" | "android";
    type: LiveTokenType;
    token: string;
    kind?: LiveKind | null;
    entityId?: string | null;
    activityId?: string | null;
    bundleId?: string | null;
    appVersion?: string | null;
};

/** Registers a token or refreshes it. The token column is unique: it moves to the caller, and a revoked token comes back to life. */
export async function registerLiveToken(i: LiveTokenInput): Promise<{ id: string; created: boolean }> {
    const existing = (await queryOne(`SELECT id FROM live_activity_tokens WHERE token = ? LIMIT 1`, [i.token])) as any;
    const values = [i.userId, i.workspaceId ?? null, i.platform, i.type, i.kind ?? null, i.entityId ?? null, i.activityId ?? null, i.bundleId ?? null, i.appVersion ?? null];
    if (existing) {
        await execute(
            `UPDATE live_activity_tokens SET user_id = ?, workspace_id = ?, platform = ?, type = ?, kind = ?, entity_id = ?, activity_id = ?, bundle_id = ?, app_version = ?, last_seen_at = NOW(3), revoked_at = NULL WHERE id = ?`,
            [...values, existing.id],
        );
        return { id: String(existing.id), created: false };
    }
    const id = randomUUID();
    await execute(
        `INSERT INTO live_activity_tokens (id, user_id, workspace_id, platform, type, token, kind, entity_id, activity_id, bundle_id, app_version, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), workspace_id = VALUES(workspace_id), platform = VALUES(platform), type = VALUES(type), kind = VALUES(kind), entity_id = VALUES(entity_id), activity_id = VALUES(activity_id), bundle_id = VALUES(bundle_id), app_version = VALUES(app_version), last_seen_at = NOW(3), revoked_at = NULL`,
        [id, i.userId, i.workspaceId ?? null, i.platform, i.type, i.token, i.kind ?? null, i.entityId ?? null, i.activityId ?? null, i.bundleId ?? null, i.appVersion ?? null],
    );
    return { id, created: true };
}

/** Revokes one of the user's own tokens. false when the user has no such token. */
export async function revokeOwnLiveToken(userId: string, token: string): Promise<boolean> {
    const row = (await queryOne(`SELECT id FROM live_activity_tokens WHERE token = ? AND user_id = ? LIMIT 1`, [token, userId])) as any;
    if (!row) return false;
    await execute(`UPDATE live_activity_tokens SET revoked_at = NOW(3) WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, [row.id, userId]);
    return true;
}

/** The sender revokes tokens APNs or FCM reported dead, and update tokens whose activity ended. */
export async function revokeLiveTokens(tokens: string[]): Promise<number> {
    const unique = [...new Set(tokens)].filter(Boolean);
    if (unique.length === 0) return 0;
    const res = (await execute(`UPDATE live_activity_tokens SET revoked_at = NOW(3) WHERE revoked_at IS NULL AND token IN (${unique.map(() => "?").join(",")})`, unique)) as any;
    return Number(res?.affectedRows ?? 0);
}

export type LiveTarget = { token: string; platform: "ios" | "android"; type: LiveTokenType; bundleId: string | null };

/** Every active token of the user (a person with several devices gets one activity per device). */
export async function listActiveLiveTokens(userId: string): Promise<(LiveTarget & { kind: string | null; entityId: string | null })[]> {
    const rows = (await query(`SELECT token, platform, type, bundle_id, kind, entity_id FROM live_activity_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 100`, [userId])) as any[];
    return rows.map((r) => ({ token: String(r.token), platform: r.platform, type: r.type, bundleId: r.bundle_id ?? null, kind: r.kind ?? null, entityId: r.entity_id ?? null }));
}

/** Deletes revoked rows older than a day and update tokens nobody refreshed for a day (their activity is over: 8 hours at most). */
export async function purgeLiveTokens(): Promise<number> {
    const a = (await execute(`DELETE FROM live_activity_tokens WHERE revoked_at IS NOT NULL AND revoked_at < NOW(3) - INTERVAL 1 DAY LIMIT 1000`)) as any;
    const b = (await execute(`DELETE FROM live_activity_tokens WHERE type = 'update' AND last_seen_at < NOW(3) - INTERVAL 1 DAY LIMIT 1000`)) as any;
    return Number(a?.affectedRows ?? 0) + Number(b?.affectedRows ?? 0);
}

// ---- the six switches (five kinds) ----------------------------------------------------------------------------------------------------

export async function getLiveKinds(userId: string): Promise<LiveKinds> {
    const row = (await queryOne(`SELECT kinds FROM live_activity_prefs WHERE user_id = ? LIMIT 1`, [userId])) as any;
    return row ? normalizeKinds(row.kinds) : { ...DEFAULT_LIVE_KINDS };
}

export async function saveLiveKinds(userId: string, patch: Partial<LiveKinds>): Promise<LiveKinds> {
    const merged = normalizeKinds({ ...(await getLiveKinds(userId)), ...patch });
    await execute(`INSERT INTO live_activity_prefs (user_id, kinds) VALUES (?, ?) ON DUPLICATE KEY UPDATE kinds = VALUES(kinds)`, [userId, JSON.stringify(merged)]);
    return merged;
}
