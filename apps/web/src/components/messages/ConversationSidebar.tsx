"use client";

import { Link } from "react-router-dom";
import { HashIcon, LockIcon, MessageSquarePlusIcon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { conversationTitle } from "@/components/messages/messages-model";
import type { Conversation } from "@/lib/api/comms-api";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { cn } from "@/lib/utils";

interface Props {
  conversations: Conversation[];
  members: WorkspaceMember[];
  myId: string | null;
  selectedId: string | null;
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  onNewChannel: () => void;
  onNewDm: () => void;
  onBrowse: () => void;
  className?: string;
}

function UnreadBadge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="ml-auto flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground" aria-label={`${n} unread`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

export function ConversationSidebar({ conversations, members, myId, selectedId, isLoading, isError, onRetry, onNewChannel, onNewDm, onBrowse, className }: Props) {
  const channels = conversations.filter((c) => c.kind === "channel");
  const dms = conversations.filter((c) => c.kind === "dm");

  const row = (c: Conversation) => {
    const title = conversationTitle(c, members, myId);
    const others = (c.member_ids ?? []).filter((id) => id !== myId);
    const first = members.find((m) => m.user_id === others[0]);
    const active = c.id === selectedId;
    return (
      <li key={c.id}>
        <Link
          to={`/messages/${c.id}`}
          aria-current={active ? "page" : undefined}
          className={cn(
            "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
            active && "bg-primary/10 font-semibold text-primary hover:bg-primary/15",
            !active && c.unread_count > 0 && "font-semibold",
          )}
        >
          {c.kind === "channel" ? (
            c.visibility === "private" ? <LockIcon className="size-4 shrink-0 text-muted-foreground" /> : <HashIcon className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <MemberAvatar member={first ?? { name: title, avatar_url: null }} className="size-5" />
          )}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <UnreadBadge n={c.muted ? 0 : c.unread_count} />
        </Link>
      </li>
    );
  };

  return (
    <nav aria-label="Conversations" className={cn("flex w-full shrink-0 flex-col border-r bg-card md:w-72", className)}>
      <div className="flex h-12 shrink-0 items-center justify-between border-b px-4">
        <h1 className="text-sm font-semibold">Messages</h1>
        <Button variant="ghost" size="icon" className="size-8" onClick={onNewDm} aria-label="New direct message">
          <MessageSquarePlusIcon />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2">
        {isLoading ? (
          <div className="space-y-2 p-1">
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-7 w-full" />)}
          </div>
        ) : isError ? (
          <div className="px-2 py-8 text-center">
            <p className="text-sm text-muted-foreground">Could not load conversations.</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={onRetry}>Try again</Button>
          </div>
        ) : (
          <>
            <section>
              <div className="mb-1 flex items-center justify-between px-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Channels</h2>
                <Button variant="ghost" size="icon" className="size-6" onClick={onNewChannel} aria-label="Create a channel">
                  <PlusIcon />
                </Button>
              </div>
              {channels.length === 0 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">No channels yet.</p>
              ) : (
                <ul className="space-y-0.5">{channels.map(row)}</ul>
              )}
              <Button variant="ghost" size="sm" className="mt-1 w-full justify-start gap-2 px-2 text-muted-foreground" onClick={onBrowse}>
                <SearchIcon /> Browse channels
              </Button>
            </section>
            <section>
              <div className="mb-1 px-2">
                <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Direct messages</h2>
              </div>
              {dms.length === 0 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">Start a conversation with a teammate.</p>
              ) : (
                <ul className="space-y-0.5">{dms.map(row)}</ul>
              )}
            </section>
          </>
        )}
      </div>
    </nav>
  );
}
