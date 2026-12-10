import { useMemo } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { useRealtimeConnected } from "@/components/realtime/RealtimeProvider";
import { commsApi, type Conversation } from "@/lib/api/comms-api";
import { queryKeys } from "@/lib/query";

/** Fallback poll when the realtime stream is not connected; the stream itself invalidates on every change. */
const pollMs = (streaming: boolean) => (streaming ? false : 60_000) as number | false;

/** My channels and DMs with unread counts. */
export function useConversations() {
  const { workspaceId } = useWorkspace();
  const streaming = useRealtimeConnected();
  return useQuery({
    queryKey: queryKeys.comms.conversations(workspaceId, "mine"),
    queryFn: ({ signal }) => commsApi.listConversations("mine", signal),
    enabled: !!workspaceId,
    staleTime: 15_000,
    refetchInterval: pollMs(streaming),
  });
}

/** Public channels I have not joined. Only fetched when asked for (the browse dialog). */
export function useBrowseChannels(enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: queryKeys.comms.conversations(workspaceId, "browse"),
    queryFn: ({ signal }) => commsApi.listConversations("browse", signal),
    enabled: !!workspaceId && enabled,
  });
}

/** Unread total for the sidebar badge. Cheap; a 404 or 503 (not deployed yet) just shows no badge. */
export function useUnreadTotal() {
  const { workspaceId } = useWorkspace();
  const { isSignedIn } = useAuth();
  const streaming = useRealtimeConnected();
  const query = useQuery({
    queryKey: queryKeys.comms.unread(workspaceId),
    queryFn: ({ signal }) => commsApi.unread(signal),
    enabled: !!workspaceId && isSignedIn,
    staleTime: 15_000,
    retry: false,
    refetchInterval: pollMs(streaming) === false ? 300_000 : 60_000,
  });
  return query.data?.unread_total ?? 0;
}

/** Name, avatar and role lookup for the people in this workspace. */
export function useMemberLookup() {
  const { data: members = [] } = useWorkspaceMembers();
  const { user } = useAuth();
  const myId = user?.id ?? null;
  return useMemo(() => {
    const byId = new Map(members.map((m) => [m.user_id, m]));
    return {
      members,
      myId,
      myRole: myId ? byId.get(myId)?.role ?? null : null,
      get: (id: string | null) => (id ? byId.get(id) ?? null : null),
      nameOf: (id: string | null) => (id ? byId.get(id)?.name ?? "Member" : "Agent"),
    };
  }, [members, myId]);
}

export type { Conversation };

/** Messages of one conversation, oldest first, loading older pages on demand. */
export function useConversationMessages(conversationId: string | null) {
  const { workspaceId } = useWorkspace();
  const streaming = useRealtimeConnected();
  const query = useInfiniteQuery({
    queryKey: queryKeys.comms.messages(workspaceId, conversationId ?? "none"),
    queryFn: ({ pageParam, signal }) => commsApi.messages(conversationId!, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
    enabled: !!workspaceId && !!conversationId,
    staleTime: 10_000,
    refetchInterval: pollMs(streaming),
  });
  // pages arrive newest first; each page is newest first too
  const messages = useMemo(() => [...(query.data?.pages ?? [])].reverse().flatMap((p) => [...p.messages].reverse()), [query.data]);
  return { ...query, messages };
}

/** A thread: the root and its replies, oldest first. */
export function useThread(conversationId: string | null, rootId: string | null) {
  const { workspaceId } = useWorkspace();
  const streaming = useRealtimeConnected();
  return useQuery({
    queryKey: queryKeys.comms.replies(workspaceId, conversationId ?? "none", rootId ?? "none"),
    queryFn: ({ signal }) => commsApi.replies(conversationId!, rootId!, signal),
    enabled: !!workspaceId && !!conversationId && !!rootId,
    refetchInterval: pollMs(streaming),
  });
}

/** Comments on a record. The conversation id is null until the first comment. */
export function useRecordComments(entityType: string, entityId: string, enabled = true) {
  const { workspaceId } = useWorkspace();
  const streaming = useRealtimeConnected();
  const query = useInfiniteQuery({
    queryKey: queryKeys.comms.record(workspaceId, entityType, entityId),
    queryFn: ({ pageParam, signal }) => commsApi.recordComments(entityType, entityId, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => (last.has_more ? last.next_cursor : undefined),
    enabled: !!workspaceId && !!entityId && enabled,
    retry: false,
    refetchInterval: pollMs(streaming),
  });
  const messages = useMemo(() => [...(query.data?.pages ?? [])].reverse().flatMap((p) => [...p.messages].reverse()), [query.data]);
  const first = query.data?.pages[0];
  return { ...query, messages, conversationId: first?.conversation_id ?? null, total: first?.total ?? 0 };
}
