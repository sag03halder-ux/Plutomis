/**
 * Pairing and devices. A member makes a pairing code in the app (single use, 10 minutes). The extension exchanges it for a
 * device token: only its SHA-256 is stored, and the token can only create sessions, upload chunks and list the owner's
 * meetings around now. Revoking a device or removing the person from the workspace ends it.
 */
import { randomUUID } from "node:crypto";
import { execute, query, queryOne } from "@plutomis/db";
import { fromDb, isoOrNull, newToken, sha256Hex, toDb } from "../booking/common.js";
import { resolveWorkspaceAccess } from "../../lib/workspace-role.js";
import { MN_LIMITS, formatPairingCode, generatePairingCode, hashPairingCode, normalizePairingCode } from "../../lib/meeting-notes.js";
import { MeetingNotesError, forbidden, notFound } from "./errors.js";

export type Ctx = { workspaceId: string; userId: string; role: string; log?: any };
const isAdmin = (role: string) => role === "owner" || role === "admin";
export const DEVICE_TOKEN_PREFIX = "gpmn";

/**
 * A device token is only as good as its owner's account: a banned or deleted user's tokens stop working at once, even before
 * revokeAllDevicesOfUser has marked them (the admin ban and delete routes do that too). Read on its own (no join: the auth tables and
 * ours use different collations).
 */
async function accountIsActive(userId: string): Promise<boolean> {
    const u = await queryOne<any>(`SELECT banned FROM user WHERE id = ? LIMIT 1`, [userId]);
    return !!u && !Number(u.banned ?? 0);
}

/** Revokes every live device token of a user (admin ban and delete). Returns how many were revoked; 0 on a database without the table. */
export async function revokeAllDevicesOfUser(userId: string, revokedBy: string | null): Promise<number> {
    try {
        const r = await execute(`UPDATE meeting_notes_devices SET revoked_at = NOW(3), revoked_by = ? WHERE user_id = ? AND revoked_at IS NULL`, [revokedBy, userId]);
        return Number(r?.affectedRows ?? 0);
    } catch (err: any) {
        if (err?.errno === 1146 || err?.code === "ER_NO_SUCH_TABLE") return 0;
        throw err;
    }
}

export async function startPairing(ctx: Ctx, now = Date.now()) {
    if (ctx.role === "viewer") throw forbidden("Viewers cannot pair a device");
    // a member keeps at most a few open codes
    const open = await queryOne<any>(`SELECT COUNT(*) AS n FROM meeting_notes_pairings WHERE workspace_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?`, [ctx.workspaceId, ctx.userId, toDb(now)]);
    if (Number(open?.n ?? 0) >= 5) throw new MeetingNotesError(429, "too_many_codes", "You already have several unused pairing codes. Use one or wait for them to expire.");
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = generatePairingCode();
        try {
            await execute(`INSERT INTO meeting_notes_pairings (id, workspace_id, user_id, code_hash, expires_at) VALUES (?, ?, ?, ?, ?)`, [randomUUID(), ctx.workspaceId, ctx.userId, hashPairingCode(code), toDb(now + MN_LIMITS.pairingTtlMs)]);
            return { code: formatPairingCode(code), expires_at: new Date(now + MN_LIMITS.pairingTtlMs).toISOString(), ttl_seconds: MN_LIMITS.pairingTtlMs / 1000 };
        } catch (err: any) {
            if (err?.code === "ER_DUP_ENTRY") continue;
            throw err;
        }
    }
    throw new MeetingNotesError(500, "code_unavailable", "Could not make a pairing code, try again");
}

