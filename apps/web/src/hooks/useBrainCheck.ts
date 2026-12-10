import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getFill, getOverview, getSummary, listFindings, type FindingStatus } from "@/lib/api/brain-check-api";
import { queryKeys } from "@/lib/query";

/** Overview of the Brain check. While a run is going it polls so the screen shows the result as soon as it is done. */
export function useBrainOverview() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.brainCheck.overview(workspaceId),
    queryFn: ({ signal }) => getOverview(signal),
    enabled: !!workspaceId,
    refetchInterval: (q) => (q.state.data?.running ? 2500 : false),
  });
}

export function useBrainFindings(status: FindingStatus | "all") {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.brainCheck.findings(workspaceId, status),
    queryFn: ({ signal }) => listFindings(status, signal),
    enabled: !!workspaceId,
  });
}

export function useBrainFill(enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.brainCheck.fill(workspaceId), queryFn: ({ signal }) => getFill(signal), enabled: !!workspaceId && enabled });
}

/** The small strip in the Docs header. Quiet on a failure: a missing score is not an error worth showing there. */
export function useBrainSummary() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.brainCheck.summary(workspaceId), queryFn: ({ signal }) => getSummary(signal), enabled: !!workspaceId, staleTime: 60_000, retry: false });
}

export function useInvalidateBrain() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.brainCheck.all(workspaceId) });
  };
}
