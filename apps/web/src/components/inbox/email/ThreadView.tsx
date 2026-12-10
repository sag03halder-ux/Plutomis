"use client";

import { useEffect, useMemo, useState } from "react";
import { ArchiveIcon, ArchiveRestoreIcon, ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon, DownloadIcon, ForwardIcon, MailIcon, PaperclipIcon, ReplyIcon, StarIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Composer, replySeed } from "@/components/inbox/email/Composer";
import { LinkedPersonChip } from "@/components/inbox/email/LinkedPersonChip";
import { MessageBody } from "@/components/inbox/email/MessageBody";
import { SnoozeMenu } from "@/components/inbox/email/SnoozeMenu";
import { MemberPicker } from "@/components/members/MemberPicker";
import { useAssignThread, useEmailThread, useMarkThreads } from "@/hooks/useEmailInbox";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { API_URL } from "@/lib/auth-api";
import { emailInboxApi, type EmailAttachment, type EmailMessage, type EmailOutbox, type InboxAccount } from "@/lib/api/email-inbox-api";
import { addressesToText, blockedReasonLabel, formatFullTime, humanSize, initialsOf, nameOf } from "@/lib/email-inbox";
import { cn } from "@/lib/utils";

interface Props {
  threadId: string;
  accounts: InboxAccount[];
  canWrite: boolean;
  /** Incremented by the "r" shortcut: opens the reply box. */
  replyTick: number;
  onBack: () => void;
  /** After archive: the parent moves to the next thread. */
  onArchived: (threadId: string) => void;
  onForward: (seed: { threadId: string; accountId: string }) => void;
  onSend: (input: Parameters<React.ComponentProps<typeof Composer>["onSend"]>[0] & { threadId?: string }) => Promise<EmailOutbox | void>;
  /** A reply that was undone comes back here with its text. */
  restored: EmailOutbox | null;
  onRestoredUsed: () => void;
}

