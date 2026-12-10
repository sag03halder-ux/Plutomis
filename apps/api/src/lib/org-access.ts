/**
 * Organization access control helpers.
 * Replaces lib/user-profile-access.ts after Phase 3.
 *
 * Key decision: `super_admin` is a GLOBAL role (set via admin panel only).
 * Per-org roles are stored in the `member` table.
 * A super_admin who is also a platform operator (platform_admin flag or PLATFORM_ADMIN_EMAILS) can do anything in any org without
 * being a member. The role alone is not enough: the old white label purchase handed it to customers.
 */
import { queryOne } from "@plutomis/db";
import { orgKindOf, orgPermissions } from "./org-permissions.js";
import { anyPlatformAdminFlagged } from "../services/admin-access.service.js";
import { adminAccess, parseAllowlist } from "./platform-admin.js";
/** Returns the user's role in a specific org, or null if not a member. */
export async function getMemberRole(orgId, userId) {
    const m = await queryOne(`SELECT role, organizationId FROM member
     WHERE organizationId = ? AND userId = ?
     LIMIT 1`, [orgId, userId]);
    return m?.role ?? null;
}
/** Returns all orgs a user belongs to, with their role in each. */
export async function listUserOrgs(userId) {
    const { query } = await import("@plutomis/db");
    const rows = await query(`SELECT o.id, o.name, o.slug, m.role
     FROM organizations o
     JOIN member m ON m.organizationId = o.id
     WHERE m.userId = ?
     ORDER BY m.role = 'owner' DESC, o.name ASC`, [userId]);
    return rows.map(r => ({ ...r, role: r.role }));
}
/**
 * True only for a platform operator who also holds the global role super_admin. The role alone proves nothing: the white label
 * purchase used to hand `super_admin` to customers. The operator rule is the admin portal's (lib/platform-admin.ts adminAccess):
 * the user_profiles.platform_admin flag or an address in PLATFORM_ADMIN_EMAILS, and until anyone is flagged or listed (bootstrap)
 * the role alone still counts so a fresh install is not locked out.
 */
async function isPlatformSuperAdmin(userId: string | null | undefined): Promise<boolean> {
    if (!userId) return false;
    const profile = await queryOne(`SELECT role, platform_admin FROM user_profiles WHERE auth_user_id = ? LIMIT 1`, [userId]);
    if (profile?.role !== "super_admin") return false;
    const platformAdminFlag = Number(profile.platform_admin ?? 0) === 1;
    const allowlist = parseAllowlist(process.env.PLATFORM_ADMIN_EMAILS);
    let email = null;
    // the address only matters when the flag did not already settle it
    if (!platformAdminFlag && allowlist.size > 0) {
        email = (await queryOne("SELECT email FROM `user` WHERE id = ? LIMIT 1", [userId]))?.email ?? null;
    }
    return adminAccess({ role: "super_admin", email, platformAdminFlag, allowlist, anyFlagged: await anyPlatformAdminFlagged() }).allowed;
}
/** Returns true if user can manage org settings (brand, domain, SMTP, members). */
export async function canManageOrg(orgId, userId) {
    // A platform operator may manage any org without being a member; a bare super_admin role never opens other customers' organizations.
    if (await isPlatformSuperAdmin(userId))
        return true;
    const r = await getMemberRole(orgId, userId);
    return r === "owner" || r === "admin";
}
/** Returns true if user can edit branding for this org. */
export async function canEditBrand(orgId, userId) {
    return canManageOrg(orgId, userId);
}
/** Returns true if user can invite or remove members in this org. */
export async function canInviteMembers(orgId, userId) {
    return canManageOrg(orgId, userId);
}
/** Returns true if user can delete this org (owner transfer first required). */
export async function canDeleteOrg(orgId, userId) {
    const r = await getMemberRole(orgId, userId);
    return r === "owner";
}
/**
 * TTL for seat verification. The Stripe webhook sets
 * `user_profiles.seats_verified_at` on every subscription event. A
 * DB attacker can flip `active_seats` + `subscription_status` but
 * can't forge a recent `seats_verified_at` without a real Stripe
 * subscription. After this TTL expires, a "stale seats" warning is
 * surfaced (the user can hit the refresh endpoint to re-verify).
 *
 * Note: unlike whitelabel, we do NOT block operations on stale
 * verification — that would lock out paying users if the Stripe
 * webhook is delayed. Instead, we log warnings and let operators
 * detect suspicious activity via the audit log.
 */
const SEATS_VERIFICATION_TTL_HOURS = 24;
/**
 * Returns true if the user's seat subscription verification is stale
 * (no Stripe webhook in the last SEATS_VERIFICATION_TTL_HOURS).
 * Returns false for:
 *   - users with no stripe_customer_id (never paid — not "stale",
 *     just no subscription)
 *   - users with subscription_status NOT IN ('active','trialing')
 *     (their seats are 0 anyway)
 */
export async function seatsVerificationStale(userId) {
    // disabled — verification staleness no longer enforced
    return false;
}
/**
 * Fastify preHandler that requires a fresh seat-subscription verification
 * (seats_verified_at within SEATS_VERIFICATION_TTL_HOURS). Returns 403
 * with code='seats_verification_stale' if stale, so the client can
 * trigger a refresh.
 *
 * Apply to critical routes that create/manage customer data:
 *   - LinkedIn account create/connect
 *   - Trend monitor create
 *   - Whitelabel checkout (a paying subscription is a prerequisite)
 *   - Brand PUT (whitelabel-only fields are gated by canUseWhitelabel
 *     which checks plan + grandfather status; this is the underlying seat check)
 *
 * For the seat verification refresh, the user (or a background cron
 * every 6h) calls POST /api/v1/billing/seats/refresh.
 */
