/**
 * Which paired browsers may use the extension's LinkedIn and task tools.
 *
 * A device token (`gpmn_...`, see services/meeting-notes/devices.service.ts) was made for meeting notes: it can create recording
 * sessions, upload audio and list the person's meetings. The tools need more (look up leads, add to lists and campaigns, notes,
 * tasks, connect LinkedIn), so a device gets them only when it was paired with `scopes: ["tools"]` while EXTENSION_LINKEDIN is on.
 * A device paired before keeps exactly its old powers until the person pairs it again. Revoking the device, or the person losing
 * access to the workspace, ends the tools too (authenticateDevice checks both on every request).
 */
import { execute, queryOne } from "@plutomis/db";
import { authenticateDevice, type DeviceAuth } from "../meeting-notes/devices.service.js";

export const TOOLS_SCOPE = "tools";

/** EXTENSION_LINKEDIN=true switches the whole feature on. Off (the default): every /api/v1/extension route answers 404 and pairing ignores scopes. */
export const extensionToolsEnabled = () => (process.env.EXTENSION_LINKEDIN ?? "").trim().toLowerCase() === "true";

/** Called right after a pairing code was exchanged. Never throws: a failure here must not break meeting notes pairing. */
export async function grantRequestedScopes(deviceId: string, requested: unknown, log?: { warn: (...a: any[]) => void }): Promise<string[]> {
    if (!extensionToolsEnabled()) return [];
    const wants = Array.isArray(requested) && requested.includes(TOOLS_SCOPE);
    if (!wants) return [];
    try {
        const device = await queryOne<any>(`SELECT id, workspace_id, user_id FROM meeting_notes_devices WHERE id = ? AND revoked_at IS NULL`, [deviceId]);
        if (!device) return [];
        await execute(
            `INSERT INTO extension_device_scopes (device_id, workspace_id, user_id, scopes) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE scopes = VALUES(scopes)`,
            [device.id, device.workspace_id, device.user_id, TOOLS_SCOPE],
        );
        return [TOOLS_SCOPE];
    } catch (err: any) {
        log?.warn({ code: err?.code }, "[EXTENSION] could not store the tools scope (migration 140 missing?)");
        return [];
    }
}

export async function deviceScopes(auth: DeviceAuth): Promise<string[]> {
    const row = await queryOne<any>(`SELECT scopes FROM extension_device_scopes WHERE device_id = ? AND workspace_id = ? AND user_id = ?`, [auth.deviceId, auth.workspaceId, auth.userId]).catch(() => null);
    return row?.scopes ? String(row.scopes).split(",").map((s) => s.trim()).filter(Boolean) : [];
}

export type ToolsAuth = DeviceAuth & { scopes: string[] };

/** null = 401 (not paired, revoked, lost access, viewer). The caller checks the scope (403) itself so it can say what to do. */
export async function authenticateToolsDevice(header: unknown): Promise<ToolsAuth | null> {
    const device = await authenticateDevice(header);
    if (!device) return null;
    return { ...device, scopes: await deviceScopes(device) };
}

/** The extension forgets its token (Unpair, or pairing again for the tools): the old token stops working at once. */
export async function revokeOwnDevice(auth: DeviceAuth): Promise<void> {
    await execute(`UPDATE meeting_notes_devices SET revoked_at = NOW(3), revoked_by = ? WHERE id = ? AND workspace_id = ? AND user_id = ? AND revoked_at IS NULL`, [auth.userId, auth.deviceId, auth.workspaceId, auth.userId]);
}
