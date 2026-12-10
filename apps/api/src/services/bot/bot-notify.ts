/** Who hears about bot events (stop requests, takeovers, caps hit): workspace owner and admins, plus the campaign's creator. Never throws. */
import { listWorkspaceMembers } from "../../lib/workspace-role.js";
import { notify } from "../notify.service.js";

export async function notifyOwners(
    workspaceId: string,
    event: { type: string; title: string; body: string; entityType?: "lead" | "campaign"; entityId?: string; actionUrl?: string; alsoUserIds?: (string | null | undefined)[] },
    log?: any,
): Promise<number> {
    let sent = 0;
    try {
        const members = await listWorkspaceMembers(null, workspaceId);
        const ids = new Set(members.filter((m) => m.role === "owner" || m.role === "admin").map((m) => m.user_id));
        for (const u of event.alsoUserIds ?? []) if (u && members.some((m) => m.user_id === u)) ids.add(u);
        for (const userId of [...ids].slice(0, 10)) {
            const r = await notify(null, {
                workspace_id: workspaceId, user_id: userId, type: event.type, title: event.title, body: event.body,
                entity_type: event.entityType ?? null, entity_id: event.entityId ?? null, action_url: event.actionUrl ?? null,
            }, log);
            if (r.success && !r.skipped) sent++;
        }
    } catch (err: any) {
        log?.warn?.({ err: err?.message }, "[BOT] could not notify the owners");
    }
    return sent;
}
