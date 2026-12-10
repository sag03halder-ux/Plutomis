import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getOverview, getQuality, getSummary, listExperiments, listProposals, listSignals } from "@/lib/api/learning-api";
import { queryKeys } from "@/lib/query";

export function useLearningOverview() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.overview(workspaceId), queryFn: ({ signal }) => getOverview(signal), enabled: !!workspaceId });
}
export function useLearningProposals(status: string) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.proposals(workspaceId, status), queryFn: ({ signal }) => listProposals(status, signal), enabled: !!workspaceId });
}
export function useLearningSignals(status: string) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.signals(workspaceId, status), queryFn: ({ signal }) => listSignals(status, signal), enabled: !!workspaceId });
}
export function useLearningExperiments() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.experiments(workspaceId), queryFn: ({ signal }) => listExperiments(signal), enabled: !!workspaceId });
}
export function useQuality(days: number) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.quality(workspaceId, days), queryFn: ({ signal }) => getQuality(days, signal), enabled: !!workspaceId });
}
/** The small line in the Docs header. Quiet on a failure. */
export function useLearningSummary() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.learning.summary(workspaceId), queryFn: ({ signal }) => getSummary(signal), enabled: !!workspaceId, staleTime: 60_000, retry: false });
}
export function useInvalidateLearning() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: queryKeys.learning.all(workspaceId) });
  };
}
