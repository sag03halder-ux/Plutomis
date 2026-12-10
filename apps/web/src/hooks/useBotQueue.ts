import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { botQueueApi, botSandboxApi, type DraftFilter, type SandboxMessage, type SandboxState } from "@/lib/api/bot-api";
import { decisionErrorMessage } from "@/lib/bot-queue";
import { queryKeys } from "@/lib/query";

const scopeOf = (campaignId: string | null | undefined) => campaignId ?? "workspace";

/** Waiting drafts and open handoffs: the sidebar badge and the campaign tab indicator. Refreshes every minute. */
export function useBotWaiting(campaignId?: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.waiting(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botQueueApi.waiting(campaignId, signal),
    enabled: !!workspaceId,
    refetchInterval: 60_000,
    retry: false,
  });
}

export function useBotDrafts(status: DraftFilter, campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  const params = { status, campaign_id: campaignId };
  return useQuery({
    queryKey: queryKeys.bot.drafts(workspaceId, params),
    queryFn: ({ signal }) => botQueueApi.drafts({ status, campaign_id: campaignId, limit: 100 }, signal),
    enabled: !!workspaceId,
    refetchInterval: status === "pending" ? 30_000 : false,
  });
}

export function useBotHandoffs(status: "open" | "resolved", campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  const params = { status, campaign_id: campaignId };
  return useQuery({
    queryKey: queryKeys.bot.handoffs(workspaceId, params),
    queryFn: ({ signal }) => botQueueApi.handoffs({ status, campaign_id: campaignId }, signal),
    enabled: !!workspaceId,
    refetchInterval: status === "open" ? 30_000 : false,
  });
}

/** Approve, edit and send, reject, bulk reject and resolve a handoff. Every outcome refreshes the whole queue. */
export function useBotQueueActions() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
  const onError = (err: unknown) => {
    toast.error(decisionErrorMessage(err));
    void refresh();
  };
  const approve = useMutation({
    mutationFn: (id: string) => botQueueApi.approve(id),
    onSuccess: () => {
      toast.success("Sent");
      void refresh();
    },
    onError,
  });
  const sendEdited = useMutation({
    mutationFn: (input: { id: string; text: string }) => botQueueApi.sendEdited(input.id, input.text),
    onSuccess: () => {
      toast.success("Sent with your edit");
      void refresh();
    },
    onError,
  });
  const reject = useMutation({
    mutationFn: (input: { id: string; reason: string | null }) => botQueueApi.reject(input.id, input.reason),
    onSuccess: () => {
      toast.success("Draft rejected");
      void refresh();
    },
    onError,
  });
  const bulkReject = useMutation({
    mutationFn: (input: { ids: string[]; reason: string | null }) => botQueueApi.bulkReject(input.ids, input.reason),
    onSuccess: (res) => {
      toast.success(`${res.rejected} draft${res.rejected === 1 ? "" : "s"} rejected${res.skipped ? `, ${res.skipped} were already decided` : ""}`);
      void refresh();
    },
    onError,
  });
  const resolveHandoff = useMutation({
    mutationFn: (input: { id: string; note: string | null; release_to_bot: boolean }) => botQueueApi.resolveHandoff(input.id, { note: input.note, release_to_bot: input.release_to_bot }),
    onSuccess: (_res, vars) => {
      toast.success(vars.release_to_bot ? "Handed back to the bot" : "Marked as handled");
      void refresh();
    },
    onError,
  });
  return { approve, sendEdited, reject, bulkReject, resolveHandoff };
}

/** The sandbox: one test turn, the transcript and the state live in the component, the server keeps nothing. */
export function useSandboxTurn() {
  return useMutation({
    mutationFn: (input: { campaign_id: string | null; use: "draft" | "published"; lead: { name?: string | null; headline?: string | null; company?: string | null; location?: string | null; industry?: string | null }; messages: SandboxMessage[]; state: SandboxState | null; scheduling_mode?: "simulated" | "workspace" }) =>
      botSandboxApi.turn(input),
    onError: (err) => toast.error(decisionErrorMessage(err)),
  });
}

export function useSandboxCases(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.sandboxCases(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botSandboxApi.cases(campaignId, signal),
    enabled: !!workspaceId,
  });
}

export function useAutopilotGate(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.sandboxGate(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => botSandboxApi.gate(campaignId, signal),
    enabled: !!workspaceId,
    retry: false,
  });
}

export function useSandboxActions(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
  const createCase = useMutation({
    mutationFn: (input: Parameters<typeof botSandboxApi.createCase>[1]) => botSandboxApi.createCase(campaignId, input),
    onSuccess: () => {
      toast.success("Test case saved");
      void refresh();
    },
    onError: (err) => toast.error(decisionErrorMessage(err)),
  });
  const deleteCase = useMutation({
    mutationFn: (id: string) => botSandboxApi.deleteCase(campaignId, id),
    onSuccess: () => void refresh(),
    onError: (err) => toast.error(decisionErrorMessage(err)),
  });
  const run = useMutation({
    mutationFn: (input: { suite: "builtin" | "saved"; use?: "draft" | "published" }) => botSandboxApi.run(campaignId, input.suite, input.use),
    onSuccess: () => void refresh(),
    onError: (err) => toast.error(decisionErrorMessage(err)),
  });
  return { createCase, deleteCase, run };
}
