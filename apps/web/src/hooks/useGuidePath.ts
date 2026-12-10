import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { accountsApi } from "@/lib/api/accounts-api";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { leadsApi } from "@/lib/api/leads-api";
import { templatesApi } from "@/lib/api/templates-api";
import { campaignFacts, derivePath, summarizePath, type PathSignals } from "@/lib/guides/path";
import { useWorkspaceGuideProgress } from "./useGuideProgress";

/**
 * The live state of the Getting started path. Each signal is its own request, so one that fails (or is slow) leaves only its own step
 * without a status; it is never read as "not done". Nothing here writes anything.
 */
const SAFE = { staleTime: 60_000, retry: false, refetchOnWindowFocus: true } as const;

export function usePathSignals(): { signals: PathSignals; loading: boolean } {
  const { workspaceId } = useWorkspace();
  const enabled = !!workspaceId;

  const linkedin = useQuery({
    queryKey: ["guides", workspaceId, "linkedin"],
    enabled,
    ...SAFE,
    queryFn: async () => {
      const { data, error } = await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! });
      if (error || !Array.isArray(data)) throw new Error("unreadable");
      return { total: data.length, active: data.filter((a: { status?: string | null }) => (a.status ?? "active") === "active").length };
    },
  });
  const email = useQuery({
    queryKey: ["guides", workspaceId, "email"],
    enabled,
    ...SAFE,
    queryFn: async () => {
      const { data, error } = await accountsApi.listEmailAccounts(workspaceId!);
      if (error || !Array.isArray(data)) throw new Error("unreadable");
      return { total: data.length, active: data.filter((a: { status?: string | null }) => (a.status ?? "active") === "active").length };
    },
  });
  const lists = useQuery({
    queryKey: ["guides", workspaceId, "lists"],
    enabled,
    ...SAFE,
    queryFn: async () => {
      const { data, error } = await leadsApi.listLeadSheets(workspaceId!);
      if (error || !Array.isArray(data)) throw new Error("unreadable");
      let people = 0;
      for (const sheet of data as unknown as { lead_count?: number | null }[]) people += Number(sheet.lead_count ?? 0) || 0;
      return { lists: data.length, people };
    },
  });
  const messages = useQuery({
    queryKey: ["guides", workspaceId, "messages"],
    enabled,
    ...SAFE,
    queryFn: async () => {
      const { data, error } = await templatesApi.list(workspaceId!);
      if (error || !Array.isArray(data)) throw new Error("unreadable");
      return { count: data.length };
    },
  });
  const campaigns = useQuery({
    queryKey: ["guides", workspaceId, "campaigns"],
    enabled,
    ...SAFE,
    queryFn: async () => {
      const { data, error } = await campaignsApi.list(workspaceId!);
      const facts = error ? null : campaignFacts(data);
      if (!facts) throw new Error("unreadable");
      return facts;
    },
  });

  const signals: PathSignals = {
    linkedin: linkedin.data ?? null,
    email: email.data ?? null,
    lists: lists.data ?? null,
    messages: messages.data ?? null,
    campaigns: campaigns.data ?? null,
  };
  const loading = enabled && [linkedin, email, lists, messages, campaigns].some((q) => q.isPending);
  return { signals, loading };
}

export function useGuidePath() {
  const { signals, loading } = usePathSignals();
  const { progress, setMarked } = useWorkspaceGuideProgress();
  const steps = useMemo(() => derivePath(signals, progress.marked), [signals, progress.marked]);
  const summary = useMemo(() => summarizePath(steps), [steps]);
  return { steps, summary, loading, setMarked };
}
