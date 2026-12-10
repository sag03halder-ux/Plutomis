import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { organization, mcp } from "better-auth/plugins";
import { expo } from "@better-auth/expo";
import { getPool } from "@plutomis/db";
import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { inviteContext } from "./invite-context.js";
import { sendPasswordResetEmail } from "../lib/password-reset-email.js";
import { buildTrustedOrigins } from "./trusted-origins.js";
import { TRUSTED_CLIENT_IP_HEADER } from "../lib/geo.js";
import { mcpLoginPage, mcpOidcConfig, mcpResourceUrl } from "./mcp-oauth.js";
import { requiredSecret } from "../lib/required-secret.js";

const PASSWORD_RESET_EXPIRES_SECONDS = 60 * 60;
/** The creator of a default workspace as its owner in workspace_members (best effort: the table may not exist yet). */
async function addOwnerWorkspaceRow(execute, workspaceId, userId) {
    try {
        await execute(`INSERT INTO workspace_members (workspace_id, user_id, role, invited_by, source) VALUES (?, ?, 'owner', NULL, 'org')
             ON DUPLICATE KEY UPDATE role = 'owner'`, [workspaceId, userId]);
    }
    catch (err: any) {
        if (err?.errno !== 1146 && err?.code !== "ER_NO_SUCH_TABLE") throw err;
    }
}

