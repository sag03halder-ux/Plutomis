import { useCallback, useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError, apiJson } from "@/lib/api/http";
import { inboxApi, type AiSummary, type InboxItem, type InboxListParams, type InboxListResponse, type InboxView, type StatePatch } from "@/lib/api/inbox-api";
import { conversationsApi } from "@/lib/api/conversations-api";
import { isAccountRemoved } from "@/lib/api/account-removed";
import { botQueueApi, type DraftView } from "@/lib/api/bot-api";
import { leadsApi } from "@/lib/api/leads-api";
import { accountsApi } from "@/lib/api/accounts-api";
import type { ThreadMessage } from "@/lib/inbox-ui";
import type { AttachmentRef } from "@/lib/message-attachments";
import { queryKeys } from "@/lib/query";

export const PAGE = 50;
export const apiMessage = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong");

export type ListFilters = Omit<InboxListParams, "cursor" | "limit">;

/** The merged list, 50 per page by cursor. Realtime marks it stale; the slow poll covers a missed event. */
export function useInboxList(filters: ListFilters) {
  const { workspaceId } = useWorkspace();
  const query = useInfiniteQuery({
    queryKey: queryKeys.inbox.list(workspaceId, filters),
    queryFn: ({ pageParam, signal }) => inboxApi.list({ ...filters, cursor: pageParam ?? undefined, limit: PAGE }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: !!workspaceId,
    refetchInterval: 60_000,
    // fail fast: the list shows an error with a Retry button instead of an endless skeleton
    retry: 1,
    retryDelay: 600,
  });
  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: InboxItem[] = [];
    for (const p of query.data?.pages ?? []) for (const it of p.items) if (!seen.has(it.id)) { seen.add(it.id); out.push(it); }
    return out;
  }, [query.data]);
  const counts = query.data?.pages[0]?.counts;
  return { ...query, items, counts };
}

type ListData = InfiniteData<InboxListResponse>;

/** What the patch does to a row, for the optimistic update. `view` decides whether the row leaves the list. */
export function applyPatchToItem(item: InboxItem, patch: StatePatch): InboxItem {
  const next: InboxItem = { ...item };
  if (patch.read !== undefined) next.unread = !patch.read;
  if (patch.archived !== undefined) { next.archived = patch.archived; if (patch.archived) { next.unread = false; next.needs_reply = false; next.snoozed_until = null; } }
  if (patch.snoozed_until !== undefined && patch.archived !== true) { next.snoozed_until = patch.snoozed_until; if (patch.snoozed_until) next.needs_reply = false; }
  if (patch.pinned !== undefined) next.pinned = patch.pinned;
  return next;
}

export function stillInView(item: InboxItem, view: InboxView): boolean {
  switch (view) {
    case "needs_reply": return item.last_message.from === "them" && !item.archived && !item.snoozed_until;
    case "bot_drafts": return !!item.bot_draft_id && !item.archived && !item.snoozed_until;
    case "waiting": return item.last_message.from !== "them" && !item.archived && !item.snoozed_until;
    case "snoozed": return !!item.snoozed_until && !item.archived;
    case "done": return item.archived;
    default: return true;
  }
}

/** One state change for one or many conversations: instant in the list, undone with an error toast when the server refuses. */
export function useInboxState() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: StatePatch }) => {
      if (ids.length === 1) await inboxApi.patchState(ids[0]!, patch);
      else await inboxApi.bulkState(ids, patch);
    },
    onMutate: async ({ ids, patch }) => {
      const key = ["inbox", workspaceId, "list"];
      await qc.cancelQueries({ queryKey: key });
      const snapshots = qc.getQueriesData<ListData>({ queryKey: key });
      const set = new Set(ids);
      for (const [qk, data] of snapshots) {
        if (!data) continue;
        const view = ((qk[3] as ListFilters | undefined)?.view ?? "needs_reply") as InboxView;
        qc.setQueryData<ListData>(qk, {
          ...data,
          pages: data.pages.map((p) => ({ ...p, items: p.items.flatMap((it) => (set.has(it.id) ? (() => { const n = applyPatchToItem(it, patch); return stillInView(n, view) ? [n] : []; })() : [it])) })),
        });
      }
      return { snapshots };
    },
    onError: (err, _vars, ctx) => {
      for (const [qk, data] of ctx?.snapshots ?? []) qc.setQueryData(qk, data);
      toast.error("Could not save that change", { description: apiMessage(err) });
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["inbox", workspaceId, "list"] });
      void qc.invalidateQueries({ queryKey: ["email-inbox", workspaceId] });
    },
  });
}

export function useAiSummary(item: InboxItem | null, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery<AiSummary>({
    queryKey: queryKeys.inbox.summary(workspaceId, item?.id ?? "", item?.last_message.at ?? ""),
    queryFn: ({ signal }) => inboxApi.summary(item!.id, signal),
    enabled: !!workspaceId && !!item && enabled,
    staleTime: 10 * 60_000,
    retry: false,
  });
}

/** Three reply drafts. A failure rejects: the composer shows it next to the Suggest button (see describeSuggestError), so no toast here. */
export function useSuggest(id: string | null) {
  return useMutation({ mutationFn: () => inboxApi.suggestions(id!) });
}

