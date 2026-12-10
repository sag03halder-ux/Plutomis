import { useCallback, useRef } from "react";
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { emailInboxApi, type EmailFolder, type EmailOutbox, type EmailThreadRow, type MarkAction, type ThreadListParams } from "@/lib/api/email-inbox-api";
import { UNDO_WINDOW_MS, leavesFolder, sendFailureMessage } from "@/lib/email-inbox";
import { queryKeys } from "@/lib/query";

export function useInboxAccounts() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.emailInbox.accounts(workspaceId), queryFn: ({ signal }) => emailInboxApi.accounts(signal), enabled: !!workspaceId, staleTime: 60_000 });
}

export function useEmailCounts() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.emailInbox.counts(workspaceId), queryFn: ({ signal }) => emailInboxApi.counts(signal), enabled: !!workspaceId, refetchInterval: 60_000 });
}

export type ThreadFilters = Omit<ThreadListParams, "cursor">;

export function useEmailThreads(filters: ThreadFilters) {
  const { workspaceId } = useWorkspace();
  return useInfiniteQuery({
    queryKey: queryKeys.emailInbox.threads(workspaceId, filters),
    queryFn: ({ pageParam, signal }) => emailInboxApi.threads({ ...filters, cursor: pageParam ?? undefined }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: !!workspaceId,
    placeholderData: keepPreviousData,
    refetchInterval: 45_000,
  });
}

export function useEmailThread(id: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.emailInbox.thread(workspaceId, id ?? ""),
    queryFn: ({ signal }) => emailInboxApi.thread(id!, signal),
    enabled: !!workspaceId && !!id,
  });
}

export function useEmailDrafts() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.emailInbox.drafts(workspaceId), queryFn: ({ signal }) => emailInboxApi.drafts(signal), enabled: !!workspaceId });
}

type ThreadsData = InfiniteData<{ threads: EmailThreadRow[]; next_cursor: string | null }>;

/** Marks one or many threads. The lists change at once (optimistic) and are refetched when the server answers or refuses. */
export function useMarkThreads() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: ({ ids, action, until }: { ids: string[]; action: MarkAction; until?: string }) => emailInboxApi.bulk(ids, action, until),
    onMutate: async ({ ids, action }) => {
      const prefix = queryKeys.emailInbox.all(workspaceId);
      await qc.cancelQueries({ queryKey: [...prefix, "threads"] });
      const snapshots = qc.getQueriesData<ThreadsData>({ queryKey: [...prefix, "threads"] });
      const set = new Set(ids);
      for (const [key, data] of snapshots) {
        if (!data) continue;
        const folder = ((key[3] as { folder?: EmailFolder } | undefined)?.folder ?? "inbox") as EmailFolder;
        const drop = leavesFolder(folder, action);
        qc.setQueryData<ThreadsData>(key, {
          ...data,
          pages: data.pages.map((p) => ({
            ...p,
            threads: p.threads
              .filter((t) => !(drop && set.has(t.id)))
              .map((t) => (set.has(t.id) ? patchThread(t, action) : t)),
          })),
        });
      }
      return { snapshots };
    },
    onError: (err, _vars, ctx) => {
      for (const [key, data] of ctx?.snapshots ?? []) qc.setQueryData(key, data);
      toast.error("Could not update the thread", { description: err instanceof Error ? err.message : undefined });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) }),
  });
}

function patchThread(t: EmailThreadRow, action: MarkAction): EmailThreadRow {
  switch (action) {
    case "read": return { ...t, unread: false };
    case "unread": return { ...t, unread: true };
    case "star": return { ...t, starred: true };
    case "unstar": return { ...t, starred: false };
    case "archive": return { ...t, archived: true };
    case "unarchive": return { ...t, archived: false };
    default: return t;
  }
}

export function useAssignThread() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: ({ id, userId }: { id: string; userId: string | null }) => emailInboxApi.assign(id, userId),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) }),
    onError: (err) => toast.error("Could not assign the thread", { description: err instanceof Error ? err.message : undefined }),
  });
}

export function useLinkThread() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: { person_id?: string; lead_id?: string; unlink?: boolean } }) => emailInboxApi.link(id, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) }),
    onError: (err) => toast.error("Could not link the thread", { description: err instanceof Error ? err.message : undefined }),
  });
}

export function useUpdateInboxAccount() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof emailInboxApi.updateAccount>[1] }) => emailInboxApi.updateAccount(id, patch),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) }),
    onError: (err) => toast.error("Could not change the account", { description: err instanceof Error ? err.message : undefined }),
  });
}

export function useSyncInboxAccount() {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  return useMutation({
    mutationFn: (id: string) => emailInboxApi.syncAccount(id, 7),
    onSuccess: (r) => {
      if (r.error) toast.error("Sync failed", { description: r.error });
      else toast.success(r.inserted > 0 ? `${r.inserted} new ${r.inserted === 1 ? "message" : "messages"}` : "Already up to date");
      qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) });
    },
    onError: (err) => toast.error("Sync failed", { description: err instanceof Error ? err.message : undefined }),
  });
}

/** Plain text of an API error, with the server's own words for refusals (suppressed, daily limit, ...). */
export const apiMessage = (err: unknown) => (err instanceof ApiError || err instanceof Error ? err.message : "Something went wrong");

/**
 * Queues a send and shows the undo toast for the undo window. `onUndone` gets the queued message back so the composer can reopen
 * with the text. After the window the final state is polled: sent, or the plain reason it was not.
 */
export function useSendWithUndo(onUndone: (outbox: EmailOutbox) => void) {
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const undone = useRef(new Set<string>());
  return useCallback(
    async (queue: () => Promise<EmailOutbox>) => {
      const outbox = await queue();
      const toastId = `email-send-${outbox.id}`;
      toast("Sending in a moment", {
        id: toastId,
        duration: UNDO_WINDOW_MS,
        action: {
          label: "Undo",
          onClick: async () => {
            try {
              const o = await emailInboxApi.undo(outbox.id);
              undone.current.add(outbox.id);
              toast.success("Send undone", { id: toastId, duration: 2500 });
              onUndone(o);
            } catch (err) {
              toast.error(err instanceof ApiError && err.code === "too_late" ? "Too late, it is already sent" : apiMessage(err), { id: toastId });
            }
          },
        },
      });
      const settle = async (attempt: number): Promise<void> => {
        if (undone.current.has(outbox.id)) return;
        try {
          const o = await emailInboxApi.outbox(outbox.id);
          if (o.status === "canceled") return;
          if (o.status === "sent") {
            toast.success("Sent", { id: toastId, duration: 2500 });
            qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) });
            return;
          }
          if (o.status === "failed" || o.status === "blocked") {
            toast.error(sendFailureMessage(o.status, o.reason, o.error), { id: toastId, duration: 8000 });
            qc.invalidateQueries({ queryKey: queryKeys.emailInbox.all(workspaceId) });
            return;
          }
        } catch {
          /* try again */
        }
        if (attempt < 8) setTimeout(() => void settle(attempt + 1), 2500);
      };
      setTimeout(() => void settle(0), UNDO_WINDOW_MS + 1200);
      return outbox;
    },
    [qc, workspaceId, onUndone],
  );
}