export async function requireFreshSeatsVerification(request, reply) {
    return true; // disabled
}
/**
 * Hardcoded set of user_ids that get whitelabel for free (grandfathered
 * legacy customers). Stored in code, NOT in the database, so a DB
 * attacker can't grant themselves grandfathered status.
 *
 * To grandfather a new user: add their user_id here and redeploy.
 */
/** Plutomis Community has no grandfathered accounts. */
export function isGrandfatheredUser(_userId) {
    return false;
}
/**
 * Returns true if the org has the whitelabel add-on active. No TTL:
 * the `plan` column is the source of truth, written by Stripe webhook
 * handlers on activation/cancellation. Grandfathered users bypass.
 */
/** Plutomis Community: white-label is not included, so no organization can use it. */
export async function canUseWhitelabel(_orgId, _userId) {
    return false;
}
/**
 * No TTL — verification never expires. Returns false for all users
 * (grandfathered and non-grandfathered). Kept as a stub for API
 * backward compatibility; callers can be migrated to drop this field.
 */
export async function whitelabelVerificationExpired(orgId, userId) {
    if (isGrandfatheredUser(userId)) {
        return false;
    }
    return false;
}
/**
 * Returns the org owner's auth_user_id (or null if the org has no
 * owner or the owner has been removed). Used to scope the Stripe
 * webhook's plan-update to a single user.
 */
export async function getOrgOwnerUserId(orgId) {
    const row = await queryOne(`SELECT userId AS userId FROM member
      WHERE organizationId = ? AND role = 'owner'
      LIMIT 1`, [orgId]);
    return row?.userId ?? null;
}
/** Returns true if user is a super_admin (global admin) AND a platform operator (see isPlatformSuperAdmin). The role alone is not enough. */
export async function isSuperAdmin(userId) {
    return isPlatformSuperAdmin(userId);
}
/**
 * Resolves the active org for a user:
 * 1. Use session.activeOrganizationId if set and still valid
 * 2. Fall back to the user's first member row (most recent first)
 * 3. Return null if user has no org memberships
 *
 * Used by the tenant-context plugin preHandler.
 */
export async function resolveActiveOrgId(userId, sessionActiveOrgId) {
    // 1. Active org from session — validate it still exists and user is a member
    if (sessionActiveOrgId) {
        const membership = await queryOne(`SELECT role, organizationId FROM member WHERE organizationId = ? AND userId = ? LIMIT 1`, [sessionActiveOrgId, userId]);
        if (membership)
            return sessionActiveOrgId;
    }
    // 2. Fall back: first org the user is a member of (prefer owner role)
    const first = await queryOne(`SELECT organizationId FROM member
     WHERE userId = ?
     ORDER BY role = 'owner' DESC
     LIMIT 1`, [userId]);
    return first?.organizationId ?? null;
}
/**
 * Returns true iff the caller is allowed to access billing endpoints.
 *
 * Thin wrapper over lib/org-permissions.ts (the one place the role matrix lives): `can_manage_billing` is the org owner's;
 * in the legacy shared org (kind 'shared', slug 'shared') the admins keep it until each customer has their own org.
 * Reads the user's ACTIVE org via resolveActiveOrgId() and the joined member.role + organizations.slug/kind.
 */
export async function isBillingEligible(userId) {
    const orgId = await resolveActiveOrgId(userId);
    if (!orgId) return false;
    let row;
    try {
        row = await queryOne(`SELECT m.role, o.slug, o.kind
       FROM member m
       JOIN organizations o ON o.id = m.organizationId
      WHERE m.userId = ? AND m.organizationId = ?
      LIMIT 1`, [userId, orgId]);
    }
    catch (err) {
        // migration 97 (organizations.kind) not applied yet: the slug alone marks the shared org
        if (err?.errno !== 1054 && err?.code !== "ER_BAD_FIELD_ERROR") throw err;
        row = await queryOne(`SELECT m.role, o.slug
       FROM member m
       JOIN organizations o ON o.id = m.organizationId
      WHERE m.userId = ? AND m.organizationId = ?
      LIMIT 1`, [userId, orgId]);
    }
    if (!row) return false;
    const kind = orgKindOf(row.slug, row.kind);
    if (kind === "shared") return orgPermissions(row.role, kind).can_manage_billing;
    // everywhere else the subscription is the billing owner's (the owner, unless billing was left with a previous owner)
    let billingOwner = null;
    try {
        const o = await queryOne(`SELECT owner_user_id, billing_owner_user_id FROM organizations WHERE id = ? LIMIT 1`, [orgId]);
        billingOwner = o?.billing_owner_user_id ?? o?.owner_user_id ?? null;
    }
    catch (err) {
        if (err?.errno !== 1054 && err?.code !== "ER_BAD_FIELD_ERROR") throw err;
    }
    if (billingOwner) return billingOwner === userId;
    return orgPermissions(row.role, kind).can_manage_billing;
}
