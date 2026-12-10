import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type CrmObjectType } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";

/** Definitions of the custom properties of one object type (cached for a few minutes: they change rarely). */
export function usePropertyDefinitions(objectType: CrmObjectType) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.crm.properties(workspaceId, objectType),
    queryFn: ({ signal }) => crmApi.listProperties(objectType, signal),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
  });
}

export function useTags() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.crm.tags(workspaceId),
    queryFn: ({ signal }) => crmApi.listTags(signal),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

/** Lead sheets ("lists") with their campaigns, and lead counts per campaign state, for the People filters. */
export function useListOptions() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.crm.listOptions(workspaceId),
    queryFn: ({ signal }) => crmApi.listOptions(signal),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

export function useViews(objectType: CrmObjectType) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.crm.views(workspaceId, objectType),
    queryFn: ({ signal }) => crmApi.listViews(objectType, signal),
    enabled: !!workspaceId,
  });
}

export function usePipelines() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.crm.pipelines(workspaceId),
    queryFn: ({ signal }) => crmApi.listPipelines(signal),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

/**
 * The caller's role in the current workspace, from the member list. While it is unknown (loading, or the members
 * endpoint is not deployed) controls stay visible: the server answers 403 for anything the role may not do.
 */
export function useWorkspaceRole() {
  const { user } = useAuth();
  const { data: members } = useWorkspaceMembers();
  const role = members?.find((m) => m.user_id === user?.id)?.role ?? null;
  return {
    role,
    isAdmin: role === null || role === "owner" || role === "admin",
    canWrite: role !== "viewer",
  };
}
