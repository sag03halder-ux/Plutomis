"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MessageItem, type MemberLookup } from "@/components/messages/MessageItem";
import { dayLabel, groupMessages } from "@/components/messages/messages-model";
import type { CommsMessage } from "@/lib/api/comms-api";
import { cn } from "@/lib/utils";

interface MessageListProps {
  /** Oldest first. */
  messages: CommsMessage[];
  lookup: MemberLookup;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  empty: React.ReactNode;
  onSaveEdit: (id: string, body: string) => Promise<unknown>;
  onDelete: (id: string) => void;
  onReact: (id: string, emoji: string, on: boolean) => void;
  onOpenThread?: (message: CommsMessage) => void;
  editingId: string | null;
  onStartEdit: (id: string) => void;
  onStopEdit: () => void;
  highlightId?: string | null;
  className?: string;
}

/** Messages grouped by day and author. Stays pinned to the bottom while you are there; new messages never yank you up. */
export function MessageList(props: MessageListProps) {
  const { messages, lookup, isLoading, isError, onRetry, hasMore, loadingMore, onLoadMore, empty, className } = props;
  const box = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const prevHeight = useRef<number | null>(null);
  const [now] = useState(() => new Date());
  const runs = useMemo(() => groupMessages(messages), [messages]);
  const newestId = messages[messages.length - 1]?.id;

  // Keep the view where it was when older messages are added on top.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (prevHeight.current !== null) {
      el.scrollTop += el.scrollHeight - prevHeight.current;
      prevHeight.current = null;
    } else if (nearBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [newestId, messages.length, isLoading]);

  useEffect(() => {
    if (props.highlightId) box.current?.querySelector(`[data-message-id="${props.highlightId}"]`)?.scrollIntoView({ block: "center" });
  }, [props.highlightId, messages.length]);

  if (isLoading) {
    return (
      <div className={cn("space-y-4 p-4", className)}>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex gap-3">
            <Skeleton className="size-7 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-3 w-32" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (isError && messages.length === 0) {
    return (
      <div className={cn("flex flex-col items-center justify-center gap-2 p-8 text-center", className)}>
        <p className="text-sm text-muted-foreground">Could not load messages.</p>
        <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (messages.length === 0) return <div className={cn("flex flex-1 items-center justify-center", className)}>{empty}</div>;

  return (
    <div
      ref={box}
      className={cn("overflow-y-auto px-3 py-3", className)}
      onScroll={(e) => {
        const el = e.currentTarget;
        nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      {hasMore && (
        <div className="mb-2 flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={loadingMore}
            onClick={() => {
              prevHeight.current = box.current?.scrollHeight ?? null;
              onLoadMore();
            }}
          >
            {loadingMore && <Loader2Icon className="animate-spin" />}
            Load earlier messages
          </Button>
        </div>
      )}
      {runs.map((run) => (
        <Fragment key={run.day}>
          <div className="my-3 flex items-center gap-3 text-xs text-muted-foreground" role="separator">
            <div className="h-px flex-1 bg-border" />
            <span className="font-medium">{dayLabel(run.day, now)}</span>
            <div className="h-px flex-1 bg-border" />
          </div>
          {run.items.map(({ message, showHeader }) => (
            <MessageItem
              key={message.id}
              message={message}
              showHeader={showHeader}
              lookup={lookup}
              editing={props.editingId === message.id}
              onStartEdit={props.onStartEdit}
              onStopEdit={props.onStopEdit}
              onSaveEdit={props.onSaveEdit}
              onDelete={props.onDelete}
              onReact={props.onReact}
              onOpenThread={props.onOpenThread}
              highlight={props.highlightId === message.id}
            />
          ))}
        </Fragment>
      ))}
    </div>
  );
}
