import { createAuthClient } from "better-auth/react";
import { organization as organizationPlugin } from "better-auth/plugins";

const API_URL = import.meta.env.VITE_API_URL || "";

export const authClient = createAuthClient({
  baseURL: API_URL,
  sessionOptions: {
    refetchOnWindowFocus: false,
    refetchWhenOffline: false,
  },
  plugins: [
    organizationPlugin(),
  ],
}) as any;

// ----------------------------------------------------------------
// Organization helpers — expose for components that need them.
// Use these instead of raw authClient.organization.* when you need
// to await the result (the plugin methods are all promise-based).
// ----------------------------------------------------------------
export const organization = {
  /** List all orgs the current user belongs to. */
  list: () => authClient.organization.list(),

  /** Switch the active org (updates session.activeOrganizationId). */
  setActive: (orgId: string) => authClient.organization.setActive({ organizationId: orgId }),

  /** Invite a user to the active org. Requires org admin/owner. */
  invite: (email: string, role: "admin" | "member" = "member") =>
    authClient.organization.invite({ email, role }),

  /** Accept an outstanding invitation. */
  acceptInvitation: (invitationId: string) =>
    authClient.organization.acceptInvitation({ invitationId }),

  /** Reject an invitation. */
  rejectInvitation: (invitationId: string) =>
    authClient.organization.rejectInvitation({ invitationId }),

  /** Cancel a sent invitation (org admin/owner only). */
  cancelInvitation: (invitationId: string) =>
    authClient.organization.cancelInvitation({ invitationId }),

  /** List all invitations for the active org. */
  listInvitations: () => authClient.organization.listInvitations(),

  /** List all members of the active org. */
  listMembers: () => authClient.organization.listMembers(),

  /** Remove a member from the active org. */
  removeMember: (memberId: string) =>
    authClient.organization.removeMember({ memberId }),

  /** Update a member's role. */
  updateMemberRole: (memberId: string, role: "admin" | "member") =>
    authClient.organization.updateMemberRole({ memberId, role }),

  /** Get the current user's membership in the active org. */
  getActiveMember: () => authClient.organization.getActiveMember(),
};

export const { useSession, signIn, signUp, signOut } = authClient;
