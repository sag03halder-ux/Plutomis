/**
 * Organization API (docs/org-subscriptions.md section 3). All routes act on the caller's CURRENT organization.
 *
 *   GET    /api/v1/orgs/current                          the org, the caller's role, owner, billing owner and permissions
 *   GET    /api/v1/orgs/current/members                  { members, invitations }
 *   POST   /api/v1/orgs/current/invitations              { email, role: admin|member, workspace_ids, name? }
 *   POST   /api/v1/orgs/current/invitations/:id/resend
 *   DELETE /api/v1/orgs/current/invitations/:id
 *   PATCH  /api/v1/orgs/current/members/:userId          { role?, workspace_ids? }
 *   DELETE /api/v1/orgs/current/members/:userId          remove a member (or leave); data and accounts stay
 *   POST   /api/v1/orgs/current/transfer-ownership       { user_id, confirm_email }
 *
 * Errors: { success: false, error: { code, message } }. Codes: no_active_organization (403), forbidden (403), invalid_body (400),
 * workspace_required (400), workspace_forbidden (403), already_member (409), already_in_another_org (409), not_pending (409),
 * no_seats_available (409, assign_seat with no free seat), owner_protected / owner_cannot_leave / admin_protected / role_change_owner_only (403), use_transfer_ownership / invalid_role /
 * implicit_access (400), confirm_email_mismatch (400), not_supported (403), not_found (404, the same body for an id that does
 * not exist and one in another org).
 */
import { z } from "zod";
import { describeOrg, claimBilling, createInvitation, getOrgContext, listPeople, OrgError, removeMember, resendInvitation, revokeInvitation, transferOwnership, updateMember, type OrgContext } from "../../services/org.service.js";

const inviteBody = z.object({
    email: z.string().email(),
    role: z.enum(["admin", "member"]).default("member"),
    name: z.string().trim().max(255).optional(),
    workspace_ids: z.array(z.string().max(255)).max(100).default([]),
    assign_seat: z.boolean().optional(),
});
const patchBody = z.object({
    role: z.enum(["admin", "member", "owner"]).optional(),
    workspace_ids: z.array(z.string().max(255)).max(100).optional(),
});
const transferBody = z.object({ user_id: z.string().min(1).max(255), confirm_email: z.string().min(3).max(255) });

const rateLimit = { config: { rateLimit: { max: 60, timeWindow: 60 * 1000 } } };

const orgsRoutes = async (fastify: any) => {
    fastify.addHook("preHandler", fastify.authenticate);

    /** Runs a handler with the caller's org, turning OrgError into its HTTP answer. */
    const withOrg = (handler: (ctx: OrgContext, request: any, reply: any) => Promise<any>) => async (request: any, reply: any) => {
        try {
            const ctx = await getOrgContext(request.auth.userId);
            if (!ctx) {
                return reply.code(403).send({ success: false, error: { code: "no_active_organization", message: "You are not in an organization." } });
            }
            return await handler(ctx, request, reply);
        } catch (err: any) {
            if (err instanceof OrgError) return reply.code(err.status).send(err.body());
            throw err;
        }
    };

    const invalid = (reply: any, issue?: string) => reply.code(400).send({ success: false, error: { code: "invalid_body", message: issue ?? "Invalid request" } });

    fastify.get("/api/v1/orgs/current", withOrg(async (ctx, request, reply) => reply.send({ success: true, data: await describeOrg(ctx, request.auth.userId) })));

    fastify.get("/api/v1/orgs/current/members", withOrg(async (ctx, request, reply) => reply.send({ success: true, data: await listPeople(ctx, request.auth.userId) })));

    fastify.post("/api/v1/orgs/current/invitations", rateLimit, withOrg(async (ctx, request, reply) => {
        const parsed = inviteBody.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply, parsed.error.issues[0]?.message);
        const data = await createInvitation(ctx, request.auth.userId, parsed.data, request.log);
        return reply.code(201).send({ success: true, data });
    }));

    fastify.post("/api/v1/orgs/current/invitations/:id/resend", rateLimit, withOrg(async (ctx, request, reply) =>
        reply.send({ success: true, data: await resendInvitation(ctx, request.auth.userId, request.params.id, request.log) })));

    fastify.delete("/api/v1/orgs/current/invitations/:id", withOrg(async (ctx, request, reply) => {
        await revokeInvitation(ctx, request.auth.userId, request.params.id, request.log);
        return reply.send({ success: true });
    }));

    fastify.patch("/api/v1/orgs/current/members/:userId", withOrg(async (ctx, request, reply) => {
        const parsed = patchBody.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply, parsed.error.issues[0]?.message);
        if (parsed.data.role === "owner") {
            throw new OrgError(400, "use_transfer_ownership", "Use transfer ownership to make someone the owner.");
        }
        const data = await updateMember(ctx, request.auth.userId, request.params.userId, { role: parsed.data.role as any, workspace_ids: parsed.data.workspace_ids }, request.log);
        return reply.send({ success: true, data });
    }));

    fastify.delete("/api/v1/orgs/current/members/:userId", withOrg(async (ctx, request, reply) => {
        await removeMember(ctx, request.auth.userId, request.params.userId, request.log);
        return reply.send({ success: true });
    }));

    fastify.post("/api/v1/orgs/current/billing-owner", rateLimit, withOrg(async (ctx, request, reply) =>
        reply.send({ success: true, data: await claimBilling(ctx, request.auth.userId, request.log) })));

    fastify.post("/api/v1/orgs/current/transfer-ownership", rateLimit, withOrg(async (ctx, request, reply) => {
        const parsed = transferBody.safeParse(request.body ?? {});
        if (!parsed.success) return invalid(reply, parsed.error.issues[0]?.message);
        return reply.send({ success: true, data: await transferOwnership(ctx, request.auth.userId, parsed.data, request.log) });
    }));
};

export default orgsRoutes;
export { orgsRoutes };
