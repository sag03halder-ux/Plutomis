import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { orgApi, type InviteInput, type OrgRole } from "@/lib/api/org-api";
import { queryKeys } from "@/lib/query";
import { orgErrorMessage } from "@/components/org/org-model";
import { useAuth } from "@/contexts/AuthContext";

/**
 * The signed-in person's organization. `null` data with no error means the server answered something that is not an organization
 * (an older server): screens then keep today's behaviour instead of guessing.
 */
export function useOrg() {
  const { isSignedIn } = useAuth();
  return useQuery({
    queryKey: queryKeys.org.current,
    // No abort signal: the app shell can remount while this is on its way, and an aborted request was asked for again (two calls per page load).
    queryFn: () => orgApi.current(),
    enabled: !!isSignedIn,
    staleTime: 60_000,
    retry: false,
  });
}

export function useOrgMembers(enabled = true) {
  return useQuery({
    queryKey: queryKeys.org.members,
    queryFn: ({ signal }) => orgApi.members(signal),
    enabled,
    retry: false,
  });
}

/** The shared seat pool. Any member may read it. */
export function useOrgSeats() {
  const { isSignedIn } = useAuth();
  return useQuery({
    queryKey: queryKeys.org.seats,
    queryFn: ({ signal }) => orgApi.seats(signal),
    enabled: !!isSignedIn,
    staleTime: 15_000,
    retry: false,
  });
}

function useOrgMutation<V, R = unknown>(fn: (v: V) => Promise<R>, success?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      if (success) toast.success(success);
      qc.invalidateQueries({ queryKey: queryKeys.org.all });
    },
    // The caller shows the error where it belongs (inside the dialog); the toast is the fallback for row actions.
  });
}

export const useInviteMember = () => useOrgMutation((v: InviteInput) => orgApi.invite(v), "Invitation sent");
export const useResendInvite = () => useOrgMutation((id: string) => orgApi.resendInvite(id), "Invitation sent again");
export const useRevokeInvite = () => useOrgMutation((id: string) => orgApi.revokeInvite(id), "Invitation revoked");
export const useUpdateMember = () => useOrgMutation((v: { userId: string; role?: Exclude<OrgRole, "owner">; workspace_ids?: string[] }) => orgApi.updateMember(v.userId, { role: v.role, workspace_ids: v.workspace_ids }));
export const useRemoveMember = () => useOrgMutation((userId: string) => orgApi.removeMember(userId), "Removed from the organization");
export const useTransferOwnership = () => useOrgMutation((v: { userId: string; confirmEmail: string }) => orgApi.transferOwnership(v.userId, v.confirmEmail), "Ownership transferred");

/** Row actions have no dialog to show an error in: say it in a toast. */
export const toastOrgError = (err: unknown) => toast.error(orgErrorMessage(err));

export const useAssignSeat = () => useOrgMutation((v: { userId: string; quantity?: number }) => orgApi.assignSeat(v.userId, v.quantity), "Seats updated");
export const useUnassignSeat = () => useOrgMutation((userId: string) => orgApi.unassignSeat(userId), "Seat unassigned");
