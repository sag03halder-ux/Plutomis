/**
 * Push device tokens (migration 92: device_push_tokens). A token belongs to one signed-in user; every query here is keyed by that user.
 * `workspace_id` is the workspace the app was showing when it registered: it is informational (a person's devices all receive the push of
 * every workspace they belong to) and has no foreign key, because workspaces.id has its own collation (see migration 57b and 91).
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import type { PushPlatform } from "../../lib/mobile-push.js";

export type RegisterDeviceInput = {
    userId: string;
    workspaceId?: string | null;
    platform: PushPlatform;
    token: string;
    appVersion?: string | null;
    deviceName?: string | null;
};

/**
 * Registers a token or refreshes it. The token column is unique: when the same phone signs in as somebody else, the row moves to the new
 * user (the old user stops receiving pushes on that phone), and a revoked token comes back to life.
 */
export async function registerDevice(input: RegisterDeviceInput): Promise<{ id: string; created: boolean }> {
    const existing = (await queryOne(`SELECT id, user_id FROM device_push_tokens WHERE token = ? LIMIT 1`, [input.token])) as any;
    if (existing) {
        await execute(
            `UPDATE device_push_tokens SET user_id = ?, workspace_id = ?, platform = ?, app_version = ?, device_name = ?, last_seen_at = NOW(3), revoked_at = NULL WHERE id = ?`,
            [input.userId, input.workspaceId ?? null, input.platform, input.appVersion ?? null, input.deviceName ?? null, existing.id],
        );
        return { id: String(existing.id), created: false };
    }
    const id = randomUUID();
    await execute(
        `INSERT INTO device_push_tokens (id, user_id, workspace_id, platform, token, app_version, device_name, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, NOW(3), NOW(3))
         ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), workspace_id = VALUES(workspace_id), platform = VALUES(platform), app_version = VALUES(app_version), device_name = VALUES(device_name), last_seen_at = NOW(3), revoked_at = NULL`,
        [id, input.userId, input.workspaceId ?? null, input.platform, input.token, input.appVersion ?? null, input.deviceName ?? null],
    );
    return { id, created: true };
}

/** Revokes one of the user's own tokens. false when the user has no such token (another user's token is indistinguishable from a missing one). */
export async function revokeOwnDevice(userId: string, token: string): Promise<boolean> {
    const row = (await queryOne(`SELECT id FROM device_push_tokens WHERE token = ? AND user_id = ? LIMIT 1`, [token, userId])) as any;
    if (!row) return false;
    await execute(`UPDATE device_push_tokens SET revoked_at = NOW(3) WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, [row.id, userId]);
    return true;
}

/** Called by the sender when Expo says the device is gone (DeviceNotRegistered). */
export async function revokeTokens(tokens: string[]): Promise<number> {
    const unique = [...new Set(tokens)].filter(Boolean);
    if (unique.length === 0) return 0;
    const res = (await execute(`UPDATE device_push_tokens SET revoked_at = NOW(3) WHERE revoked_at IS NULL AND token IN (${unique.map(() => "?").join(",")})`, unique)) as any;
    return Number(res?.affectedRows ?? 0);
}

export type ActiveDevice = { token: string; platform: PushPlatform };

export async function listActiveDevices(userId: string): Promise<ActiveDevice[]> {
    const rows = (await query(`SELECT token, platform FROM device_push_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 20`, [userId])) as any[];
    return rows.map((r) => ({ token: String(r.token), platform: r.platform }));
}

/** Of these users, the ones with at least one active device (so the meeting reminder only touches people who can receive it). */
export async function usersWithDevices(userIds: string[]): Promise<Set<string>> {
    const unique = [...new Set(userIds)].filter(Boolean);
    if (unique.length === 0) return new Set();
    const rows = (await query(`SELECT DISTINCT user_id FROM device_push_tokens WHERE revoked_at IS NULL AND user_id IN (${unique.map(() => "?").join(",")})`, unique)) as any[];
    return new Set(rows.map((r) => String(r.user_id)));
}
