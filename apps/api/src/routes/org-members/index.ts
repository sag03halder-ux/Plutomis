/**
 * Organization members API — Phase 4 cutover.
 *
 * Replaces legacy /api/v1/employees which used user_profiles.role + parent_user_id.
 * Reads/writes the Better Auth `member` table.
 *
 *   GET    /api/v1/org-members           — list members of caller's active org
 *   POST   /api/v1/org-members/invite    — invite a new member (sends email)
 *   PATCH  /api/v1/org-members/:id       — change role
 *   DELETE /api/v1/org-members/:id       — remove member (owner/admin only)
 *
 * Permission checks use lib/org-access.ts (canManageOrg, canEditBrand, etc.)
 */
import { z } from "zod";
import { query, queryOne, execute } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import {
    canManageOrg,
    canInviteMembers,
    resolveActiveOrgId,
    getMemberRole,
    isSuperAdmin,
} from "../../lib/org-access.js";
import { memberChangeProblem } from "../../lib/org-member-rules.js";
import { revokeInviterRowsForOwner, revokeWorkspaceMemberRows } from "../../lib/workspace-role.js";
import { sendInvitationEmail, type InviteOrg } from "../../lib/invitation-email.js";
import {
    filterWorkspacesUserCanAccess,
    findPendingInvitationForEmail,
    isOrgMemberByEmail,
    parseWorkspaceIds,
} from "../../services/invitation.service.js";
const inviteSchema = z.object({
    email: z.string().email(),
    role: z.enum(["member", "admin"]).default("member"),
    name: z.string().trim().max(255).optional(),
    workspace_ids: z.array(z.string().max(255)).max(100).default([]),
});
const updateSchema = z.object({
    role: z.enum(["owner", "admin", "member"]).optional(),
    assigned_workspace_ids: z.array(z.string().max(255)).max(100).optional(),
});
function fail(code: string, message: string) {
    return { success: false, error: { code, message } };
}
const orgMembersRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    // GET /api/v1/org-members
    // Privacy: super_admin + owner see all; admin sees ONLY members they
    // personally invited (member.invitedBy = caller.id) plus themselves.
    // 'member' role sees only themselves. Admins can NEVER see other admins
    // they didn't invite.
    fastify.get("/api/v1/org-members", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({ success: false, error: "no_active_organization" });
        }
        const callerIsSuperAdmin = await isSuperAdmin(userId);
        const callerOrgRole = await getMemberRole(orgId, userId);
        // Build the WHERE clause based on the caller's role.
        // Default: see everything in the active org.
        const params = [orgId];
        let extraWhere = "";
        let isScopedView = false;
        if (!callerIsSuperAdmin) {
            if (callerOrgRole === "owner") {
                // owner sees everything — no extra filter
            }
            else if (callerOrgRole === "admin") {
                // In an organization of one customer (personal or whitelabel) an admin manages everyone: they invite, assign seats and set
                // workspace access for all of them, so they must see them all. The privacy filter exists for the legacy shared organization,
                // where unrelated customers' admins sit side by side.
                let orgRow = null;
                try {
                    orgRow = await queryOne(`SELECT kind FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
                }
                catch {
                    // an older database without the kind column keeps the privacy filter
                }
                if (orgRow?.kind === "personal" || orgRow?.kind === "whitelabel") {
                    // no extra filter
                }
                else {
                    // admin sees ONLY members they personally invited + themselves
                    extraWhere = " AND (m.invitedBy = ? OR m.userId = ?)";
                    params.push(userId, userId);
                    isScopedView = true;
                }
            }
            else {
                // 'member' role — sees only themselves
                extraWhere = " AND m.userId = ?";
                params.push(userId);
                isScopedView = true;
            }
        }
        const members = await query(`SELECT
         m.id        AS memberId,
         m.role      AS role,
         m.invitedBy AS invitedBy,
         m.createdAt,
         u.email,
         u.name,
         u.image,
         up.full_name,
         up.avatar_url,
         up.assigned_workspace_ids
       FROM member m
       LEFT JOIN user u          ON u.id = m.userId
       LEFT JOIN user_profiles up ON up.auth_user_id = m.userId
       WHERE m.organizationId = ?${extraWhere}
       ORDER BY FIELD(m.role, 'owner', 'admin', 'member'), m.createdAt ASC`, params);
        return reply.send({
            success: true,
            data: members,
            meta: {
                // isScopedView = true when the caller is NOT a super_admin
                // AND NOT an owner — i.e. when the result is filtered.
                // Frontend uses this to show the privacy-explainer banner.
                isScopedView,
                callerRole: callerIsSuperAdmin
                    ? "super_admin"
                    : callerOrgRole ?? "member",
            },
        });
    });
    // POST /api/v1/org-members/invite
    fastify.post("/api/v1/org-members/invite", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({ success: false, error: "no_active_organization" });
        }
        if (!(await canInviteMembers(orgId, userId))) {
            return reply.code(403).send(fail("forbidden", "Only an owner or admin can invite members."));
        }
        const parsed = inviteSchema.safeParse(request.body || {});
        if (!parsed.success) {
            return reply.code(400).send(fail("invalid_body", parsed.error.issues[0]?.message ?? "Invalid request"));
        }
        const body = parsed.data;
        const email = body.email.toLowerCase();
        if (await isOrgMemberByEmail(orgId, email)) {
            return reply.code(409).send(fail("already_member", `${email} is already a member of this organization.`));
        }
        // docs/org-subscriptions.md R7: a member is invited INTO workspaces; without one they would land on a screen with nothing to open.
        if (body.role === "member" && body.workspace_ids.length === 0) {
            return reply.code(400).send(fail("workspace_required", "Choose at least one workspace for this member."));
        }
        // An inviter can only hand out workspaces they can open themselves.
        const workspaceIds = [...new Set(body.workspace_ids)];
        if (workspaceIds.length > 0) {
            const allowed = await filterWorkspacesUserCanAccess(userId, workspaceIds);
            if (allowed.length !== workspaceIds.length) {
                return reply.code(403).send(fail("workspace_forbidden", "You can only assign workspaces you have access to."));
            }
        }
        // Re-inviting replaces the earlier link, so only the newest one works.
        const stale = await findPendingInvitationForEmail(orgId, email);
        if (stale) {
            await execute(`UPDATE invitation SET status = 'canceled' WHERE id = ?`, [stale.id]);
        }
        const invitationId = randomUUID();
        const token = randomUUID().replace(/-/g, "");
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
        await execute(`INSERT INTO invitation
           (id, organizationId, email, role, status, expiresAt, inviterId, legacy_token, name, assigned_workspace_ids)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`, [invitationId, orgId, email, body.role, expiresAt, userId, token, body.name || null, JSON.stringify(workspaceIds)]);
        const org = await queryOne(`SELECT app_name, primary_color, custom_domain, domain_verified_at,
                from_email, from_name, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_pass
           FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
        const inviter = await queryOne(`SELECT name FROM user WHERE id = ? LIMIT 1`, [userId]);
        const sent = await sendInvitationEmail({
            org: (org ?? {}) as InviteOrg,
            to: email,
            token,
            inviterName: inviter?.name ?? "",
            role: body.role,
            recipientName: body.name,
            log: request.log,
        });
        if (!sent.success) {
            request.log.error({ invitationId, error: sent.error }, "Invitation email failed to send");
        }
        return reply.send({
            success: true,
            data: {
                invitation_id: invitationId,
                email,
                role: body.role,
                expires_at: expiresAt,
                email_sent: sent.success,
                // Lets the inviter share the link by hand when the email could not be sent.
                invite_url: sent.inviteUrl,
                email_error: sent.success ? null : sent.error ?? "Email could not be sent",
            },
        });
    });
    // PATCH /api/v1/org-members/:id
    fastify.patch("/api/v1/org-members/:id", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({ success: false, error: "no_active_organization" });
        }
        if (!(await canManageOrg(orgId, userId))) {
            return reply.code(403).send({ success: false, error: "forbidden" });
        }
        const memberId = request.params.id;
        const target = await queryOne(`SELECT * FROM member WHERE id = ? AND organizationId = ? LIMIT 1`, [memberId, orgId]);
        if (!target) {
            return reply.code(404).send({ success: false, error: "member_not_found" });
        }
        let body;
        try {
            body = updateSchema.parse(request.body || {});
        }
        catch {
            return reply.code(400).send({ success: false, error: "invalid_body" });
        }
        const changeProblem = memberChangeProblem({
            callerIsSuperAdmin: await isSuperAdmin(userId),
            callerRole: await getMemberRole(orgId, userId),
            callerId: userId,
            target,
            newRole: body.role,
        });
        if (changeProblem) {
            return reply.code(403).send(fail("forbidden", changeProblem));
        }
        // Safety: prevent demoting the last owner
        if (target.role === "owner" && body.role && body.role !== "owner") {
            const ownerCount = await queryOne(`SELECT COUNT(*) AS c FROM member WHERE organizationId = ? AND role = 'owner'`, [orgId]);
            if ((ownerCount?.c ?? 0) <= 1) {
                return reply.code(400).send({
                    success: false,
                    error: "cannot_demote_last_owner",
                });
            }
        }
        if (body.assigned_workspace_ids) {
            // Same rule as invites: only workspaces the caller can open themselves, and
            // only those. Replacing the list also revokes anything not in it.
            const requested = [...new Set(body.assigned_workspace_ids)];
            const allowed = await filterWorkspacesUserCanAccess(userId, requested);
            if (allowed.length !== requested.length) {
                return reply.code(403).send(fail("workspace_forbidden", "You can only assign workspaces you have access to."));
            }
            const profile = await queryOne(`SELECT id, assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [target.userId]);
            if (!profile) {
                return reply.code(404).send(fail("profile_not_found", "This member has no profile to update."));
            }
            // Workspaces the caller cannot see stay as they were; only the ones they manage change.
            const callerVisible = new Set(await filterWorkspacesUserCanAccess(userId, parseWorkspaceIds(profile.assigned_workspace_ids)));
            const untouched = parseWorkspaceIds(profile.assigned_workspace_ids).filter((id) => !callerVisible.has(id));
            await execute(`UPDATE user_profiles SET assigned_workspace_ids = ?, updated_at = NOW(3) WHERE id = ?`, [JSON.stringify([...new Set([...untouched, ...requested])]), profile.id]);
            // Keep workspace_members in step: what was revoked above must stop granting access there too.
            await revokeWorkspaceMemberRows(target.userId, parseWorkspaceIds(profile.assigned_workspace_ids).filter((id) => callerVisible.has(id) && !requested.includes(id)), request.log);
        }
        if (body.role) {
            await execute(`UPDATE member SET role = ? WHERE id = ?`, [body.role, memberId]);
        }
        return reply.send({ success: true });
    });
    // DELETE /api/v1/org-members/:id
    fastify.delete("/api/v1/org-members/:id", async (request, reply) => {
        const userId = request.auth.userId;
        const orgId = await resolveActiveOrgId(userId);
        if (!orgId) {
            return reply.code(403).send({ success: false, error: "no_active_organization" });
        }
        if (!(await canManageOrg(orgId, userId))) {
            return reply.code(403).send({ success: false, error: "forbidden" });
        }
        const memberId = request.params.id;
        const target = await queryOne(`SELECT * FROM member WHERE id = ? AND organizationId = ? LIMIT 1`, [memberId, orgId]);
        if (!target) {
            return reply.code(404).send({ success: false, error: "member_not_found" });
        }
        const removeProblem = memberChangeProblem({
            callerIsSuperAdmin: await isSuperAdmin(userId),
            callerRole: await getMemberRole(orgId, userId),
            callerId: userId,
            target,
        });
        if (removeProblem) {
            return reply.code(403).send(fail("forbidden", removeProblem));
        }
        // Safety: prevent removing the last owner
        if (target.role === "owner") {
            const ownerCount = await queryOne(`SELECT COUNT(*) AS c FROM member WHERE organizationId = ? AND role = 'owner'`, [orgId]);
            if ((ownerCount?.c ?? 0) <= 1) {
                return reply.code(400).send({
                    success: false,
                    error: "cannot_remove_last_owner",
                });
            }
        }
        await execute(`DELETE FROM member WHERE id = ?`, [memberId]);
        // Removing the membership used to leave the person's workspace assignments (and so their access)
        // untouched. Drop the assignments the caller manages; ones they cannot see stay as they were.
        try {
            const profile = await queryOne(`SELECT id, assigned_workspace_ids FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [target.userId]);
            if (profile) {
                const assigned = parseWorkspaceIds(profile.assigned_workspace_ids);
                const callerVisible = new Set(await filterWorkspacesUserCanAccess(userId, assigned));
                const kept = assigned.filter((id) => !callerVisible.has(id));
                await execute(`UPDATE user_profiles SET assigned_workspace_ids = ?, updated_at = NOW(3) WHERE id = ?`, [JSON.stringify(kept), profile.id]);
                await revokeWorkspaceMemberRows(target.userId, assigned.filter((id) => callerVisible.has(id)), request.log);
            }
            await revokeInviterRowsForOwner(target.userId, request.log);
        }
        catch (err) {
            request.log?.warn?.({ err }, "[ORG_MEMBERS] Member removed but workspace assignments could not be cleared");
        }
        return reply.send({ success: true });
    });
};
export default orgMembersRoutes;
