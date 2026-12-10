/**
 * The organization role matrix (docs/org-subscriptions.md section 1). Pure: no database, no request.
 *
 * Roles: owner (exactly one, pays), admin, member. One function says what each role may do; every route and
 * `/api/v1/orgs/current` use it, so the rules cannot drift apart.
 *
 * Transition: the legacy shared org (`kind = 'shared'`, slug 'shared') holds many unrelated customers who all joined as
 * `admin`, and its admins have always been the ones allowed to bill. Until each customer has their own org (the migration in
 * docs/org-subscriptions.md section 4) that one rule is kept for kind 'shared' so deploying this does not lock anyone out of
 * billing. Nothing else is granted to people in a shared org because of it.
 */

export type OrgRole = "owner" | "admin" | "member";
export type OrgKind = "personal" | "whitelabel" | "shared";

export const ORG_ROLES: readonly OrgRole[] = ["owner", "admin", "member"];

export interface OrgPermissions {
    /** Invite, remove, change workspace access of people. */
    can_manage_members: boolean;
    /** Rename, archive and assign workspaces. */
    can_manage_workspaces: boolean;
    /** Create a workspace. */
    can_create_workspace: boolean;
    /** See billing, buy or change seats, activate white label. */
    can_manage_billing: boolean;
    /** Edit the org's branding (the white label upgrade itself is gated by the plan elsewhere). */
    can_manage_branding: boolean;
    /** Hand the org to someone else, delete the org. */
    can_transfer_ownership: boolean;
    /** Assign and unassign named seats (Amendment A). Buying seats stays with `can_manage_billing`. */
    can_assign_seats: boolean;
}

const NONE: OrgPermissions = {
    can_manage_members: false,
    can_manage_workspaces: false,
    can_create_workspace: false,
    can_manage_billing: false,
    can_manage_branding: false,
    can_transfer_ownership: false,
    can_assign_seats: false,
};

export function isOrgRole(value: unknown): value is OrgRole {
    return value === "owner" || value === "admin" || value === "member";
}

export function orgKindOf(slug: string | null | undefined, kind: string | null | undefined): OrgKind {
    if (kind === "shared" || kind === "whitelabel" || kind === "personal") return kind;
    // before migration 97 there is no kind column: the slug is what marked the shared org (a NULL slug counted as shared too)
    return slug === "shared" || slug === null ? "shared" : "personal";
}

export function orgPermissions(role: string | null | undefined, kind: OrgKind = "personal"): OrgPermissions {
    // Plutomis Community has no roles: every member has the owner's permissions, and there is no billing, branding or seats.
    if (isOrgRole(role)) {
        return {
            can_manage_members: true,
            can_manage_workspaces: true,
            can_create_workspace: true,
            can_manage_billing: false,
            can_manage_branding: false,
            can_transfer_ownership: kind !== "shared",
            can_assign_seats: false,
        };
    }
    if (role === "owner") {
        return {
            can_manage_members: true,
            can_manage_workspaces: true,
            can_create_workspace: true,
            can_manage_billing: true,
            can_manage_branding: true,
            can_transfer_ownership: kind !== "shared",
            can_assign_seats: true,
        };
    }
    if (role === "admin") {
        return {
            can_manage_members: true,
            can_manage_workspaces: true,
            can_create_workspace: true,
            // legacy: in the shared org an admin has always been the biller
            can_manage_billing: kind === "shared",
            can_manage_branding: true,
            can_transfer_ownership: false,
            can_assign_seats: true,
        };
    }
    return { ...NONE };
}

/** Which role may be given by an invitation. Admins are made by the owner only; an admin invites members. */
export function canInviteRole(callerRole: string | null | undefined, inviteRole: string): boolean {
    if (inviteRole !== "admin" && inviteRole !== "member") return false;
    if (callerRole === "owner") return true;
    if (callerRole === "admin") return inviteRole === "member";
    return false;
}

export type MemberAction = "change_role" | "set_workspaces" | "remove";

export interface MemberActionInput {
    callerRole: string | null | undefined;
    callerId: string;
    targetId: string;
    targetRole: string | null | undefined;
    action: MemberAction;
    /** For change_role: the role being set. */
    newRole?: string;
}

export interface Problem {
    status: 400 | 403;
    code: string;
    message: string;
}

/** null when the caller may do it, otherwise why not. The owner is only ever changed by an ownership transfer. */
export function memberActionProblem(input: MemberActionInput): Problem | null {
    const { callerRole, callerId, targetId, targetRole, action } = input;
    const self = callerId === targetId;
    // leaving: anyone but the owner may remove themselves
    if (action === "remove" && self) {
        if (callerRole === "owner") {
            return { status: 403, code: "owner_cannot_leave", message: "The owner cannot leave the organization. Transfer ownership first." };
        }
        return callerRole === "admin" || callerRole === "member" ? null : { status: 403, code: "forbidden", message: "You are not a member of this organization." };
    }
    if (callerRole !== "owner" && callerRole !== "admin") {
        return { status: 403, code: "forbidden", message: "Only an owner or admin can manage members." };
    }
    if (targetRole === "owner") {
        return { status: 403, code: "owner_protected", message: "The owner can only be changed by transferring ownership." };
    }
    if (action === "change_role") {
        if (callerRole !== "owner") {
            return { status: 403, code: "role_change_owner_only", message: "Only the owner can change roles." };
        }
        if (input.newRole === "owner") {
            return { status: 400, code: "use_transfer_ownership", message: "Use transfer ownership to make someone the owner." };
        }
        if (input.newRole !== "admin" && input.newRole !== "member") {
            return { status: 400, code: "invalid_role", message: "Role must be admin or member." };
        }
        return null;
    }
    // remove another person, or set their workspace access: an admin may do it to members only
    if (callerRole === "admin" && targetRole === "admin") {
        return { status: 403, code: "admin_protected", message: "Only the owner can manage another admin." };
    }
    if (action === "set_workspaces" && targetRole === "admin") {
        return { status: 400, code: "implicit_access", message: "Admins can open every workspace of the organization." };
    }
    return null;
}
