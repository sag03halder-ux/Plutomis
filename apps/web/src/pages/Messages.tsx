"use client";

/**
 * Messages: channels and direct messages for focused discussion. Left: my conversations with unread badges.
 * Middle: the open conversation. Right: a thread. Live updates come from the realtime stream (RealtimeProvider);
 * nothing here polls while it is connected.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeftIcon, HashIcon, LockIcon, LogOutIcon, MessageSquareIcon, MoreHorizontalIcon, UserPlusIcon, ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MemberPicker } from "@/components/members/MemberPicker";
import { BrowseChannelsDialog, CreateChannelDialog, NewDmDialog } from "@/components/messages/ConversationDialogs";
import { ConversationSidebar } from "@/components/messages/ConversationSidebar";
import { Composer } from "@/components/messages/Composer";
import { MessageList } from "@/components/messages/MessageList";
import { ThreadPanel } from "@/components/messages/ThreadPanel";
import { conversationTitle } from "@/components/messages/messages-model";
import { useBrowseChannels, useConversationMessages, useConversations, useMemberLookup } from "@/hooks/useComms";
import { useMessageActions } from "@/hooks/useMessageActions";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { commsApi, type CommsMessage, type Conversation } from "@/lib/api/comms-api";
import { useShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

const errText = (err: unknown) => (err instanceof Error ? err.message : undefined);

export default function MessagesPage() {
  const { conversationId = null } = useParams<{ conversationId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const lookup = useMemberLookup();
  const list = useConversations();
  const conversations = list.data?.conversations ?? [];

  const [createOpen, setCreateOpen] = useState(false);
  const [dmOpen, setDmOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);

  const mine = conversations.find((c) => c.id === conversationId) ?? null;
  // a public channel opened by link before joining: show it read-only with a Join button
  const needPreview = !!conversationId && !mine && !list.isLoading && !list.isError;
  const browse = useBrowseChannels(needPreview);
  const previewed = needPreview ? browse.data?.conversations.find((c) => c.id === conversationId) ?? null : null;
  const conversation: Conversation | null = mine ?? previewed;
  const joined = !!mine;

  const go = useCallback((id: string | null) => navigate(id ? `/messages/${id}` : "/messages"), [navigate]);

  // [ and ] move through the list; n opens a new direct message. Plain keys: never while typing (useShortcuts guards that).
  const step = (delta: number) => {
    if (conversations.length === 0) return;
    const i = conversations.findIndex((c) => c.id === conversationId);
    go(conversations[(i + delta + conversations.length) % conversations.length]!.id);
  };
  useShortcuts([
    { keys: "[", handler: () => step(-1) },
    { keys: "]", handler: () => step(1) },
    { keys: "n", handler: () => setDmOpen(true) },
  ]);

  const unreadTotal = list.data?.unread_total ?? 0;
  useEffect(() => {
    const base = "Messages";
    document.title = unreadTotal > 0 ? `(${unreadTotal}) ${base}` : base;
    return () => {
      document.title = "";
    };
  }, [unreadTotal]);

  return (
    <div className="relative flex h-[calc(100vh-8rem)] min-h-[28rem] overflow-hidden rounded-xl border bg-background">
      <ConversationSidebar
        className={cn(conversationId ? "hidden md:flex" : "flex")}
        conversations={conversations}
        members={lookup.members}
        myId={lookup.myId}
        selectedId={conversationId}
        isLoading={list.isLoading}
        isError={list.isError}
        onRetry={() => list.refetch()}
        onNewChannel={() => setCreateOpen(true)}
        onNewDm={() => setDmOpen(true)}
        onBrowse={() => setBrowseOpen(true)}
      />

      <section className={cn("relative min-w-0 flex-1", conversationId ? "flex" : "hidden md:flex")}>
        {conversationId && conversation ? (
          <ConversationView key={conversation.id} conversation={conversation} joined={joined} lookup={lookup} highlightId={searchParams.get("m")} onBack={() => go(null)} onLeft={() => go(null)} />
        ) : conversationId && (list.isLoading || browse.isLoading) ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Loading...</div>
        ) : conversationId ? (
          <Empty className="m-auto">
            <EmptyHeader>
              <EmptyMedia variant="icon"><MessageSquareIcon /></EmptyMedia>
              <EmptyTitle>Conversation not found</EmptyTitle>
              <EmptyDescription>It may have been archived, or you may not have access to it.</EmptyDescription>
            </EmptyHeader>
            <EmptyContent><Button variant="outline" onClick={() => go(null)}>Back to messages</Button></EmptyContent>
          </Empty>
        ) : (
          <Empty className="m-auto">
            <EmptyHeader>
              <EmptyMedia variant="icon"><MessageSquareIcon /></EmptyMedia>
              <EmptyTitle>{conversations.length === 0 ? "No conversations yet" : "Pick a conversation"}</EmptyTitle>
              <EmptyDescription>
                {conversations.length === 0
                  ? "Create a channel for a topic your team discusses, or message a teammate directly."
                  : "Choose a channel or a direct message on the left. Press [ or ] to move between them."}
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <div className="flex gap-2">
                <Button onClick={() => setCreateOpen(true)}>Create a channel</Button>
                <Button variant="outline" onClick={() => setDmOpen(true)}>New message</Button>
              </div>
            </EmptyContent>
          </Empty>
        )}
      </section>

      <CreateChannelDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={go} />
      <NewDmDialog open={dmOpen} onOpenChange={setDmOpen} onOpened={go} />
      <BrowseChannelsDialog open={browseOpen} onOpenChange={setBrowseOpen} onJoined={go} />
    </div>
  );
}

function ConversationView({ conversation, joined, lookup, highlightId, onBack, onLeft }: {
  conversation: Conversation;
  joined: boolean;
  lookup: ReturnType<typeof useMemberLookup>;
  highlightId: string | null;
  onBack: () => void;
  onLeft: () => void;
}) {
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const messagesQuery = useConversationMessages(conversation.id);
  const { messages } = messagesQuery;
  const actions = useMessageActions(conversation.id);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const title = conversationTitle(conversation, lookup.members, lookup.myId);
  const isChannel = conversation.kind === "channel";
  const canPost = joined && !conversation.archived;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["comms", workspaceId] });

  const send = useMutation({
    mutationFn: (body: string) => commsApi.post(conversation.id, body),
    onSuccess: refresh,
    onError: (err) => toast.error("Could not send the message", { description: errText(err) }),
  });
  const join = useMutation({ mutationFn: () => commsApi.join(conversation.id), onSuccess: refresh, onError: (e) => toast.error("Could not join", { description: errText(e) }) });
  const leave = useMutation({
    mutationFn: () => commsApi.leave(conversation.id),
    onSuccess: () => { void refresh(); onLeft(); },
    onError: (e) => toast.error("Could not leave", { description: errText(e) }),
  });
  const archive = useMutation({
    mutationFn: (archived: boolean) => commsApi.updateChannel(conversation.id, { archived }),
    onSuccess: refresh,
    onError: (e) => toast.error("Could not change the channel", { description: errText(e) }),
  });
  const invite = useMutation({
    mutationFn: (userId: string) => commsApi.invite(conversation.id, userId),
    onSuccess: ({ added }) => { toast.success(added ? "Added to the channel" : "Already in the channel"); void refresh(); setInviteOpen(false); },
    onError: (e) => toast.error("Could not add them", { description: errText(e) }),
  });

  // Mark read once the newest message is on screen and the tab is in front. The server pointer only moves forward.
  const newestSeq = messages[messages.length - 1]?.seq ?? 0;
  const markedSeq = useRef(0);
  const { mutate: markRead } = actions.markRead;
  useEffect(() => {
    if (!joined || newestSeq === 0 || newestSeq <= markedSeq.current) return;
    const tryMark = () => {
      if (document.visibilityState !== "visible" || newestSeq <= markedSeq.current) return;
      markedSeq.current = newestSeq;
      markRead(newestSeq);
    };
    tryMark();
    document.addEventListener("visibilitychange", tryMark);
    return () => document.removeEventListener("visibilitychange", tryMark);
  }, [joined, newestSeq, markRead]);

  const editLast = () => {
    const mineLast = [...messages].reverse().find((m) => m.author_user_id === lookup.myId && m.author_kind === "user" && !m.deleted);
    if (mineLast) setEditingId(mineLast.id);
  };
  const openThread = (m: CommsMessage) => setThreadId(m.id);
  const memberLine = useMemo(() => {
    if (conversation.kind === "dm") return `${conversation.member_ids?.length ?? 0} people`;
    return `${conversation.member_count ?? 0} ${conversation.member_count === 1 ? "member" : "members"}`;
  }, [conversation]);

  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          <Button variant="ghost" size="icon" className="-ml-2 size-8 md:hidden" onClick={onBack} aria-label="Back to conversations">
            <ArrowLeftIcon />
          </Button>
          {isChannel && (conversation.visibility === "private" ? <LockIcon className="size-4 text-muted-foreground" /> : <HashIcon className="size-4 text-muted-foreground" />)}
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          {conversation.topic && <span className="hidden truncate text-sm text-muted-foreground sm:inline">{conversation.topic}</span>}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">{memberLine}</span>
          {!joined && isChannel && (
            <Button size="sm" onClick={() => join.mutate()} disabled={join.isPending}>Join channel</Button>
          )}
          {joined && isChannel && (
            <>
              <Popover open={inviteOpen} onOpenChange={setInviteOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" size="sm" className="gap-1.5"><UserPlusIcon /> Add people</Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-64 p-2">
                  <MemberPicker value={[]} onChange={(ids) => ids[0] && invite.mutate(ids[0])} placeholder="Select a member" />
                </PopoverContent>
              </Popover>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-8" aria-label="Channel options"><MoreHorizontalIcon /></Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => leave.mutate()}><LogOutIcon /> Leave channel</DropdownMenuItem>
                  {(conversation.my_role === "owner" || lookup.myRole === "owner" || lookup.myRole === "admin") && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onClick={() => archive.mutate(!conversation.archived)}>
                        {conversation.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
                        {conversation.archived ? "Unarchive channel" : "Archive channel"}
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </header>

        <MessageList
          className="min-h-0 flex-1"
          messages={messages}
          lookup={lookup}
          isLoading={messagesQuery.isLoading}
          isError={messagesQuery.isError}
          onRetry={() => messagesQuery.refetch()}
          hasMore={!!messagesQuery.hasNextPage}
          loadingMore={messagesQuery.isFetchingNextPage}
          onLoadMore={() => messagesQuery.fetchNextPage()}
          empty={
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon"><MessageSquareIcon /></EmptyMedia>
                <EmptyTitle>{isChannel ? `This is the start of ${title}` : `Say hello to ${title}`}</EmptyTitle>
                <EmptyDescription>{canPost ? "Write the first message below." : "Nothing here yet."}</EmptyDescription>
              </EmptyHeader>
            </Empty>
          }
          editingId={editingId}
          onStartEdit={setEditingId}
          onStopEdit={() => setEditingId(null)}
          onSaveEdit={(id, body) => actions.edit.mutateAsync({ id, body })}
          onDelete={(id) => actions.remove.mutate(id)}
          onReact={(id, emoji, on) => actions.react.mutate({ id, emoji, on })}
          onOpenThread={openThread}
          highlightId={highlightId}
        />

        <div className="shrink-0 border-t p-3">
          {conversation.archived && <p className="mb-2 text-xs text-muted-foreground">This channel is archived. Unarchive it to post.</p>}
          <Composer
            autoFocus
            placeholder={isChannel ? `Message ${title}` : `Message ${title}`}
            disabled={!canPost}
            disabledReason={joined ? "This channel is archived" : "Join this channel to post"}
            onSend={(body) => send.mutateAsync(body)}
            onEditLast={editLast}
          />
        </div>
      </div>

      {threadId && (
        <ThreadPanel key={threadId} conversationId={conversation.id} rootId={threadId} lookup={lookup} canPost={canPost} onClose={() => setThreadId(null)} />
      )}
    </div>
  );
}
