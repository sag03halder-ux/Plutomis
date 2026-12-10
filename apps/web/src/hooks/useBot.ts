import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import {
  attachBotSource,
  createBotItem,
  deleteBotItem,
  detachBotSource,
  getBotConfig,
  getBotEffective,
  getKnowledgeHealth,
  listAttachable,
  listBotItems,
  listBotSources,
  listBotVersions,
  previewBotKnowledge,
  publishBotConfig,
  putBotConfig,
  restoreBotVersion,
  updateBotItem,
  updateBotSource,
  type Classification,
  type ItemInput,
  type SettingsPatch,
  type SourceType,
} from "@/lib/api/bot-api";
import { queryKeys } from "@/lib/query";
import { violationsByField } from "@/lib/bot";

/** `campaignId` null is the workspace bot. */
const scopeOf = (campaignId: string | null) => campaignId ?? "workspace";

export function useBotConfig(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.config(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => getBotConfig(campaignId, signal),
    enabled: !!workspaceId,
  });
}

export function useBotEffective(campaignId: string | null, use: "draft" | "published" = "draft") {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.effective(workspaceId, scopeOf(campaignId), use),
    queryFn: ({ signal }) => getBotEffective(campaignId, use, signal),
    enabled: !!workspaceId,
  });
}

export function useBotVersions(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.versions(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => listBotVersions(campaignId, signal),
    enabled: !!workspaceId,
  });
}

export function useBotSources(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.sources(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => listBotSources(campaignId, signal),
    enabled: !!workspaceId,
  });
}

export function useBotItems(campaignId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.items(workspaceId, scopeOf(campaignId)),
    queryFn: ({ signal }) => listBotItems(campaignId, undefined, signal),
    enabled: !!workspaceId,
  });
}

export function useAttachable(campaignId: string | null, params: { type?: string; q?: string }, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.bot.attachable(workspaceId, scopeOf(campaignId), params),
    queryFn: ({ signal }) => listAttachable(campaignId, params, signal),
    enabled: !!workspaceId && enabled,
  });
}

export function useKnowledgeHealth(probe: boolean, enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: [...queryKeys.bot.health(workspaceId), probe] as const,
    queryFn: ({ signal }) => getKnowledgeHealth(probe, signal),
    enabled: !!workspaceId && enabled,
    retry: false,
  });
}

/** Everything that depends on the config or the sources of one bot is refetched after a change. */
function useInvalidateBot() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: queryKeys.bot.all(workspaceId) });
}

export function useBotActions(campaignId: string | null) {
  const invalidate = useInvalidateBot();
  const onError = (err: unknown) => toast.error(violationsByField(err).message);

  const save = useMutation({
    mutationFn: (input: { patch: SettingsPatch; revision?: number }) => putBotConfig(campaignId, input.patch, input.revision),
    onSuccess: (res) => {
      if (res.adjusted?.includes("autonomy_level")) toast.info("The level was lowered to match the highest level for campaigns.");
      void invalidate();
    },
  });
  const publish = useMutation({
    mutationFn: (input: { note?: string | null; restored_from_version?: number | null }) => publishBotConfig(campaignId, input),
    onSuccess: () => {
      toast.success("Saved. Your changes are live.");
      void invalidate();
    },
    onError,
  });
  const restore = useMutation({
    mutationFn: (version: number) => restoreBotVersion(campaignId, version),
    onSuccess: (res) => {
      toast.success(`Version ${res.restored_from_version} is restored and live.`);
      void invalidate();
    },
    onError,
  });
  const attach = useMutation({
    mutationFn: (input: { source_type: SourceType; source_id: string; classification?: Classification | null; enabled?: boolean }) => attachBotSource(campaignId, input),
    onSuccess: () => void invalidate(),
    onError,
  });
  const updateSource = useMutation({
    mutationFn: (input: { id: string; classification?: Classification | null; enabled?: boolean }) => {
      const { id, ...patch } = input;
      return updateBotSource(campaignId, id, patch);
    },
    onSuccess: () => void invalidate(),
    onError,
  });
  const detach = useMutation({
    mutationFn: (id: string) => detachBotSource(campaignId, id),
    onSuccess: () => void invalidate(),
    onError,
  });
  const createItem = useMutation({
    mutationFn: (input: ItemInput) => createBotItem(campaignId, input),
    onSuccess: () => void invalidate(),
  });
  const updateItem = useMutation({
    mutationFn: (input: { id: string } & Partial<Omit<ItemInput, "kind">>) => {
      const { id, ...patch } = input;
      return updateBotItem(campaignId, id, patch);
    },
    onSuccess: () => void invalidate(),
  });
  const deleteItem = useMutation({
    mutationFn: (id: string) => deleteBotItem(campaignId, id),
    onSuccess: () => void invalidate(),
    onError,
  });
  const preview = useMutation({
    mutationFn: (query: string) => previewBotKnowledge({ campaign_id: campaignId, query, top_k: 5, use: "draft" }),
    onError,
  });
  return { save, publish, restore, attach, updateSource, detach, createItem, updateItem, deleteItem, preview };
}
