import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The accepted invitation for the sign-up currently in flight.
 *
 * The Better Auth `user.create.after` hook normally provisions a brand-new org
 * for every new user. The invitation accept route runs `signUpEmail` inside
 * `inviteContext.run(...)` so the hook joins the inviter's org instead. Only a
 * request that presented a valid invitation token can set this; a plain
 * sign-up that happens to use an invited email address never sees it.
 */
export interface InviteContext {
    invitationId: string;
    organizationId: string;
    email: string;
    role: string;
    inviterId: string;
    assignedWorkspaceIds: string[];
    /** The inviter asked for a seat to be assigned on accept (named seats, Amendment A). */
    assignSeat?: boolean;
}

export const inviteContext = new AsyncLocalStorage<InviteContext>();
