import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { suitePlansApi, type SuitesOverview } from "@/lib/api/suite-plans-api";

export const suitePlansKey = (ws: string | null) => ["suite-plans", ws] as const;

/**
 * What the current workspace's account holds of the paid suites. `enabled: false` (the default, and what a failure counts as) means suite plans are not
 * switched on: the sidebar and Settings are exactly as they were. Errors never block the app.
 */
export function useSuitePlans() {
  const { workspaceId } = useWorkspace();
  return useQuery<SuitesOverview>({
    queryKey: suitePlansKey(workspaceId),
    queryFn: ({ signal }) => suitePlansApi.overview(signal),
    enabled: !!workspaceId,
    staleTime: 2 * 60_000,
    retry: false,
  });
}
