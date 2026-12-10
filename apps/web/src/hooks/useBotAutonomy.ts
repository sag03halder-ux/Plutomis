import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { botAutonomyApi, type AssistSettingsPatch, type MarkReason, type SampleVerdict } from "@/lib/api/bot-api";
import { violationsByField } from "@/lib/bot";
import { queryKeys } from "@/lib/query";

const scopeOf = (campaignId: string | null | undefined) => campaignId ?? "workspace";

/** What runs for the workspace or a campaign, why Assist is on hold, the caps and budget used today. Refreshes every minute. */
export function useAutonomyStatus(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.autonomy(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botAutonomyApi.status(campaignId, signal),
    enabled: !!workspaceId,
    // while the platform finishes its own checks, look again soon so the line goes away by itself
    refetchInterval: (q) => (q.state.data?.status.checks?.state === "checking" ? 15_000 : 60_000),
    retry: false,
  });
}

/** The Assist gate as a customer may see it (one neutral line while the platform finishes its own checks). */
export function useAssistGate(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.assistGate(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botAutonomyApi.gate(campaignId, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

export function useSamples(verdict: SampleVerdict | "all", campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  const params = { verdict, campaign_id: campaignId };
  return useQuery({
    queryKey: queryKeys.bot.samples(workspaceId, params),
    queryFn: ({ signal }) => botAutonomyApi.samples({ verdict, campaign_id: campaignId, limit: 100 }, signal),
    enabled: !!workspaceId,
    refetchInterval: verdict === "pending" ? 60_000 : false,
  });
}

export function useBotMetrics(campaignId: string | null, days: number) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.metrics(workspaceId, scopeOf(campaignId), days),
    queryFn: ({ signal }) => botAutonomyApi.metrics({ campaign_id: campaignId, days }, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

export function useAutonomyEvents(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.autonomyEvents(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botAutonomyApi.events({ campaign_id: campaignId, limit: 15 }, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

/** The graduation report (advice with sample sizes). */
export function useGraduation(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ["bot", workspaceId, "graduation", scopeOf(campaignId)] as const,
    queryFn: ({ signal }) => botAutonomyApi.graduation(campaignId, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

/** What each level may do by itself (section 6.2 of the plan). */
export function useAutonomyMatrix() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: ["bot", workspaceId, "autonomy-matrix"] as const, queryFn: ({ signal }) => botAutonomyApi.matrix(signal), enabled: !!workspaceId, staleTime: Infinity });
}

export function useAutonomyActions() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
  const saveSettings = useMutation({
    mutationFn: (patch: AssistSettingsPatch) => botAutonomyApi.putSettings(patch),
    onSuccess: () => {
      toast.success("Assist settings saved");
      void refresh();
    },
  });
  const mark = useMutation({
    mutationFn: (input: { id: string; verdict: SampleVerdict; note?: string | null; reason?: MarkReason | null }) => botAutonomyApi.mark(input.id, input.verdict, input.note, input.reason),
    onSuccess: (res) => {
      if (res.paused) toast.warning("Automatic sending was paused for this campaign after too many replies were marked bad.");
      void refresh();
    },
    onError: (err) => toast.error(violationsByField(err).message),
  });
  const resume = useMutation({
    mutationFn: (campaignId: string) => botAutonomyApi.resume(campaignId),
    onSuccess: (res) => {
      toast.success(res.resumed ? "Assist resumed" : "Assist was not paused");
      void refresh();
    },
    onError: (err) => toast.error(violationsByField(err).message),
  });
  const pauseAccount = useMutation({
    mutationFn: (input: { accountRef: string; paused: boolean }) => botAutonomyApi.pauseAccount(input.accountRef, input.paused),
    onSuccess: (res) => {
      toast.success(res.paused ? `The bot is paused on this account. ${res.cancelled} waiting ${res.cancelled === 1 ? "message was" : "messages were"} cancelled.` : "The bot is running on this account again");
      void refresh();
    },
    onError: (err) => toast.error(violationsByField(err).message),
  });
  const restoreAccount = useMutation({
    mutationFn: (accountRef: string) => botAutonomyApi.restoreAccount(accountRef),
    onSuccess: (res) => {
      toast.success(res.restored ? "Automatic sending is back on for this account" : "This account was not on drafts only");
      void refresh();
    },
    onError: (err) => toast.error(violationsByField(err).message),
  });
  return { saveSettings, mark, resume, pauseAccount, restoreAccount };
}
