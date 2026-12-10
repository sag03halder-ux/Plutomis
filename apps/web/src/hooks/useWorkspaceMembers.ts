import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { listWorkspaceMembers } from "@/lib/api/workspace-members-api";
import { queryKeys } from "@/lib/query";

/** Members of the current workspace. Empty list when the endpoint is not deployed (404). */
export function useWorkspaceMembers() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.workspace.members(workspaceId),
    queryFn: ({ signal }) => listWorkspaceMembers(workspaceId!, signal),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
  });
}
