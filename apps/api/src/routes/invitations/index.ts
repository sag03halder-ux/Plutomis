/**
 * Invitation links — public endpoints behind the sitev2 /invite page.
 *
 *   GET  /api/v1/invitations/:token   — what the invite page shows before the form
 *   POST /api/v1/invitations/accept   — create the account (or sign in an existing
 *                                       one), join the inviter's org, start a session
 *
 * The token is invitation.legacy_token, minted by POST /api/v1/org-members/invite.
 */
import { z } from "zod";
import { queryOne } from "@plutomis/db";
import { auth } from "../../auth/better-auth.js";
import { inviteContext, type InviteContext } from "../../auth/invite-context.js";
import { releaseUnusedPersonalOrgs, userInAnotherOrg } from "../../services/org.service.js";
import {
    attachInvitedMember,
    claimInvitation,
    findInvitationByToken,
    invitationIsExpired,
    parseWorkspaceIds,
    releaseInvitation,
} from "../../services/invitation.service.js";

const acceptSchema = z.object({
    token: z.string().min(1).max(255),
    // Better Auth rejects anything under 8 characters; fail here with a readable message.
    password: z.string().min(8, "Password must be at least 8 characters").max(128),
    name: z.string().trim().max(255).optional(),
});

// The invite link is the only credential, so keep guessing and password-trying expensive.
const rateLimit = { config: { rateLimit: { max: 20, timeWindow: 60 * 1000 } } };

function fail(code: string, message: string) {
    return { success: false, error: { code, message } };
}

const invitationsRoutes = async (fastify: any) => {
    fastify.get("/api/v1/invitations/:token", rateLimit, async (request: any, reply: any) => {
        const invitation = await findInvitationByToken(request.params.token);
        if (!invitation) {
            return reply.code(404).send(fail("not_found", "This invitation link is not valid."));
        }
        const org = (await queryOne(
            `SELECT app_name FROM organizations WHERE id = ? LIMIT 1`,
            [invitation.organizationId],
        )) as { app_name: string | null } | null;
        const isExpired = invitationIsExpired(invitation);
        const isAccepted = invitation.status === "accepted";
        return reply.send({
            success: true,
            data: {
                email: invitation.email,
                name: invitation.name,
                role: invitation.role,
                status: invitation.status,
                organization_name: org?.app_name ?? null,
                isExpired,
                isAccepted,
                isValid: invitation.status === "pending" && !isExpired,
            },
        });
    });

    fastify.post("/api/v1/invitations/accept", rateLimit, async (request: any, reply: any) => {
        const parsed = acceptSchema.safeParse(request.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send(fail("invalid_body", parsed.error.issues[0]?.message ?? "Invalid request"));
        }
        const { token, password, name } = parsed.data;

        const invitation = await findInvitationByToken(token);
        if (!invitation) {
            return reply.code(404).send(fail("not_found", "This invitation link is not valid."));
        }
        if (invitation.status === "accepted") {
            return reply.code(409).send(fail("already_accepted", "This invitation has already been used."));
        }
        if (invitation.status !== "pending") {
            return reply.code(410).send(fail("not_pending", "This invitation is no longer active."));
        }
        if (invitationIsExpired(invitation)) {
            return reply.code(410).send(fail("expired", "This invitation has expired. Ask your administrator for a new one."));
        }

        const ctx: InviteContext = {
            invitationId: invitation.id,
            organizationId: invitation.organizationId,
            email: invitation.email,
            role: invitation.role,
            inviterId: invitation.inviterId,
            assignedWorkspaceIds: parseWorkspaceIds(invitation.assigned_workspace_ids),
            assignSeat: Number(invitation.assign_seat ?? 0) === 1,
        };

        const existingUser = (await queryOne(
            `SELECT id, email, name FROM user WHERE LOWER(email) = LOWER(?) LIMIT 1`,
            [invitation.email],
        )) as { id: string; email: string; name: string | null } | null;

        // One organization per person (docs/org-subscriptions.md R8): an account that already belongs to another org cannot also join this one.
        if (existingUser && (await userInAnotherOrg(existingUser.id, invitation.organizationId))) {
            return reply.code(409).send(fail("already_in_another_org", "This account already belongs to another organization. A person can be in one organization at a time."));
        }

        // Take the invitation before touching accounts so two submits can't both win.
        if (!(await claimInvitation(invitation.id))) {
            return reply.code(409).send(fail("already_accepted", "This invitation has already been used."));
        }

        try {
            let result: { headers: Headers; response: any };
            if (existingUser) {
                // Same email already has an account: the password proves it's them.
                try {
                    result = await auth.api.signInEmail({
                        body: { email: invitation.email, password },
                        returnHeaders: true,
                    });
                }
                catch {
                    await releaseInvitation(invitation.id);
                    return reply.code(401).send(fail(
                        "account_exists",
                        "An account with this email already exists. Enter its current password to join the team.",
                    ));
                }
                // an unused personal org from their own sign-up is released so they can join the team
                await releaseUnusedPersonalOrgs(existingUser.id, invitation.organizationId);
                await attachInvitedMember(existingUser, ctx);
            }
            else {
                const displayName = name || invitation.name || invitation.email.split("@")[0];
                result = await inviteContext.run(ctx, () =>
                    auth.api.signUpEmail({
                        body: { email: invitation.email, password, name: displayName },
                        returnHeaders: true,
                    }),
                );
            }

            const cookies = result.headers.getSetCookie();
            if (cookies.length > 0) {
                reply.header("set-cookie", cookies);
            }
            return reply.send({
                success: true,
                data: { token: result.response?.token ?? null, user: result.response?.user ?? null },
            });
        }
        catch (err: any) {
            await releaseInvitation(invitation.id);
            request.log.error({ err }, "Invitation accept failed");
            return reply.code(400).send(fail("accept_failed", err?.message || "Could not create your account."));
        }
    });
};

export default invitationsRoutes;
export { invitationsRoutes };
