import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { recruitApi } from "@/lib/api/recruit-api";

export const recruitSuiteKey = (ws: string | null) => ["recruit-suite", ws] as const;

/**
 * Is the Recruit suite on for the current workspace (RECRUITER_SUITE on the server)? While the answer is loading, and when it fails, the answer is "off",
 * so a failure never shows half a suite. `loading` is true until the workspace is known and its first answer is in (the recruit routes wait for it).
 */
export function useRecruitSuite(): { enabled: boolean; loading: boolean } {
  const { workspaceId } = useWorkspace();
  const q = useQuery({
    queryKey: recruitSuiteKey(workspaceId),
    queryFn: ({ signal }) => recruitApi.status(signal),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { enabled: q.data?.enabled === true, loading: !workspaceId || q.isPending };
}
