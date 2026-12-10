import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAuth } from "@/contexts/AuthContext";
import { proactiveApi, type BriefingKind } from "@/lib/api/proactive-api";

/** Everything lives under ["copilot", workspaceId, ...] so one invalidation after a plan or a setting refreshes all of it. */
const useEnabled = () => {
  const { workspaceId } = useWorkspace();
  const { isSignedIn } = useAuth();
  return { workspaceId, enabled: !!isSignedIn && !!workspaceId };
};

export function useBriefingQuery(kind: BriefingKind) {
  const { workspaceId, enabled } = useEnabled();
  return useQuery({ queryKey: ["copilot", workspaceId, "briefing", kind], enabled, queryFn: () => proactiveApi.currentBriefing(kind), staleTime: 60_000, retry: false });
}

export function useSetupQuery() {
  const { workspaceId, enabled } = useEnabled();
  return useQuery({ queryKey: ["copilot", workspaceId, "setup"], enabled, queryFn: () => proactiveApi.setup(), staleTime: 60_000, retry: false });
}

export function useAlertsQuery() {
  const { workspaceId, enabled } = useEnabled();
  return useQuery({ queryKey: ["copilot", workspaceId, "alerts"], enabled, queryFn: () => proactiveApi.alerts(), staleTime: 60_000, retry: false });
}

export function useInterviewQuery() {
  const { workspaceId, enabled } = useEnabled();
  return useQuery({ queryKey: ["copilot", workspaceId, "interview"], enabled, queryFn: () => proactiveApi.interview(), staleTime: 10_000, retry: false });
}

export function useProactivePrefs() {
  const { workspaceId, enabled } = useEnabled();
  return useQuery({ queryKey: ["copilot", workspaceId, "proactive-prefs"], enabled, queryFn: () => proactiveApi.prefs(), staleTime: 60_000 });
}