/** The LinkedIn messages of one chat, oldest first. */
export function useLinkedInMessages(item: InboxItem | null, fallbackAccountId: string | undefined) {
  const { workspaceId } = useWorkspace();
  const accountId = item?.account?.id || fallbackAccountId;
  return useQuery({
    // the account is part of the key: choosing another account for a chat whose account was removed reads it again (invalidating the chat's key still matches by prefix)
    queryKey: [...queryKeys.inbox.messages(workspaceId, item?.id ?? ""), accountId ?? ""],
    enabled: !!workspaceId && !!item && item.channel === "linkedin" && !!accountId && !!item.chat_id,
    refetchInterval: 45_000,
    queryFn: async (): Promise<ThreadMessage[]> => {
      const { data, error } = await conversationsApi.getMessages({ chat_id: item!.chat_id!, account_id: accountId!, limit: 50, lead_id: item!.lead.id ?? undefined });
      if (error) throw new Error(error.message);
      return (data?.items ?? [])
        .map((m: any): ThreadMessage => ({
          id: String(m.id),
          text: String(m.text ?? m.content ?? m.body ?? ""),
          at: String(m.timestamp ?? m.created_at ?? m.createdAt ?? new Date().toISOString()),
          mine: !!(m.is_sender ?? m.isSender ?? m.from_me),
          bot: false,
        }))
        .sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
    },
  });
}

/** The pending bot draft of a conversation (one GET, the same record the Review queue shows). */
export function useBotDraft(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.inbox.draft(workspaceId, id ?? ""),
    queryFn: async () => (await apiJson<{ success: true; draft: DraftView }>(`/api/v1/bot/drafts/${encodeURIComponent(id!)}`)).draft,
    enabled: !!workspaceId && !!id,
    retry: false,
  });
}

/** Sends the composer text of a LinkedIn chat. A text that started from a bot draft goes through the draft (so the queue records who sent what). */
export function useSendLinkedIn() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { item: InboxItem; accountId: string; text: string; draftId?: string | null; attachments?: AttachmentRef[] }) => {
      if (input.draftId) {
        // a bot draft goes through the draft queue, which carries text only
        if (input.attachments && input.attachments.length > 0) throw new Error("Files cannot be sent with a bot draft. Detach the draft first, or remove the files.");
        await botQueueApi.sendEdited(input.draftId, input.text);
        return;
      }
      const { error } = await conversationsApi.sendMessage({ chat_id: input.item.chat_id!, account_id: input.accountId, text: input.text, lead_id: input.item.lead.id ?? undefined, ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : {}) });
      if (error) throw Object.assign(new Error(error.message), { code: error.code });
    },
    onSuccess: (_d, v) => {
      void qc.invalidateQueries({ queryKey: queryKeys.inbox.messages(workspaceId, v.item.id) });
      void qc.invalidateQueries({ queryKey: ["inbox", workspaceId, "list"] });
      void qc.invalidateQueries({ queryKey: ["bot", workspaceId] });
    },
    onError: (err) => {
      toast.error("Message not sent", { description: apiMessage(err) });
      // the account was removed since the list was loaded: reload it so the chat asks for an account
      if (isAccountRemoved(err as { code?: string })) void qc.invalidateQueries({ queryKey: ["inbox", workspaceId, "list"] });
    },
  });
}

/**
 * Which LinkedIn account a chat reads and sends through. A chat whose account was removed (`account_removed`) has NO sender until a person
 * chooses one (`choose`): the first active account is never substituted for it. Chats without any assigned account keep the old fallback.
 */
export function useChatAccount(item: InboxItem, accounts: { data?: any[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => setChosen(null), [item.id]);
  const fallback = accounts.data?.find((a: any) => a.status === "active")?.id as string | undefined;
  const removed = !!item.account_removed && !chosen;
  const accountId = chosen || (item.account_removed ? undefined : item.account?.id || fallback);
  return { accountId, readFallback: chosen ?? fallback, removed, choose: setChosen };
}

export function useDiscardDraft() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string | null }) => botQueueApi.reject(id, reason),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["inbox", workspaceId, "list"] });
      void qc.invalidateQueries({ queryKey: ["bot", workspaceId] });
      toast.success("Draft discarded");
    },
    onError: (err) => toast.error("Could not discard the draft", { description: apiMessage(err) }),
  });
}

export function useLeadDetail(leadId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ["inbox", workspaceId, "lead", leadId],
    queryFn: async () => {
      const { data, error } = await leadsApi.get(leadId!, workspaceId!);
      if (error) throw new Error(error.message);
      return data as any;
    },
    enabled: !!workspaceId && !!leadId,
    staleTime: 2 * 60_000,
  });
}

/** LinkedIn accounts of the workspace, to say which one a chat sends from and to show a broken one. */
export function useLinkedInAccounts() {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ["inbox", workspaceId, "li-accounts"],
    queryFn: async () => {
      const { data, error } = await accountsApi.listLinkedInAccounts({ workspace_id: workspaceId! });
      if (error) throw new Error(error.message);
      return data ?? [];
    },
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}

export function useInvalidateInbox() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["inbox", workspaceId] });
    void qc.invalidateQueries({ queryKey: ["email-inbox", workspaceId] });
  }, [qc, workspaceId]);
}
