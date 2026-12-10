"use client";

/**
 * Triage mode (design doc section 8): one conversation at a time, the last messages, the bot draft or an empty message box, and four big
 * actions: Send (only after you read it, from the box), Snooze, Archive, Skip. Keys: E archives, S snoozes to tomorrow morning, the right
 * arrow skips, Escape leaves, and Cmd/Ctrl+Enter sends from the focused message box. No key sends by itself.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArchiveIcon, CheckCircle2Icon, ChevronRightIcon, ClockIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { InboxComposer, type ComposerHandle } from "@/components/inbox/hub/InboxComposer";
import { BotDraftCard, MessageList } from "@/components/inbox/hub/ThreadParts";
import { SnoozeMenuButton } from "@/components/inbox/hub/RowMenus";
import { ChooseAccountNotice } from "@/components/linkedin/ChooseAccountNotice";
import { apiMessage, useBotDraft, useChatAccount, useDiscardDraft, useLinkedInAccounts, useLinkedInMessages, useSendLinkedIn, useSuggest } from "@/hooks/useInbox";
import type { DraftView } from "@/lib/api/bot-api";
import type { InboxItem } from "@/lib/api/inbox-api";
import { isTypingTarget } from "@/lib/shortcuts";
import { INTENT_META, previewLine, snoozePresets } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

interface Props {
  queue: InboxItem[];
  canWrite: boolean;
  onExit: () => void;
  onArchive: (item: InboxItem) => void;
  onSnooze: (item: InboxItem, at: Date) => void;
  onOpenEmail: (item: InboxItem) => void;
}

function Card({ item, canWrite, composerText, onComposerText, draftId, onDraftId, onSent, composerRef }: {
  item: InboxItem; canWrite: boolean; composerText: string; onComposerText: (t: string) => void; draftId: string | null; onDraftId: (id: string | null) => void; onSent: () => void; composerRef: React.RefObject<ComposerHandle>;
}) {
  const accounts = useLinkedInAccounts();
  const { accountId, readFallback, removed, choose } = useChatAccount(item, accounts);
  const account = accounts.data?.find((a: any) => a.id === accountId) as any;
  const messages = useLinkedInMessages(item, readFallback);
  const draft = useBotDraft(item.bot_draft_id);
  const send = useSendLinkedIn();
  const suggest = useSuggest(item.id);
  const discard = useDiscardDraft();
  const broken = account && account.status !== "active";
  const last = (messages.data ?? []).slice(-6);
  const fill = (d: DraftView) => { onComposerText(d.draft_text); onDraftId(d.id); requestAnimationFrame(() => composerRef.current?.focus()); };

  if (item.channel === "email") {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm font-medium">{item.subject || "(no subject)"}</p>
        <p className="max-w-md text-sm text-muted-foreground">{previewLine(item)}</p>
        <p className="text-xs text-muted-foreground">Email replies are written in the thread, with undo send. Archive, snooze or skip from here.</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageList messages={last} loading={messages.isLoading} error={messages.isError ? apiMessage(messages.error) : null} onRetry={() => messages.refetch()} leadName={item.lead.name} avatar={item.lead.avatar_url} resetKey={item.id} />
      {item.bot_draft_id && (
        <BotDraftCard draft={draft.data} loading={draft.isLoading} error={draft.isError} canWrite={canWrite} busy={send.isPending || discard.isPending}
          onApprove={fill} onEdit={fill} onHandOff={() => toast.message("Open the conversation to hand it over")} onDiscard={(d) => discard.mutate({ id: d.id, reason: null })} />
      )}
      {removed && canWrite && (
        <div className="border-t p-3">
          <ChooseAccountNotice action="Send from this account" onChoose={choose} />
        </div>
      )}
      <InboxComposer
        ref={composerRef}
        value={composerText}
        onChange={onComposerText}
        onSend={(text) => {
          if (!accountId || !item.chat_id) return;
          send.mutate({ item, accountId, text, draftId }, { onSuccess: () => { toast.success("Message sent"); onSent(); } });
        }}
        sending={send.isPending}
        sendingAs={(account?.name || account?.account_name || item.account?.name || null) as string | null}
        disabled={!canWrite || !!broken || !accountId}
        disabledReason={removed ? "Choose a LinkedIn account to send from." : broken ? "Reconnect the LinkedIn account to send." : "You cannot send from here."}
        leadId={item.lead.id}
        onSuggest={canWrite ? async () => (await suggest.mutateAsync()).suggestions : undefined}
        draftNote={draftId ? "From the bot draft. Review it, then press Send." : null}
        onClearDraftNote={() => onDraftId(null)}
      />
    </div>
  );
}

export function TriageMode({ queue, canWrite, onExit, onArchive, onSnooze, onOpenEmail }: Props) {
  const [index, setIndex] = useState(0);
  const [handled, setHandled] = useState(0);
  const [text, setText] = useState("");
  const [draftId, setDraftId] = useState<string | null>(null);
  const composerRef = useRef<ComposerHandle>(null);
  const total = queue.length;
  const item = queue[index] ?? null;
  const done = index >= total;

  const advance = useCallback((counted: boolean) => {
    setText("");
    setDraftId(null);
    setIndex((i) => i + 1);
    if (counted) setHandled((h) => h + 1);
  }, []);

  const tomorrow = useMemo(() => snoozePresets().find((p) => p.id === "tomorrow")!.at, []);
  const doArchive = useCallback(() => { if (item && canWrite) { onArchive(item); advance(true); } }, [advance, canWrite, item, onArchive]);
  const doSnooze = useCallback((at: Date) => { if (item && canWrite) { onSnooze(item, at); advance(true); } }, [advance, canWrite, item, onSnooze]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "Escape") { e.preventDefault(); onExit(); return; }
      if (isTypingTarget(e.target) || done) return;
      if (e.key === "ArrowRight") { e.preventDefault(); advance(false); }
      else if (e.key === "e") { e.preventDefault(); doArchive(); }
      else if (e.key === "s") { e.preventDefault(); doSnooze(tomorrow); toast.message("Snoozed until tomorrow morning"); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [advance, doArchive, doSnooze, done, onExit, tomorrow]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-background" role="dialog" aria-modal="true" aria-label="Triage mode" data-testid="triage">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b px-4">
        <Button type="button" variant="ghost" size="icon" className="size-9" onClick={onExit} aria-label="Leave triage mode"><XIcon className="size-5" /></Button>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Triage</div>
          <div className="text-xs text-muted-foreground" aria-live="polite">{done ? `${handled} handled` : `${index + 1} of ${total}`}</div>
        </div>
        <div className="hidden h-1.5 w-40 overflow-hidden rounded-full bg-muted sm:block" aria-hidden><div className="h-full bg-primary transition-all" style={{ width: `${total ? (Math.min(index, total) / total) * 100 : 0}%` }} /></div>
      </header>
      {done || !item ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <CheckCircle2Icon className="size-12 text-success" />
          <h2 className="text-xl font-semibold">All caught up</h2>
          <p className="max-w-sm text-sm text-muted-foreground">{total === 0 ? "No one is waiting for you." : `You went through ${total} conversation${total === 1 ? "" : "s"}.`}</p>
          <Button onClick={onExit}>Back to the inbox</Button>
        </div>
      ) : (
        <>
          <div className="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-3 px-4 py-3">
            <PersonAvatar name={item.lead.name} src={item.lead.avatar_url} className="size-11" />
            <div className="min-w-0">
              <div className="truncate font-semibold">{item.lead.name}</div>
              <div className="truncate text-xs text-muted-foreground">{[item.lead.headline, item.lead.company].filter(Boolean).join(" at ") || item.subject}</div>
            </div>
            {item.intent && <span className="ml-auto hidden shrink-0 rounded-full bg-info-bg px-2 py-0.5 text-xs font-medium text-info-fg sm:inline" title={item.intent.reason}>{INTENT_META[item.intent.label].text}</span>}
          </div>
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col"><Card key={item.id} item={item} canWrite={canWrite} composerText={text} onComposerText={setText} draftId={draftId} onDraftId={setDraftId} composerRef={composerRef} onSent={() => advance(true)} /></div>
          <footer className="grid shrink-0 grid-cols-3 gap-2 border-t bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:mx-auto sm:w-full sm:max-w-2xl">
            <SnoozeMenuButton big onSnooze={(at) => { if (at) doSnooze(at); }} label="Snooze" />
            <Button type="button" variant="outline" className="h-11" disabled={!canWrite} onClick={doArchive}><ArchiveIcon className="mr-2 size-4" />Archive <Kbd className="ml-2 hidden sm:inline-flex">E</Kbd></Button>
            <Button type="button" variant="outline" className={cn("h-11")} onClick={() => advance(false)}>Skip<ChevronRightIcon className="ml-1 size-4" /></Button>
            {item.channel === "email" ? (
              <Button type="button" className="col-span-3 h-11" onClick={() => { onOpenEmail(item); onExit(); }}>Reply in the thread</Button>
            ) : (
              <p className="col-span-3 text-center text-xs text-muted-foreground">Write or review your reply above, then press Send. <ClockIcon className="mb-0.5 inline size-3" /> S snoozes to tomorrow morning.</p>
            )}
          </footer>
        </>
      )}
    </div>
  );
}
