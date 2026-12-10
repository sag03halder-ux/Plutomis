import { useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { getFund } from "@/lib/api/fundraising-api";

/** The cache key of one fund's page (pages/FundProfile.tsx reads the same key). */
export const fundKey = (workspaceId: string | null, slug: string) => ["fundraising", workspaceId, "fund", slug] as const;

/** Loads a fund's page and data on hover or focus of a link to it, so the page opens without waiting. Never throws. */
export function usePrefetchFund() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return (slug: string) => {
    if (!workspaceId || !slug) return;
    import("@/pages/FundProfile").catch(() => undefined);
    qc.prefetchQuery({ queryKey: fundKey(workspaceId, slug), queryFn: ({ signal }) => getFund(slug, signal), staleTime: 60_000 }).catch(() => undefined);
  };
}
