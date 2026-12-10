/**
 * /api/v1/users — Phase 4: org-aware.
 *
 * Returns the members of the caller's active organization. Uses the
 * Better Auth `member` table directly (no more user_profiles.parent_user_id).
 *
 * Who sees whom (the same rule as the Members page, services/org.service.ts listPeople and routes/org-members):
 *   - a plain member: only themselves;
 *   - an admin of the legacy shared organization: themselves and the people they invited. Every direct sign-up is an admin there,
 *     so "admins see everyone" handed every customer the name and email of every other customer;
 *   - an owner, an admin of a personal or white-label organization, or a platform operator (canManageOrg without a member row): everyone.
 */
import { query, queryOne } from "@plutomis/db";
import { canManageOrg, getMemberRole, resolveActiveOrgId } from "../../lib/org-access.js";
import { orgKindOf } from "../../lib/org-permissions.js";

export type MemberListScope = "all" | "invited" | "self";

export function memberListScope(input: { canManage: boolean; role: string | null; kind: string }): MemberListScope {
    if (!input.canManage) return "self";
    if (input.role === "owner") return "all";
    if (input.role === "admin") return input.kind === "shared" ? "invited" : "all";
    // canManageOrg without an owner/admin row is the platform operator
    return "all";
}

/** The org's kind; when it cannot be read the privacy rule of the shared org applies. */
async function orgKind(orgId: string): Promise<string> {
    let row: any = null;
    try {
        row = await queryOne(`SELECT slug, kind FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
    }
    catch {
        try {
            // a database before migration 97 has no kind column: the slug marks the shared org
            row = await queryOne(`SELECT slug FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
        }
        catch {
            return "shared";
        }
    }
    if (!row) return "shared";
    return orgKindOf(row.slug, row.kind);
}

async function scopeFor(orgId: string, userId: string): Promise<{ sql: string; params: string[] }> {
    const canManage = await canManageOrg(orgId, userId);
    const scope = canManage ? memberListScope({ canManage, role: await getMemberRole(orgId, userId), kind: await orgKind(orgId) }) : "self";
    if (scope === "all") return { sql: "", params: [] };
    if (scope === "invited") return { sql: " AND (m.invitedBy = ? OR m.userId = ?)", params: [userId, userId] };
    return { sql: " AND m.userId = ?", params: [userId] };
}
const usersRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    // GET /api/v1/users — list members of caller's active org
    fastify.get("/api/v1/users", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({
                success: false,
                error: { code: "forbidden", message: "no_active_organization" },
            });
        }
        const scope = await scopeFor(orgId, userId);
        const members = await query(`SELECT
         m.id,
         u.email,
         u.name,
         u.image,
         up.full_name,
         up.avatar_url,
         m.role,
         m.createdAt
       FROM member m
       LEFT JOIN users u       ON u.id = m.userId
       LEFT JOIN user_profiles up ON up.auth_user_id = m.userId
       WHERE m.organizationId = ?${scope.sql}
       ORDER BY FIELD(m.role, 'owner', 'admin', 'member'), m.createdAt ASC`, [orgId, ...scope.params]);
        return reply.send({
            success: true,
            data: members.map(m => ({
                id: m.id,
                email: m.email,
                name: m.name,
                full_name: m.full_name,
                image: m.image,
                avatar_url: m.avatar_url,
                role: m.role,
                createdAt: m.createdAt,
            })),
        });
    });
    // GET /api/v1/users/:id — fetch single member detail
    fastify.get("/api/v1/users/:id", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({
                success: false,
                error: { code: "forbidden", message: "no_active_organization" },
            });
        }
        const { id } = request.params;
        const scope = await scopeFor(orgId, userId);
        const target = await queryOne(`SELECT
         m.id,
         u.email,
         u.name,
         u.image,
         up.full_name,
         up.avatar_url,
         m.role,
         m.createdAt
       FROM member m
       LEFT JOIN users u       ON u.id = m.userId
       LEFT JOIN user_profiles up ON up.auth_user_id = m.userId
       WHERE m.id = ? AND m.organizationId = ?${scope.sql}
       LIMIT 1`, [id, orgId, ...scope.params]);
        if (!target) {
            return reply.code(404).send({
                success: false,
                error: { code: "not_found", message: "Member not found in your org" },
            });
        }
        return reply.send({
            success: true,
            data: {
                id: target.id,
                email: target.email,
                name: target.name,
                full_name: target.full_name,
                image: target.image,
                avatar_url: target.avatar_url,
                role: target.role,
                createdAt: target.createdAt,
            },
        });
    });
};
export default usersRoutes;
