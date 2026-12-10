/**
 * Workspace members for mentions, assignees and the bell: who can open this workspace and in which role.
 *
 *   POST /api/v1/workspace/members/list   body { workspace_id }
 *     -> { success: true, members: [{ user_id, name, avatar_url, role }] }
 *
 * Deliberately returns no email address (to anyone, whatever their role): this list is for picking a person,
 * not for contacting them. The workspace is verified like every other route, and members come from
 * workspace_members plus anyone the legacy access rules admit who has no row yet (see lib/workspace-role.ts).
 */
import { z } from "zod";
import { query } from "@plutomis/db";
import { verifyWorkspaceAccess } from "../../middleware/workspace-guard.js";
import { listWorkspaceMembers } from "../../lib/workspace-role.js";

const listBody = z.object({ workspace_id: z.string().min(1).max(255) });

const ROLE_RANK: Record<string, number> = { owner: 0, admin: 1, member: 2, viewer: 3 };

const workspaceMembersRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.addHook("preHandler", verifyWorkspaceAccess);

    fastify.post("/api/v1/workspace/members/list", async (request, reply) => {
        listBody.parse(request.body ?? {});
        const workspaceId = request.workspace.id;
        const members = await listWorkspaceMembers(fastify.db, workspaceId);
        const ids = members.map((m) => m.user_id);
        const names = new Map<string, { name: string | null; avatar_url: string | null }>();
        if (ids.length > 0) {
            // No email column is selected anywhere here.
            const rows = (await query(
                `SELECT u.id, u.name, u.image, up.full_name, up.avatar_url
           FROM user u
           LEFT JOIN user_profiles up ON up.auth_user_id COLLATE utf8mb4_unicode_ci = u.id
           WHERE u.id IN (${ids.map(() => "?").join(",")})`,
                ids,
            )) as any[];
            for (const r of rows) {
                const cur = names.get(r.id) ?? { name: null, avatar_url: null };
                names.set(r.id, {
                    name: cur.name || (r.full_name && String(r.full_name).trim()) || (r.name && String(r.name).trim()) || null,
                    avatar_url: cur.avatar_url || r.avatar_url || r.image || null,
                });
            }
        }
        const result = members
            .map((m) => ({
                user_id: m.user_id,
                name: names.get(m.user_id)?.name || "Member",
                avatar_url: names.get(m.user_id)?.avatar_url ?? null,
                role: m.role,
            }))
            .sort((a, b) => ROLE_RANK[a.role] - ROLE_RANK[b.role] || a.name.localeCompare(b.name));
        return reply.send({ success: true, members: result });
    });
};

export default workspaceMembersRoutes;
