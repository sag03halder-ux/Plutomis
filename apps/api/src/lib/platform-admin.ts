/**
 * Who may use the admin portal. The role `super_admin` is not enough: the whitelabel billing flow used to grant it to paying customers (it
 * no longer does, and cancelling demotes an unflagged holder, but profiles that bought before the change may still carry it; see
 * docs/nov-security-gaps.md), and the portal can ban and delete any user. So the portal also needs the platform operator flag
 * (user_profiles.platform_admin) or an address in PLATFORM_ADMIN_EMAILS.
 *
 * Bootstrap mode: until at least one operator is flagged or listed, the old rule (admin or super_admin role) applies, so deploying this
 * cannot lock everybody out. The admin overview shows a warning while that is the case. Pure.
 */

export type AdminAccessMode = "strict" | "bootstrap";

export interface AdminAccessInput {
    role: string | null | undefined;
    email: string | null | undefined;
    platformAdminFlag: boolean;
    /** Lowercase addresses from PLATFORM_ADMIN_EMAILS. */
    allowlist: ReadonlySet<string>;
    /** True when at least one user has the flag. */
    anyFlagged: boolean;
}

export type AdminAccess = { allowed: true; mode: AdminAccessMode } | { allowed: false; mode: AdminAccessMode; reason: "not_admin_role" | "not_platform_admin" };

export function parseAllowlist(raw: string | undefined): Set<string> {
    return new Set((raw ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function adminAccess(input: AdminAccessInput): AdminAccess {
    const mode: AdminAccessMode = input.anyFlagged || input.allowlist.size > 0 ? "strict" : "bootstrap";
    if (input.role !== "admin" && input.role !== "super_admin") return { allowed: false, mode, reason: "not_admin_role" };
    if (mode === "bootstrap") return { allowed: true, mode };
    const listed = !!input.email && input.allowlist.has(input.email.toLowerCase());
    if (input.platformAdminFlag || listed) return { allowed: true, mode };
    return { allowed: false, mode, reason: "not_platform_admin" };
}
