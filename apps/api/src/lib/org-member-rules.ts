/**
 * Who may change or remove whom in an organization.
 *
 * Any admin used to be able to make themselves (or anyone) an owner, and to demote or delete owners and other
 * admins' invitees. The Members page already shows an admin only the people they invited; these rules apply the
 * same boundary to changes, and reserve everything about owners for owners.
 */
export interface MemberRuleInput {
    callerIsSuperAdmin: boolean;
    callerRole: string | null | undefined;
    callerId: string;
    target: { userId?: string | null; invitedBy?: string | null; role?: string | null };
    /** The role being set; undefined when removing the member. */
    newRole?: string;
}

export function memberChangeProblem(input: MemberRuleInput): string | null {
    if (input.callerIsSuperAdmin) return null;
    if (input.callerRole === "owner") return null;
    if (input.callerRole !== "admin") return "Only owners and admins can manage members.";
    if (input.target.role === "owner") return "Only an owner can change or remove an owner.";
    if (input.newRole === "owner") return "Only an owner can make someone an owner.";
    const isSelf = input.target.userId === input.callerId;
    if (!isSelf && input.target.invitedBy !== input.callerId) {
        return "You can only manage the members you invited.";
    }
    return null;
}
