"use client";

import { useState } from "react";
import { XIcon } from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Composer } from "@/components/messages/Composer";
import { MessageItem, type MemberLookup } from "@/components/messages/MessageItem";
import { Skeleton } from "@/components/ui/skeleton";
import { useThread } from "@/hooks/useComms";
import { useMessageActions } from "@/hooks/useMessageActions";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { commsApi } from "@/lib/api/comms-api";

/** Right-hand panel: one message and its replies, with its own composer. */
export function ThreadPanel({ conversationId, rootId, lookup, canPost, onClose }: {
  conversationId: string;
  rootId: string;
  lookup: MemberLookup;
  canPost: boolean;
  onClose: () => void;
}) {
  const { workspaceId } = useWorkspace();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useThread(conversationId, rootId);
  const actions = useMessageActions(conversationId);
  const [editingId, setEditingId] = useState<string | null>(null);

  const reply = useMutation({
    mutationFn: (body: string) => commsApi.post(conversationId, body, rootId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] }),
    onError: (err) => toast.error("Could not send the reply", { description: err instanceof Error ? err.message : undefined }),
  });

  const item = (m: NonNullable<typeof data>["root"], showHeader = true) => (
    <MessageItem
      key={m.id}
      message={m}
      showHeader={showHeader}
      lookup={lookup}
      editing={editingId === m.id}
      onStartEdit={setEditingId}
      onStopEdit={() => setEditingId(null)}
      onSaveEdit={(id, body) => actions.edit.mutateAsync({ id, body })}
      onDelete={(id) => actions.remove.mutate(id)}
      onReact={(id, emoji, on) => actions.react.mutate({ id, emoji, on })}
    />
  );

  return (
    <aside className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background lg:static lg:w-96 lg:shrink-0 lg:border-l" aria-label="Thread">
      <div className="flex h-12 shrink-0 items-center justify-between border-b px-4">
        <h2 className="text-sm font-semibold">Thread</h2>
        <Button variant="ghost" size="icon" className="size-8" onClick={onClose} aria-label="Close thread">
          <XIcon />
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-3/4" />
          </div>
        ) : isError || !data ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <p className="text-sm text-muted-foreground">Could not load this thread.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>Try again</Button>
          </div>
        ) : (
          <>
            {item(data.root)}
            <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground">
              <span>{data.replies.length} {data.replies.length === 1 ? "reply" : "replies"}</span>
              <div className="h-px flex-1 bg-border" />
            </div>
            {data.replies.length === 0 && <p className="px-2 text-sm text-muted-foreground">No replies yet.</p>}
            {data.replies.map((m, i) => item(m, i === 0 || data.replies[i - 1]!.author_user_id !== m.author_user_id))}
          </>
        )}
      </div>
      <div className="shrink-0 border-t p-3">
        <Composer
          compact
          placeholder="Reply"
          disabled={!canPost}
          disabledReason="Join this channel to reply"
          onSend={(body) => reply.mutateAsync(body)}
        />
      </div>
    </aside>
  );
}
