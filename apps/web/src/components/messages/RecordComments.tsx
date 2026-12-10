"use client";

/**
 * Comments on any record (campaign, lead, lead sheet, ...): `<RecordComments entityType="campaign" entityId={id} />`.
 * A small collapsible panel on top of the same message store as Messages. The thread is created on the first comment.
 * Opens by itself when the page was reached with ?comments=1 (the link inside a mention notification).
 */

import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon, MessageSquareIcon } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Composer } from "@/components/messages/Composer";
import { MessageList } from "@/components/messages/MessageList";
import { useMemberLookup, useRecordComments } from "@/hooks/useComms";
import { useMessageActions } from "@/hooks/useMessageActions";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { commsApi } from "@/lib/api/comms-api";
import { cn } from "@/lib/utils";

interface RecordCommentsProps {
  /** An entity type such as "campaign", "lead" or "lead_sheet". */
  entityType: string;
  entityId: string;
  className?: string;
}

export function RecordComments({ entityType, entityId, className }: RecordCommentsProps) {
  const [searchParams] = useSearchParams();
  const [open, setOpen] = useState(searchParams.get("comments") === "1");
  const [editingId, setEditingId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const lookup = useMemberLookup();
  const comments = useRecordComments(entityType, entityId);
  const actions = useMessageActions(comments.conversationId);

  const post = useMutation({
    mutationFn: (body: string) => commsApi.postRecordComment(entityType, entityId, body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] }),
    onError: (err) => toast.error("Could not post the comment", { description: err instanceof Error ? err.message : undefined }),
  });

  // Not deployed yet, or this kind of record cannot be commented on: show nothing rather than an error on the page.
  if (comments.error instanceof ApiError && [400, 404, 503].includes(comments.error.status)) return null;

  const total = comments.total;
  return (
    <Card className={className}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button type="button" className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium" aria-label="Comments">
            <MessageSquareIcon className="size-4 text-muted-foreground" />
            Comments
            {total > 0 && <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">{total}</span>}
            <ChevronDownIcon className={cn("ml-auto size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="space-y-3 border-t px-4 pb-4 pt-3">
            <MessageList
              className="max-h-80"
              messages={comments.messages}
              lookup={lookup}
              isLoading={comments.isLoading}
              isError={comments.isError}
              onRetry={() => comments.refetch()}
              hasMore={!!comments.hasNextPage}
              loadingMore={comments.isFetchingNextPage}
              onLoadMore={() => comments.fetchNextPage()}
              empty={<p className="py-4 text-center text-sm text-muted-foreground">No comments yet. Start the discussion for your team.</p>}
              editingId={editingId}
              onStartEdit={setEditingId}
              onStopEdit={() => setEditingId(null)}
              onSaveEdit={(id, body) => actions.edit.mutateAsync({ id, body })}
              onDelete={(id) => actions.remove.mutate(id)}
              onReact={(id, emoji, on) => actions.react.mutate({ id, emoji, on })}
            />
            <Composer
              compact
              placeholder="Write a comment, @ to mention a teammate"
              onSend={(body) => post.mutateAsync(body)}
              onEditLast={() => {
                const last = [...comments.messages].reverse().find((m) => m.author_user_id === lookup.myId && !m.deleted);
                if (last) setEditingId(last.id);
              }}
            />
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
