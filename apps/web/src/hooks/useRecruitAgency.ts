import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useRecruitSuite } from "@/hooks/useRecruitSuite";
// apiJson directly (not recruit-agency-api): this hook is in the main bundle (the sidebar), the agency API client stays in the lazy Recruit pages
import { apiJson } from "@/lib/api/http";

const getSettings = async (signal?: AbortSignal) => (await apiJson<{ success: true; data: { agency_mode: boolean; can_change: boolean; updated_at: string | null } }>("/api/v1/recruit/settings", { signal })).data;

export const recruitSettingsKey = (ws: string | null) => ["recruit", ws, "settings"] as const;

/**
 * Is the workspace a recruitment agency (Recruit's agency mode)? Asked only when the Recruit suite is on, so a workspace without Recruit makes no extra
 * request. While loading, and on any failure, the answer is "no": Recruit then shows its in-house screens, exactly as without agency mode.
 */
export function useRecruitAgency(): { agency: boolean; canChange: boolean; loading: boolean } {
  const { workspaceId } = useWorkspace();
  const { enabled, loading: suiteLoading } = useRecruitSuite();
  const q = useQuery({
    queryKey: recruitSettingsKey(workspaceId),
    queryFn: ({ signal }) => getSettings(signal),
    enabled: !!workspaceId && enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { agency: enabled && q.data?.agency_mode === true, canChange: q.data?.can_change === true, loading: suiteLoading || (enabled && q.isPending) };
}
