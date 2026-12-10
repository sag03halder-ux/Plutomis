import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getFundingSuiteStatus } from "@/lib/api/funding-suite-api";

export const fundingSuiteKey = (ws: string | null) => ["funding-suite", ws] as const;

/**
 * Is the Funding suite on for the current workspace? While the answer is loading, and when it fails, the answer is "off": a failure can never show half a
 * suite, and a workspace without the flag never sees a switcher flash. `loading` is true until the workspace is known and its first answer is in (the funding routes wait for it instead of bouncing a reload).
 */
export function useFundingSuite(): { enabled: boolean; loading: boolean } {
  const { workspaceId } = useWorkspace();
  const q = useQuery({
    queryKey: fundingSuiteKey(workspaceId),
    queryFn: ({ signal }) => getFundingSuiteStatus(signal),
    enabled: !!workspaceId,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { enabled: q.data?.enabled === true, loading: !workspaceId || q.isPending };
}
