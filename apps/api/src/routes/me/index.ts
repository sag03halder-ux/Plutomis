import type { FastifyReply, FastifyRequest } from "fastify";
import { query, queryOne, execute } from "@plutomis/db";
import crypto from "node:crypto";
import { createPersonalOrg, userHasOrganization } from "../../services/personal-org.service.js";
import { TenantContext } from "../../lib/tenant-context.js";
import { isOrganicAttributionOrigin, recordOrganicSignup } from "../../services/organic-signup-attribution.service.js";
import { appUrlList } from "../../lib/app-url.js";
import { countryNameFromCode, getClientIp, isIndiaCountry, lookupCountryCode, normalizeLocationInput, } from "../../lib/geo.js";
/** Reported to the web app as the seat count so no seat gate ever blocks: Community has no seats. */
const COMMUNITY_SEATS = 9999;
function buildMePayload(userId, userRow, profileRow, orgs = [], appsumoOffer = false) {
    const email = userRow?.email ?? profileRow?.email ?? null;
    const fullName = profileRow?.full_name ??
        ([userRow?.first_name, userRow?.last_name].filter(Boolean).join(" ").trim() || null);
    const assignedRaw = profileRow?.assigned_workspace_ids;
    let assigned_workspace_ids = [];
    if (Array.isArray(assignedRaw)) {
        assigned_workspace_ids = assignedRaw;
    }
    else if (typeof assignedRaw === "string") {
        try {
            assigned_workspace_ids = JSON.parse(assignedRaw);
        }
        catch {
            assigned_workspace_ids = [];
        }
    }
    // Determine active org: prefer the one with role='owner', otherwise first member row
    const activeOrg = orgs.find(o => o.role === "owner") ?? orgs[0] ?? null;
    // Global role: only super_admin is global. Everyone else is 'member' by default
    // unless they are the org owner (orgRole in member table).
    const globalRole = profileRow?.role ?? "member";
    const orgRole = activeOrg?.role ?? null;
    return {
        id: userId,
        user_id: userId,
        $id: userId,
        email,
        name: fullName,
        full_name: fullName,
        fullName,
        // Global role: only super_admin has meaning at global scope.
        // All other roles are derived from the org member table.
        role: globalRole,
        avatar_url: userRow?.image_url ?? profileRow?.avatar_url ?? null,
        avatarUrl: userRow?.image_url ?? profileRow?.avatar_url ?? null,
        active_workspace_id: userRow?.active_workspace_id ?? null,
        activeWorkspaceId: userRow?.active_workspace_id ?? null,
        assigned_workspace_ids,
        // Plutomis Community: there is no subscription. Every account is active, with no seat limit.
        edition: "community",
        subscription_status: "active",
        subscriptionStatus: "active",
        active_seats: COMMUNITY_SEATS,
        activeSeats: COMMUNITY_SEATS,
        // part of active_seats: seats from redeemed AppSumo codes (migration 193; 0 before it) and seats given free by agreement
        lifetime_seats: Number(profileRow?.lifetime_seats ?? 0) || 0,
        complimentary_seats: Number(profileRow?.complimentary_seats ?? 0) || 0,
        price_per_seat: profileRow?.price_per_seat ?? "25.00",
        pricePerSeat: profileRow?.price_per_seat ?? "25.00",
        subscription_expires: null,
        subscription_cancel_at: null,
        // The Billing page keys its subscription view off this field; Razorpay users fall back to their Razorpay customer.
        stripe_customer_id: userRow?.stripe_customer_id ?? profileRow?.stripe_customer_id ?? null,
        stripe_subscription_id: userRow?.stripe_subscription_id ?? profileRow?.stripe_subscription_id ?? null,
        created_at: userRow?.created_at ?? profileRow?.created_at ?? new Date().toISOString(),
        // Detected at signup/first login; decides the payment provider.
        country: profileRow?.country ?? null,
        payment_provider_hint: null,
        // Set on the first confirmed purchase; NULL for users who never paid.
        payment_provider: profileRow?.payment_provider ?? null,
        billing_currency: profileRow?.billing_currency ?? "USD",
        razorpay_subscription_id: profileRow?.razorpay_subscription_id ?? null,
        // Set while a Stripe customer is being asked to move to Razorpay: the date access ends if they have not.
        // (null for everyone when BILLING_NEW_CUSTOMER_PROVIDER=stripe: the move is over, nobody is asked to move)
        billing_move_deadline: null,
        // A live white-label add-on is a paid subscription of its own (null when there is none).
        whitelabel_status: profileRow?.whitelabel_status ?? null,
        // True only for an account in a running seat trial that pays for nothing and holds no AppSumo code (lib/appsumo-offer.ts).
        appsumo_offer_eligible: appsumoOffer === true,
        // --- Org-aware fields (Phase 3+, primary model after Phase 6) ---
        active_organization_id: activeOrg?.id ?? null,
        activeOrganizationId: activeOrg?.id ?? null,
        organization_role: orgRole,
        organizations: orgs.map(o => ({
            id: o.id,
            name: o.name,
            slug: o.slug,
            role: o.role,
            app_name: o.app_name,
            primary_color: o.primary_color,
            accent_color: o.accent_color,
        })),
    };
}
async function ensureUserRows(fastify, userId) {
    let userRow = await queryOne("SELECT * FROM users WHERE id = ? LIMIT 1", [userId]);
    const profileRow = await queryOne("SELECT * FROM user_profiles WHERE auth_user_id = ? LIMIT 1", [userId]);
    let email = userRow?.email ?? profileRow?.email ?? null;
    let fullName = profileRow?.full_name ?? null;
    if (!email || !fullName) {
        email = email ?? `user-${userId}@placeholder.local`;
        fullName = fullName ?? "User";
    }
    if (!userRow) {
        try {
            await execute("INSERT INTO users (id, email, first_name, last_name, created_at) VALUES (?, ?, ?, ?, NOW())", [
                userId,
                email,
                fullName?.split(" ")[0] ?? null,
                fullName?.split(" ").slice(1).join(" ") || null,
            ]);
        }
        catch (err) {
            fastify.log.warn(`[me] User insert skipped for ${userId}: ${err}`);
        }
        userRow = await queryOne("SELECT * FROM users WHERE id = ? LIMIT 1", [userId]);
    }
    let profile = profileRow ?? null;
    if (!profile) {
        try {
            await execute(`INSERT INTO user_profiles (id, auth_user_id, email, full_name, role, subscription_status, active_seats, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`, [
                crypto.randomUUID(),
                userId,
                email,
                fullName,
                // FIX: 'admin' is wrong — role is now per-org, not global.
                // Default to 'member' (lowest org privilege). Only super_admin
                // is set globally via the admin panel.
                "member",
                "inactive",
                0,
            ]);
        }
        catch (err) {
            fastify.log.warn(`[me] Profile insert skipped for ${userId}: ${err}`);
        }
        profile = await queryOne("SELECT * FROM user_profiles WHERE auth_user_id = ? LIMIT 1", [userId]);
    }
    // Auto-create default workspace if none exists (first Clerk signup)
    // Check owner, assigned_workspace_ids, AND member_ids before auto-creating
    const existingWorkspaces = await query(`SELECT DISTINCT w.* FROM workspaces w
     WHERE w.owner_user_id = ?
     OR w.id IN (
       SELECT assigned_ws.value COLLATE utf8mb4_unicode_ci
       FROM JSON_TABLE(
         (SELECT COALESCE(assigned_workspace_ids, '[]') FROM user_profiles WHERE auth_user_id = ?),
         '$[*]' COLUMNS (value VARCHAR(255) PATH '$')
       ) AS assigned_ws
     )
     OR JSON_CONTAINS(COALESCE(w.member_ids, '[]'), JSON_QUOTE(?))`, [userId, userId, userId]);
    // An employee who was invited to an org joins the workspaces they were assigned; they never get a workspace of their own
    // (docs/org-subscriptions.md R7). Until an admin assigns one they simply have none.
    const invitedEmployee = existingWorkspaces.length === 0
        ? await queryOne("SELECT 1 AS yes FROM member WHERE userId = ? AND invitedBy IS NOT NULL LIMIT 1", [userId])
        : null;
    if (existingWorkspaces.length === 0 && !invitedEmployee && !(await userHasOrganization(userId))) {
        // a person with no organization at all (for example removed from an employer's org) becomes the owner of a personal one
        try {
            const created = await createPersonalOrg({ id: userId, name: fullName, email: userRow?.email ?? profile?.email ?? null });
            fastify.log.info(`[me] Created a personal organization (${created.orgId}) for user ${userId} who had none`);
            return { userRow: userRow ?? null, profileRow: profile };
        }
        catch (err) {
            fastify.log.warn(`[me] Personal organization insert skipped for ${userId}: ${err}`);
        }
    }
    if (existingWorkspaces.length === 0 && !invitedEmployee) {
        const workspaceId = crypto.randomUUID();
        const firstName = fullName?.split(" ")[0] ?? "My";
        const workspaceName = `${firstName}'s Workspace`;
        try {
            await execute("INSERT INTO workspaces (id, name, owner_user_id, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, NOW(), NOW())", [workspaceId, workspaceName, userId, true]);
            fastify.log.info(`[me] Auto-created default workspace "${workspaceName}" (${workspaceId}) for user ${userId}`);
        }
        catch (err) {
            fastify.log.warn(`[me] Workspace insert skipped for ${userId}: ${err}`);
        }
    }
    return { userRow: userRow ?? null, profileRow: profile };
}
const meRoutes = async (fastify) => {
    fastify.addHook("preHandler", fastify.authenticate);
    fastify.get("/api/v1/me", async (request, reply) => {
        const userId = request.auth.userId;
        const tenant = await TenantContext.resolve(userId);
        const { userRow, profileRow } = await ensureUserRows(fastify, userId);
        // Fetch org memberships (Phase 3+: org-aware; returns empty during Phase 1-2)
        const orgs = await query(`SELECT o.id, o.name, o.slug, o.app_name, o.primary_color, o.accent_color, m.role
       FROM organizations o
       JOIN member m ON m.organizationId = o.id
       WHERE m.userId = ?
       ORDER BY m.role = 'owner' DESC, o.name ASC`, [userId]);
        return reply.send({
            success: true,
            data: buildMePayload(userId, userRow, profileRow, orgs),
            tenant: {
                orgId: tenant.orgId,
                orgRole: tenant.orgRole,
            },
        });
    });
    fastify.post("/api/v1/me/organic-signup-attribution", async (request: FastifyRequest & { auth: { userId: string } }, reply: FastifyReply) => {
        if (!isOrganicAttributionOrigin(request.headers.origin) || request.headers["x-impersonation-token"]) {
            return reply.code(403).send({ success: false });
        }
        await recordOrganicSignup(request.auth.userId, request.body);
        return reply.send({ success: true });
    });
    fastify.put("/api/v1/me", async (request, reply) => {
        const userId = request.auth.userId;
        const body = request.body || {};
        const tenant = await TenantContext.resolve(userId);
        const { userRow, profileRow } = await ensureUserRows(fastify, userId);
        const userUpdates = {};
        if (typeof body.email === "string")
            userUpdates.email = body.email;
        if (typeof body.name === "string" || typeof body.full_name === "string") {
            const name = body.full_name || body.name;
            userUpdates.first_name = name.split(" ")[0] ?? null;
            userUpdates.last_name = name.split(" ").slice(1).join(" ") || null;
        }
        if (Object.keys(userUpdates).length > 0 && userRow) {
            const setClauses = Object.keys(userUpdates).map(k => `${k} = ?`);
            const setValues = Object.values(userUpdates);
            await execute(`UPDATE users SET ${setClauses.join(", ")} WHERE id = ?`, [...setValues, userId]);
        }
        const profileUpdates = {};
        if (typeof body.email === "string")
            profileUpdates.email = body.email;
        if (typeof body.name === "string")
            profileUpdates.full_name = body.name;
        if (typeof body.full_name === "string")
            profileUpdates.full_name = body.full_name;
        if (typeof body.avatar_url === "string")
            profileUpdates.avatar_url = body.avatar_url;
        if (profileRow && Object.keys(profileUpdates).length > 0) {
            const setClauses = Object.keys(profileUpdates).map(k => `${k} = ?`);
            const setValues = Object.values(profileUpdates);
            await execute(`UPDATE user_profiles SET ${setClauses.join(", ")} WHERE id = ?`, [...setValues, profileRow.id]);
        }
        const refreshed = await ensureUserRows(fastify, userId);
        const orgs = await query(`SELECT o.id, o.name, o.slug, o.app_name, o.primary_color, o.accent_color, m.role
       FROM organizations o
       JOIN member m ON m.organizationId = o.id
       WHERE m.userId = ?
       ORDER BY m.role = 'owner' DESC, o.name ASC`, [userId]);
        return reply.send({
            success: true,
            data: buildMePayload(userId, refreshed.userRow, refreshed.profileRow, orgs),
        });
    });
    // POST /api/v1/me/location — store the user's location (v1 parity).
    // The COUNTRY is resolved server-side from the caller's IP (lib/geo.ts); the
    // browser only contributes region/city/timezone/language for analytics, so a
    // client can't pick its own payment provider by posting a different country.
    // Write-once: only fills user_profiles while signup_location_detected_at IS
    // NULL. If the IP can't be resolved nothing is stored and the next login
    // retries; the country stays NULL, which means Stripe.
    fastify.post("/api/v1/me/location", async (request, reply) => {
        const userId = request.auth.userId;
        const location = normalizeLocationInput(request.body);
        const { profileRow } = await ensureUserRows(fastify, userId);
        if (!profileRow) {
            return reply.code(404).send({ success: false, error: "User profile not found" });
        }
        const clientIp = getClientIp(request);
        const countryCode = lookupCountryCode(clientIp);
        const country = countryCode
            ? countryNameFromCode(countryCode)
            : process.env.GEO_ALLOW_CLIENT_COUNTRY_FALLBACK === "true"
                ? location.clientCountry
                : null;
        if (!country) {
            request.log.info({ userId, clientIp }, "[me/location] country not verifiable — not stored");
            return reply.send({ success: true, stored: false, verified: false, country: profileRow.country ?? null });
        }
        if (location.clientCountry && countryCode && !isIndiaCountry(location.clientCountry) !== !isIndiaCountry(country)) {
            request.log.warn({ userId, clientCountry: location.clientCountry, serverCountry: country }, "[me/location] client and server country disagree — using server");
        }
        const result = await execute(`UPDATE user_profiles
          SET country = ?, region = ?, city = ?, timezone = ?, language = ?, ip_address = ?,
              signup_location_detected_at = NOW(3), updated_at = NOW()
        WHERE id = ? AND signup_location_detected_at IS NULL`, [
            country,
            location.region,
            location.city,
            location.timezone,
            location.language,
            clientIp,
            profileRow.id,
        ]);
        const stored = (result?.affectedRows ?? 0) > 0;
        return reply.send({
            success: true,
            stored,
            verified: !!countryCode,
            country: stored ? country : profileRow.country ?? null,
            // The server decides what counts as India; the browser must not re-derive it.
            payment_provider_hint: null,
            // The front-end request helper unwraps `data`; the flat fields stay for existing callers.
            data: {
                stored,
                verified: !!countryCode,
                country: stored ? country : profileRow.country ?? null,
                payment_provider_hint: null,
            },
        });
    });
    // DELETE /api/v1/me — delete user account
    fastify.delete("/api/v1/me", async (request, reply) => {
        const userId = request.auth.userId;
        // 1. Delete from user_profiles
        await execute("DELETE FROM user_profiles WHERE auth_user_id = ?", [userId]);
        // 2. Delete from users
        await execute("DELETE FROM users WHERE id = ?", [userId]);
        // 3. Revoke sessions
        await execute("DELETE FROM app_sessions WHERE user_id = ?", [userId]);
        return reply.send({ success: true, message: "Account deleted" });
    });
    // POST /api/v1/me/password — change password (DIY auth)
    fastify.post("/api/v1/me/password", async (request, reply) => {
        const userId = request.auth.userId;
        const body = request.body || {};
        const newPassword = body.new_password;
        if (!newPassword || typeof newPassword !== "string" || newPassword.length < 8) {
            return reply.code(400).send({ success: false, error: "new_password must be at least 8 characters" });
        }
        const { hashPassword } = await import("../../auth/jwt.js");
        const hashed = await hashPassword(newPassword);
        await execute("UPDATE users SET password_hash = ? WHERE id = ?", [hashed, userId]);
        return reply.send({ success: true, message: "Password updated" });
    });
};
export default meRoutes;