export const auth = betterAuth({
    database: getPool(),
    secret: requiredSecret("BETTER_AUTH_SECRET"),
    baseURL: process.env.BETTER_AUTH_URL || "http://localhost:4000",
    // the web apps (CORS_ORIGIN) plus the mobile app scheme plutomis:// (and exp:// outside production), see ./trusted-origins.ts
    trustedOrigins: buildTrustedOrigins(),
    advanced: {
        // the client address comes only from the header the API sets itself (setTrustedClientIpHeader in lib/geo.ts); the default
        // X-Forwarded-For would show Cloudflare's edge address and put every visitor of one edge in a single rate-limit bucket
        ipAddress: { ipAddressHeaders: [TRUSTED_CLIENT_IP_HEADER] },
        defaultCookieAttributes: {
            sameSite: "none",
            secure: process.env.NODE_ENV === "production",
        },
        crossSubDomainCookies: {
            enabled: false,
        },
    },
    emailAndPassword: {
        enabled: true,
        autoSignIn: true,
        // Same floor the client enforces; better-auth rejects shorter passwords either way.
        minPasswordLength: 8,
        resetPasswordTokenExpiresIn: PASSWORD_RESET_EXPIRES_SECONDS,
        // A reset signs the account out everywhere: whoever had the old password loses access.
        revokeSessionsOnPasswordReset: true,
        sendResetPassword: async ({ user, url }) => {
            // Not awaited, so the response time does not reveal whether the address has an account.
            void sendPasswordResetEmail({
                to: user.email,
                name: user.name,
                resetUrl: url,
                expiresInMinutes: Math.round(PASSWORD_RESET_EXPIRES_SECONDS / 60),
            });
        },
        password: {
            hash: async (password) => {
                return await bcrypt.hash(password, 10);
            },
            verify: async ({ hash, password }) => {
                return await bcrypt.compare(password, hash);
            },
        },
    },
    account: {
        skipStateCookieCheck: true,
        storeStateStrategy: "database",
    },
    onAPIError: {
        errorURL: process.env.BETTER_AUTH_ERROR_URL || `${(process.env.APP_URL || "http://localhost:3000").split(",")[0].trim()}/auth`,
    },
    // Google sign-in is optional: only when GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
    socialProviders: process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET ? {
        google: {
            clientId: process.env.GOOGLE_CLIENT_ID,
            clientSecret: process.env.GOOGLE_CLIENT_SECRET,
            prompt: "select_account",
            accessType: "offline",
        },
    } : {},
    // ----------------------------------------------------------------
    // ORGANIZATION PLUGIN
    // allowUserToCreateOrganization: false — we auto-create one org per
    //   new user in the databaseHooks below.
    // creatorRole: "owner" — the signup user becomes the org owner.
    // additionalFields: all our custom branding / SMTP / domain columns.
    //
    // NOTE: additionalFields column naming follows Better Auth's convention.
    // If Better Auth camelCases them (appName, customDomain, etc.) rather
    // than using snake_case, update routes/org-brand/index.ts and
    // lib/org-access.ts to read the camelCase names.
    // Run Phase 0 checklist item 0.3 to verify: SHOW COLUMNS FROM organizations;
    // ----------------------------------------------------------------
    plugins: [
        // Native app sign in (Expo): maps the app's expo-origin header to the origin check and carries the session cookie back through the deep link.
        // It changes nothing for browsers: it only acts on requests that have no Origin header and an expo-origin header.
        expo(),
        // Plutomis MCP: lets Claude and ChatGPT connect to a customer's account over OAuth 2.1 (dynamic client registration, PKCE S256,
        // authorization code + refresh token). Tables: infra/database/202-mcp-oauth.sql (+ 203-mcp-oauth-followups.sql). The access token is used as `Authorization: Bearer`
        // by auth-plugin.ts; guards, consent and CORS live in routes/auth, routes/mcp-oauth and plugins/cors. Flow and env: docs/mcp-oauth.md.
        mcp({
            loginPage: mcpLoginPage(),
            resource: mcpResourceUrl(),
            oidcConfig: mcpOidcConfig(),
        }),
        organization({
            allowUserToCreateOrganization: false,
            organizationLimit: 10,
            creatorRole: "owner",
            schema: {
                organization: {
                    modelName: "organizations",
                    additionalFields: {
                        // Branding
                        appName: { type: "string", required: false, input: false },
                        logoId: { type: "string", required: false, input: false },
                        faviconId: { type: "string", required: false, input: false },
                        primaryColor: { type: "string", required: false, input: false },
                        accentColor: { type: "string", required: false, input: false },
                        authLogoId: { type: "string", required: false, input: false },
                        authAbstractId: { type: "string", required: false, input: false },
                        termsUrl: { type: "string", required: false, input: false },
                        privacyUrl: { type: "string", required: false, input: false },
                        // Custom domain
                        customDomain: { type: "string", required: false, input: false },
                        customDomainVerificationToken: { type: "string", required: false, input: false },
                        domainVerifiedAt: { type: "date", required: false, input: false },
                        domainSslStatus: { type: "string", required: false, input: false },
                        // SMTP
                        fromEmail: { type: "string", required: false, input: false },
                        fromName: { type: "string", required: false, input: false },
                        smtpHost: { type: "string", required: false, input: false },
                        smtpPort: { type: "number", required: false, input: false },
                        smtpSecure: { type: "boolean", required: false, input: false },
                        smtpUser: { type: "string", required: false, input: false },
                        smtpPass: { type: "string", required: false, input: false },
                        // Plan / status
                        plan: { type: "string", required: false, input: false },
                        status: { type: "string", required: false, input: false },
                    },
                },
                member: {
                    modelName: "member",
                    additionalFields: {
                        // PRIVACY: records which user invited each member.
                        // NULL for pre-existing members (owner-invited, members who
                        // joined via the SHARED_DEFAULT_ORG_ID flow, or members
                        // created before this column existed).
                        // The afterAcceptInvitation hook below populates this
                        // automatically when an admin invites a member.
                        // input: false → not settable via Better Auth's create-member
                        // endpoint; the hook is the sole writer.
                        invitedBy: {
                            type: "string",
                            required: false,
                            input: false,
                            references: {
                                model: "user",
                                field: "id",
                                onDelete: "set null",
                            },
                        },
                    },
                },
            },
            organizationHooks: {
                /**
                 * After Better Auth creates the member row from an accepted
                 * invitation, copy invitation.inviterId → member.invitedBy.
                 * The internal createMember call doesn't pass this through, so we
                 * patch it in here.
                 */
                afterAcceptInvitation: async ({ invitation, member: newMember }) => {
                    if (invitation?.inviterId && newMember?.id) {
                        const { execute } = await import("@plutomis/db");
                        await execute(
                            "UPDATE member SET invitedBy = ? WHERE id = ?",
                            [invitation.inviterId, newMember.id],
                        );
                    }
                },
            },
        }),
    ],
    databaseHooks: {
        user: {
            create: {
                /**
                 * Plutomis Community first-run setup: the first account created on a new installation is its administrator
                 * (the owner of the one workspace). After that, only people invited from Settings > Members can sign up,
                 * unless SIGNUPS_OPEN=true.
                 */
                before: async (user) => {
                    if (String(process.env.SIGNUPS_OPEN ?? "").toLowerCase() === "true") return { data: user };
                    const invite = inviteContext.getStore();
                    if (invite && invite.email.toLowerCase() === String(user.email ?? "").toLowerCase()) return { data: user };
                    const { queryOne } = await import("@plutomis/db");
                    const existing = await queryOne("SELECT id FROM user LIMIT 1");
                    if (!existing) return { data: user };
                    const pending = await queryOne("SELECT id FROM invitation WHERE LOWER(email) = LOWER(?) AND status = 'pending' AND expiresAt > NOW() LIMIT 1", [user.email]);
                    if (pending) return { data: user };
                    throw new APIError("FORBIDDEN", { message: "Sign-up is closed on this Plutomis installation. Ask its administrator for an invitation." });
                },
                /**
                 * After a new Better Auth user is created:
                 * 1. Returning user (old-style profile with no auth_user_id yet):
                 *    → link auth account, don't create a new org.
                 * 2. Brand-new user:
                 *    → create org + owner membership + default workspace + user_profiles row.
                 *
                 * NOTE: we don't use auth.api.createOrganization() here because it
                 * requires an authenticated session. This runs in the post-signup
                 * hook with no session context, so direct INSERTs are required.
                 */
                after: async (user) => {
                    const { execute, queryOne } = await import("@plutomis/db");
                    // --- Case 0: Accepting an invitation ---
                    // The invitation accept route runs sign-up inside inviteContext. Join the
                    // inviter's org with the invited role instead of provisioning a new org.
                    const invite = inviteContext.getStore();
                    if (invite && invite.email.toLowerCase() === user.email.toLowerCase()) {
                        const { attachInvitedMember } = await import("../services/invitation.service.js");
                        await attachInvitedMember(user, invite);
                        return;
                    }
                    // --- Case 1: Returning user with an existing pre-org profile ---
                    // (e.g., they signed up via magic link or employee invite before
                    // this migration, and their user_profiles row has no auth_user_id)
                    const existingProfile = await queryOne(`SELECT id, role FROM user_profiles WHERE LOWER(email) = LOWER(?) LIMIT 1`, [user.email]);
                    if (existingProfile) {
                        await execute(`UPDATE user_profiles SET auth_user_id = ?, updated_at = NOW(3) WHERE id = ?`, [user.id, existingProfile.id]);
                        // NOTE: no new org created for returning users — they already
                        // have one via the backfill. If they're an orphan (no member row),
                        // handle that in a separate orphan-recovery migration.
                        return;
                    }
                    // --- Case 2: Brand-new user ---
                    // If SHARED_DEFAULT_ORG_ID is set, add the user to that shared
                    // org as a member (default-tier seat-based customers live in this
                    // one shared org). Otherwise create a new per-user org (legacy).
                    const sharedOrgId = process.env.SHARED_DEFAULT_ORG_ID;
                    let orgId = null;
                    let isSharedOrg = false;
                    if (sharedOrgId) {
                        const sharedOrg = await queryOne(`SELECT id FROM organizations WHERE id = ? LIMIT 1`, [sharedOrgId]);
                        if (sharedOrg) {
                            orgId = sharedOrg.id;
                            isSharedOrg = true;
                        }
                        else {
                            console.warn(`[SIGNUP] SHARED_DEFAULT_ORG_ID=${sharedOrgId} is set but the org does not exist — falling back to creating a new per-user org.`);
                        }
                    }
                    const profileId = randomUUID();
                    const memberId = randomUUID();
                    if (isSharedOrg && orgId) {
                        // (a) Member row in the shared org — direct signups (no invite
                        //     token) join as 'admin' so they can immediately invite other
                        //     teammates, manage content, and use admin features in the
                        //     shared org. Invited users (via accept-invitation flow) get
                        //     whatever role the invitation specified — typically 'member'.
                        //     invitedBy = NULL: there is no inviter in the
                        //     SHARED_DEFAULT_ORG_ID auto-join path; these members are
                        //     visible to all admins in the org (privacy pre-existing rule).
                        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt)
               VALUES (?, ?, ?, 'admin', NULL, NOW(3), NOW(3))`, [memberId, orgId, user.id]);
                        // (b) Default workspace attached to the shared org
                        const workspaceId = randomUUID();
                        await execute(`INSERT INTO workspaces
                 (id, name, owner_user_id, organization_id, is_default, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, NOW(3), NOW(3))`, [workspaceId, `${user.name || "Default"}'s Workspace`, user.id, orgId]);
                        await addOwnerWorkspaceRow(execute, workspaceId, user.id);
                    }
                    else {
                        // Personal org path (docs/org-subscriptions.md R1): every signup is its own customer.
                        orgId = randomUUID();
                        const workspaceId = randomUUID();
                        const orgSlug = `org-${user.id}`.slice(0, 64); // unique per user; slug is NOT the join key
                        const orgName = `${user.name || user.email}'s Organization`;
                        // (a) The org: Plutomis branding, plan free, the user is owner and the billing owner.
                        //     Migration 97 adds kind and billing_owner_user_id; an older database still gets the org without them.
                        try {
                            await execute(`INSERT INTO organizations
                 (id, name, slug, createdAt, plan, status,
                   app_name, primary_color, accent_color, owner_user_id, kind, billing_owner_user_id)
               VALUES (?, ?, ?, NOW(3), 'free', 'active',
                       'Plutomis', '#6366f1', '#8b5cf6', ?, 'personal', ?)`, [orgId, orgName, orgSlug, user.id, user.id]);
                        }
                        catch (err: any) {
                            if (err?.errno !== 1054 && err?.code !== "ER_BAD_FIELD_ERROR") throw err;
                            await execute(`INSERT INTO organizations
                 (id, name, slug, createdAt, plan, status,
                   app_name, primary_color, accent_color, owner_user_id)
               VALUES (?, ?, ?, NOW(3), 'free', 'active',
                       'Plutomis', '#6366f1', '#8b5cf6', ?)`, [orgId, orgName, orgSlug, user.id]);
                        }
                        // (b) Owner membership in member table. invitedBy = NULL: the user is the org owner.
                        await execute(`INSERT INTO member (id, organizationId, userId, role, invitedBy, createdAt, updatedAt)
               VALUES (?, ?, ?, 'owner', NULL, NOW(3), NOW(3))`, [memberId, orgId, user.id]);
                        // (c) Default workspace inside the org, and the owner's workspace_members row
                        await execute(`INSERT INTO workspaces
                 (id, name, owner_user_id, organization_id, is_default, created_at, updated_at)
               VALUES (?, ?, ?, ?, 1, NOW(3), NOW(3))`, [workspaceId, `${user.name || "Default"}'s Workspace`, user.id, orgId]);
                        await addOwnerWorkspaceRow(execute, workspaceId, user.id);
                    }
                    // (d) User profile row (subscription_status defaults to 'inactive';
                    //     the user is added to the org as 'member', not 'owner' — they
                    //     can later upgrade to whitelabel which may flip their role).
                    //     FIX: role defaults to 'member', not 'admin'. Role is per-org now.
                    //     Only 'super_admin' is global (set via admin panel).
                    await execute(`INSERT INTO user_profiles
               (id, email, full_name, role, auth_user_id, subscription_status, created_at, updated_at)
             VALUES (?, ?, ?, 'member', ?, 'active', NOW(3), NOW(3))`, [profileId, user.email, user.name, user.id]);

                    // ── PostHog: identify + user.signed_up ────────────────────────
                    // Use a standalone posthog-node instance here — the databaseHook
                    // context has no Fastify reference, so we can't use fastify.posthog.
                    // The plugin's no-op fallback (POSTHOG_ENABLED=false or missing key)
                    // makes these calls free when analytics isn't configured.
                    try {
                        const { PostHog } = await import("posthog-node");
                        const enabled = (process.env.POSTHOG_ENABLED ?? "false").toLowerCase() === "true";
                        const key = process.env.POSTHOG_PROJECT_API_KEY || "";
                        if (enabled && key && !key.startsWith("phc_placeholder")) {
                            const ph = new PostHog(key, {
                                host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
                                flushInterval: 1000,
                                disableGeoip: false,
                            });
                            ph.identify({
                                distinctId: user.id,
                                properties: {
                                    $set: {
                                        email: user.email,
                                        name: user.name,
                                        emailVerified: !!user.emailVerified,
                                        signup_source: isSharedOrg ? "shared_org" : "new_org",
                                        organization_id: orgId,
                                    },
                                },
                            });
                            ph.capture({
                                distinctId: user.id,
                                event: "user.signed_up",
                                properties: {
                                    signup_source: isSharedOrg ? "shared_org" : "new_org",
                                    organization_id: orgId,
                                    has_workspace: true,
                                },
                            });
                            // Don't await — fire and forget; SDK batches and flushes.
                            setTimeout(() => ph.shutdown().catch(() => {}), 5000);
                        }
                    }
                    catch (err) {
                        // Analytics should never block signup
                        console.warn("[SIGNUP] PostHog capture failed:", err);
                    }
                },
            },
        },
        session: {
            create: {
                /**
                 * After a session is created (user signs in):
                 * Automatically set activeOrganizationId based on user's membership.
                 * This ensures the session knows which org to use without requiring
                 * the frontend to call setActiveOrganization().
                 */
                after: async (session) => {
                    const { execute, queryOne } = await import("@plutomis/db");
                    // Skip if already set
                    if (session.activeOrganizationId) return;

                    // Find the user's org (prefer owner role, otherwise first membership)
                    const org = await queryOne(`
                        SELECT m.organizationId as orgId, m.role
                        FROM member m
                        WHERE m.userId = ?
                        ORDER BY m.role = 'owner' DESC, m.createdAt ASC
                        LIMIT 1
                    `, [session.userId]);

                    if (org?.orgId) {
                        // Update the session to set activeOrganizationId
                        await execute(`
                            UPDATE session 
                            SET activeOrganizationId = ? 
                            WHERE id = ?
                        `, [org.orgId, session.id]);
                    }
                },
            },
        },
    },
});
