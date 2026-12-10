import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { aiCreditsApi, type CreditsSummary } from "@/lib/api/ai-credits-api";

export const creditsKeys = {
  all: (ws: string | null) => ["ai-credits", ws] as const,
  summary: (ws: string | null) => ["ai-credits", ws, "summary"] as const,
};

/** The credits summary of the current workspace. `enabled: false` in the data means credits are not shown to customers (off or shadow mode). Errors never block the app. */
export function useAiCredits() {
  const { workspaceId } = useWorkspace();
  return useQuery<CreditsSummary>({
    queryKey: creditsKeys.summary(workspaceId),
    queryFn: () => aiCreditsApi.summary(),
    enabled: !!workspaceId,
    staleTime: 60_000,
    retry: false,
  });
}

/** The credits summary, only when credits are enforced for this workspace (the API says `enabled`); null while loading, on an error, and in off or shadow mode. Gate every "AI credits" display on this, so with credits not enforced the old display shows exactly as before. */
export function useEnforcedCredits(): CreditsSummary | null {
  const { data } = useAiCredits();
  return data?.enabled ? data : null;
}