export function ThreadView({ threadId, accounts, canWrite, replyTick, onBack, onArchived, onForward, onSend, restored, onRestoredUsed }: Props) {
  const { workspaceId } = useWorkspace();
  const q = useEmailThread(threadId);
  const mark = useMarkThreads();
  const assign = useAssignThread();
  const [replyOpen, setReplyOpen] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setReplyOpen(false);
    setOpen({});
  }, [threadId]);
  useEffect(() => {
    if (replyTick > 0 && canWrite) setReplyOpen(true);
  }, [replyTick, canWrite]);
  useEffect(() => {
    if (restored && restored.thread_id === threadId && restored.kind === "reply") setReplyOpen(true);
  }, [restored, threadId]);

  // Opening a thread reads it (a person who cannot see it never gets here: the server answers 404).
  const detail = q.data;
  const unread = detail?.thread.unread;
  useEffect(() => {
    if (detail && unread) mark.mutate({ ids: [threadId], action: "read" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.thread.id, unread]);

  const messages = detail?.messages ?? [];
  const lastId = messages[messages.length - 1]?.id;
  const account = accounts.find((a) => a.id === detail?.thread.email_account_id);
  // who the reply goes to: the last message that is not ours, else the last message
  const replyTo = [...messages].reverse().find((m) => m.direction !== "out") ?? messages[messages.length - 1];
  const replyName = replyTo ? nameOf(replyTo.from) : "sender";
  const canReply = canWrite && !!detail?.permissions.can_reply && !!account?.can_send;
  const lastMessage = messages[messages.length - 1];

  const replyDefaults = useMemo(() => {
    if (!detail || !lastMessage) return { to: "", cc: "" };
    const own = detail.thread.account.email_address.toLowerCase();
    const to = lastMessage.direction === "in" ? [lastMessage.from] : lastMessage.to;
    const cc = [...lastMessage.to, ...lastMessage.cc].filter((a) => a.address.toLowerCase() !== own && !to.some((t) => t.address === a.address));
    return { to: addressesToText(to), cc: addressesToText(cc) };
  }, [detail, lastMessage]);

  if (q.isLoading) {
    return (
      <div className="space-y-4 p-6" aria-busy="true">
        <Skeleton className="h-7 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }
  if (q.isError || !detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-sm text-muted-foreground">This thread could not be opened. It may have been removed or you may not have access.</p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button>
          <Button type="button" variant="ghost" size="sm" onClick={onBack}>Back to the list</Button>
        </div>
      </div>
    );
  }

  const t = detail.thread;
  const isOpen = (m: EmailMessage) => open[m.id] ?? m.id === lastId;
  const seed = restored && restored.thread_id === threadId && restored.kind === "reply"
    ? { accountId: restored.email_account_id, to: addressesToText(restored.to), cc: addressesToText(restored.cc), body: restored.body }
    : replySeed(detail.drafts.find((d) => d.kind === "reply"), { to: replyDefaults.to });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-3 border-b px-4 py-3 md:px-6">
        <div className="flex items-start gap-2">
          <Button type="button" variant="ghost" size="icon" className="-ml-2 size-8 shrink-0 lg:hidden" onClick={onBack} aria-label="Back to the list">
            <ArrowLeftIcon className="size-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <h2 className="break-words text-lg font-semibold leading-snug tracking-tight">{t.subject || "(no subject)"}</h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <span>{t.message_count === 1 ? "1 message" : `${t.message_count} messages`}</span>
              <span aria-hidden>·</span>
              <span className="truncate">{t.account.email_address}</span>
              {t.account.shared && <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">Shared</Badge>}
              {t.needs_reply && <Badge variant="outline" className="h-5 border-primary/30 px-1.5 text-[10px] text-primary">Needs reply</Badge>}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {t.archived ? (
            <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => mark.mutate({ ids: [t.id], action: "unarchive" })}>
              <ArchiveRestoreIcon className="mr-1.5 size-4" />Move to inbox
            </Button>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => { mark.mutate({ ids: [t.id], action: "archive" }); onArchived(t.id); }}>
              <ArchiveIcon className="mr-1.5 size-4" />Archive
            </Button>
          )}
          <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={t.starred ? "Remove star" : "Star"} aria-pressed={t.starred} title="Star (S)" onClick={() => mark.mutate({ ids: [t.id], action: t.starred ? "unstar" : "star" })}>
            <StarIcon className={cn("size-4", t.starred && "fill-amber-400 text-amber-500")} />
          </Button>
          <SnoozeMenu snoozedUntil={t.snoozed_until} onSnooze={(d) => { mark.mutate({ ids: [t.id], action: "snooze", until: d.toISOString() }); onArchived(t.id); }} onClear={() => mark.mutate({ ids: [t.id], action: "unsnooze" })} />
          <Button type="button" variant="ghost" size="sm" className="h-8" title="Mark as unread (U)" onClick={() => { mark.mutate({ ids: [t.id], action: "unread" }); onBack(); }}>
            <MailIcon className="mr-1.5 size-4" />Unread
          </Button>
          {canWrite && (
            <div className="ml-auto flex items-center gap-1.5">
              <span className="hidden text-xs text-muted-foreground sm:inline">Assigned to</span>
              <MemberPicker
                value={t.assignee ? [t.assignee.user_id] : []}
                onChange={(ids) => assign.mutate({ id: t.id, userId: ids[0] ?? null })}
                placeholder="Unassigned"
                className="h-8 w-40 text-sm"
              />
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <LinkedPersonChip thread={t} canWrite={canWrite} />
          {t.link_source === "email_match" && <span className="text-xs text-muted-foreground">Matched by email address</span>}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="thread-messages">
        <ol className="divide-y">
          {messages.map((m) => (
            <li key={m.id} className="px-4 py-3 md:px-6">
              <button type="button" className="flex w-full items-start gap-3 text-left" onClick={() => setOpen((o) => ({ ...o, [m.id]: !isOpen(m) }))} aria-expanded={isOpen(m)}>
                <span className={cn("mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-medium", m.direction === "out" ? "bg-primary/10 text-primary" : "bg-muted")}>{initialsOf(nameOf(m.from))}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="truncate text-sm font-medium">{m.direction === "out" ? "You" : nameOf(m.from)}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatFullTime(m.sent_at)}</span>
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {isOpen(m) ? `to ${addressesToText(m.to) || "undisclosed recipients"}${m.cc.length ? `, cc ${addressesToText(m.cc)}` : ""}` : m.body_text.replace(/\s+/g, " ").slice(0, 140)}
                  </span>
                </span>
                {isOpen(m) ? <ChevronDownIcon className="mt-1 size-4 shrink-0 text-muted-foreground" /> : <ChevronRightIcon className="mt-1 size-4 shrink-0 text-muted-foreground" />}
              </button>
              {isOpen(m) && (
                <div className="mt-3 space-y-3 pl-0 md:pl-11">
                  <MessageBody message={m} />
                  {m.attachments.filter((a) => !a.inline).length > 0 && <AttachmentList attachments={m.attachments.filter((a) => !a.inline)} workspaceId={workspaceId} />}
                </div>
              )}
            </li>
          ))}
        </ol>
      </div>

      {/* The reply area is docked at the bottom of the pane, outside the scrolling messages: a short thread no longer leaves a void under a floating
          button row, and a long thread keeps its reply box in reach. While writing, it grows up to three quarters of the pane and scrolls on its own. */}
      <div className="max-h-[75%] shrink-0 overflow-y-auto border-t bg-background px-4 py-3 md:px-6" data-testid="thread-reply-dock">
          {!canReply ? (
            <p className="text-sm text-muted-foreground">
              {!canWrite ? "You can read this mailbox but not send from it." : account && !account.can_send ? "This email account is not active, so replies are off." : "Replies are not available for this thread."}
            </p>
          ) : !replyOpen ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="flex h-11 min-w-0 flex-1 basis-60 items-center gap-2 rounded-lg border bg-card px-3 text-left text-sm text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setReplyOpen(true)}
                aria-label={`Reply to ${replyName}`}
                title="Reply (R)"
              >
                <ReplyIcon className="size-4 shrink-0" aria-hidden />
                <span className="truncate">Reply to {replyName}</span>
              </button>
              <Button type="button" variant="outline" size="sm" className="h-11" onClick={() => onForward({ threadId: t.id, accountId: t.email_account_id })}><ForwardIcon className="mr-1.5 size-4" />Forward</Button>
              {detail.drafts.some((d) => d.kind === "reply") && <span className="basis-full text-xs text-muted-foreground">You have a saved draft. Press Reply to continue it.</span>}
            </div>
          ) : (
            <Composer
              key={`${threadId}-${seed.draftId ?? restored?.id ?? "new"}`}
              mode="reply"
              accounts={accounts}
              threadId={t.id}
              threadAccountId={t.email_account_id}
              seed={seed}
              replyAllCc={replyDefaults.cc}
              autoFocus
              compact
              onSend={async (input) => {
                const o = await onSend({ ...input, threadId: t.id });
                setReplyOpen(false);
                onRestoredUsed();
                return o;
              }}
              onDiscard={() => { setReplyOpen(false); onRestoredUsed(); }}
            />
          )}
      </div>
    </div>
  );
}

const extensionLabel = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? "").toUpperCase();

function AttachmentList({ attachments, workspaceId }: { attachments: EmailAttachment[]; workspaceId: string | null }) {
  return (
    <ul className="flex min-w-0 flex-wrap gap-2" aria-label="Attachments">
      {attachments.map((a) => {
        const body = (
          <>
            <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="max-w-48 truncate">{a.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{humanSize(a.size_bytes)}{extensionLabel(a.name) ? ` · ${extensionLabel(a.name)}` : ""}</span>
            {a.downloadable ? <DownloadIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <span className="shrink-0 text-xs text-muted-foreground">({blockedReasonLabel(a.blocked_reason)})</span>}
          </>
        );
        return (
          <li key={a.id} className="min-w-0 max-w-full">
            {a.downloadable ? (
              <a
                href={`${API_URL}${emailInboxApi.attachmentPath(a.id)}${workspaceId ? `?workspace_id=${encodeURIComponent(workspaceId)}` : ""}`}
                className="inline-flex max-w-full items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                download
              >
                {body}
              </a>
            ) : (
              <span className="inline-flex max-w-full items-center gap-2 rounded-md border border-dashed px-2.5 py-1.5 text-sm text-muted-foreground">{body}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