/** Public: trades a code for a device token. Every failure is the same 400 so codes cannot be probed. */
export async function exchangePairing(input: { code: unknown; deviceLabel: string }, now = Date.now()) {
    const fail = () => new MeetingNotesError(400, "invalid_code", "This code is not valid or has expired. Make a new one in Plutomis.");
    const normalized = normalizePairingCode(input.code);
    if (!normalized) throw fail();
    const hash = hashPairingCode(normalized);
    const deviceId = randomUUID();
    // single use: only one request can flip used_at from NULL
    const claimed = await execute(`UPDATE meeting_notes_pairings SET used_at = ?, device_id = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?`, [toDb(now), deviceId, hash, toDb(now)]);
    if (claimed.affectedRows !== 1) throw fail();
    const pairing = await queryOne<any>(`SELECT workspace_id, user_id FROM meeting_notes_pairings WHERE code_hash = ?`, [hash]);
    if (!pairing) throw fail();
    // a code made before the account was banned or deleted must not turn into a token
    if (!(await accountIsActive(pairing.user_id))) throw fail();
    const access = await resolveWorkspaceAccess(pairing.user_id, pairing.workspace_id);
    if (!access || access.role === "viewer") throw fail();
    const { token, hash: tokenHash } = newToken(DEVICE_TOKEN_PREFIX);
    await execute(`INSERT INTO meeting_notes_devices (id, workspace_id, user_id, label, token_hash, token_prefix) VALUES (?, ?, ?, ?, ?, ?)`, [deviceId, pairing.workspace_id, pairing.user_id, input.deviceLabel.slice(0, 120), tokenHash, token.slice(0, 10)]);
    const ws = await queryOne<any>(`SELECT name FROM workspaces WHERE id = ?`, [pairing.workspace_id]);
    return { device_id: deviceId, device_token: token, workspace: { id: pairing.workspace_id as string, name: (ws?.name ?? null) as string | null }, role: access.role };
}

export type DeviceAuth = { deviceId: string; workspaceId: string; userId: string; role: string };

/** Authenticates `Authorization: Bearer gpmn_...`. Null for anything that does not check out (the caller answers one 401). */
export async function authenticateDevice(header: unknown, now = Date.now()): Promise<DeviceAuth | null> {
    if (typeof header !== "string") return null;
    const m = /^Bearer\s+(gpmn_[A-Za-z0-9_-]{20,80})$/.exec(header.trim());
    if (!m) return null;
    const row = await queryOne<any>(`SELECT id, workspace_id, user_id, last_seen_at FROM meeting_notes_devices WHERE token_hash = ? AND revoked_at IS NULL`, [sha256Hex(m[1])]);
    if (!row) return null;
    if (!(await accountIsActive(row.user_id))) return null;
    const access = await resolveWorkspaceAccess(row.user_id, row.workspace_id);
    if (!access || access.role === "viewer") return null;
    const seen = row.last_seen_at ? fromDb(row.last_seen_at) : 0;
    if (now - seen > 60_000) await execute(`UPDATE meeting_notes_devices SET last_seen_at = ? WHERE id = ? AND workspace_id = ?`, [toDb(now), row.id, row.workspace_id]);
    return { deviceId: row.id, workspaceId: row.workspace_id, userId: row.user_id, role: access.role };
}

const shapeDevice = (r: any) => ({
    id: r.id as string,
    user_id: r.user_id as string,
    label: r.label as string,
    token_prefix: r.token_prefix as string,
    created_at: isoOrNull(r.created_at),
    last_seen_at: isoOrNull(r.last_seen_at),
    revoked_at: isoOrNull(r.revoked_at),
});

/** Admins see every device of the workspace, a member only their own. Revoked devices are listed for the audit trail (last 90 days). */
export async function listDevices(ctx: Ctx) {
    const rows = await query<any>(
        `SELECT id, user_id, label, token_prefix, created_at, last_seen_at, revoked_at FROM meeting_notes_devices
         WHERE workspace_id = ? ${isAdmin(ctx.role) ? "" : "AND user_id = ?"} AND (revoked_at IS NULL OR revoked_at > NOW(3) - INTERVAL 90 DAY) ORDER BY created_at DESC LIMIT 200`,
        isAdmin(ctx.role) ? [ctx.workspaceId] : [ctx.workspaceId, ctx.userId],
    );
    return rows.map(shapeDevice);
}

/** A member revokes their own device, an admin any. A device that is not theirs is the same 404 as one that does not exist. */
export async function revokeDevice(ctx: Ctx, id: string) {
    const row = await queryOne<any>(`SELECT id, user_id, revoked_at FROM meeting_notes_devices WHERE workspace_id = ? AND id = ?`, [ctx.workspaceId, id]);
    if (!row || (!isAdmin(ctx.role) && row.user_id !== ctx.userId)) throw notFound("Device");
    if (!row.revoked_at) await execute(`UPDATE meeting_notes_devices SET revoked_at = NOW(3), revoked_by = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL`, [ctx.userId, ctx.workspaceId, id]);
}
