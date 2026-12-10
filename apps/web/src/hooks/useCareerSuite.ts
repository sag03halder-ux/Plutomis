import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { careerApi } from "@/lib/api/career-api";

export const careerSuiteKey = (ws: string | null) => ["career-suite", ws] as const;

/**
 * Is the Career suite (Plutomis Career) on for the current workspace? Same rules as useFundingSuite: while loading, and when the answer fails, it is
 * "off", so a workspace without the flag never sees a switcher option flash. `loading` is true until the workspace is known and its first answer is in.
 */
export function useCareerSuite(): { enabled: boolean; loading: boolean } {
  const { workspaceId } = useWorkspace();
  const q = useQuery({
    queryKey: careerSuiteKey(workspaceId),
    queryFn: ({ signal }) => careerApi.status(signal),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { enabled: q.data?.enabled === true, loading: !workspaceId || q.isPending };
}
