import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getBusinessProfile, listProfileVersions, type ProfileView } from "@/lib/api/business-profile-api";
import { queryKeys } from "@/lib/query";

export function useBusinessProfile() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.businessProfile.view(workspaceId),
    queryFn: ({ signal }) => getBusinessProfile(signal),
    enabled: !!workspaceId,
  });
}

export function useProfileVersions(enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.businessProfile.versions(workspaceId),
    queryFn: ({ signal }) => listProfileVersions(signal),
    enabled: !!workspaceId && enabled,
  });
}

/** Puts a fresh view (returned by every write) into the cache so the other cards that read the profile update at once. */
export function useSetProfileView() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return (view: ProfileView) => {
    qc.setQueryData(queryKeys.businessProfile.view(workspaceId), view);
    qc.invalidateQueries({ queryKey: queryKeys.businessProfile.versions(workspaceId) });
    // the Content Automation page and the bot read from the profile
    qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
  };
}
