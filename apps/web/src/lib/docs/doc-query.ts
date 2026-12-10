import { docsApi } from "@/lib/api/docs-api";
import { queryKeys } from "@/lib/query";

/**
 * Query options for one doc's detail. The api-server answers 400 "Missing x-workspace-id header" until the
 * workspace is known, so a direct visit to /docs/<id> must not fire the request before then: it stays idle
 * (not loading, no error) and starts the moment the workspace id arrives.
 */
export function docDetailQueryOptions(workspaceId: string | null, id: string) {
  return {
    queryKey: queryKeys.docs.detail(workspaceId, id),
    queryFn: ({ signal }: { signal?: AbortSignal }) => docsApi.get(id, signal),
    enabled: !!workspaceId,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: Infinity,
  };
}

/** Same gate for the open-count of suggestions shown in the doc header. */
export function docSuggestionsEnabled(workspaceId: string | null, docId: string | null | undefined): boolean {
  return !!workspaceId && !!docId;
}
