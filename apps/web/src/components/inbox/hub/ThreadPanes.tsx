"use client";

import { safeLinkedInUrl } from "@/lib/safe-link";
import { useCallback, useMemo } from "react";
import { Link } from "react-router-dom";
import { AlertTriangleIcon } from "lucide-react";
import { toast } from "sonner";
import { InboxComposer, type ComposerHandle } from "@/components/inbox/hub/InboxComposer";
import { BotDraftCard, MeetingCard, MessageList, SummaryStrip, ThreadHeader, type HeaderActions } from "@/components/inbox/hub/ThreadParts";
import { ThreadView } from "@/components/inbox/email/ThreadView";
import { ChooseAccountNotice } from "@/components/linkedin/ChooseAccountNotice";
import { useAiSummary, useBotDraft, useChatAccount, useDiscardDraft, useLinkedInAccounts, useLinkedInMessages, useLeadDetail, useSendLinkedIn, useSuggest, apiMessage } from "@/hooks/useInbox";
import { apiJson } from "@/lib/api/http";
import type { DraftView } from "@/lib/api/bot-api";
import type { InboxItem } from "@/lib/api/inbox-api";
import type { EmailOutbox, InboxAccount } from "@/lib/api/email-inbox-api";
import { SUMMARY_MIN_MESSAGES } from "@/lib/inbox-ui";
import type { AttachmentRef } from "@/lib/message-attachments";
import { useQueryClient } from "@tanstack/react-query";
import { useWorkspace } from "@/contexts/WorkspaceContext";

export interface ComposerState {
  text: string;
  /** set while the text came from a bot draft: Send then goes through the draft so the review queue records it */
  draftId: string | null;
  /** files attached to the reply (none while the text is a bot draft) */
  attachments?: AttachmentRef[];
}
export const emptyComposer: ComposerState = { text: "", draftId: null };

export interface LinkedInThreadHandle {
  focusComposer: () => void;
}

interface LinkedInProps {
  item: InboxItem;
  actions: Omit<HeaderActions, "profileUrl" | "canWrite">;
  canWrite: boolean;
  composer: ComposerState;
  onComposer: (next: ComposerState) => void;
  composerRef: React.RefObject<ComposerHandle>;
  onSent: () => void;
}

export function LinkedInThread({ item, actions, canWrite, composer, onComposer, composerRef, onSent }: LinkedInProps) {
  const accounts = useLinkedInAccounts();
  const lead = useLeadDetail(item.lead.id);
  // a chat whose account was removed has no sender until a person chooses one; the first active account is never substituted for it
  const { accountId, readFallback, removed, choose } = useChatAccount(item, accounts);
  const account = accounts.data?.find((a: any) => a.id === accountId) as any;
  const messages = useLinkedInMessages(item, readFallback);
  const list = messages.data ?? [];
  const summary = useAiSummary(item, list.length >= SUMMARY_MIN_MESSAGES);
  const draft = useBotDraft(item.bot_draft_id);
  const send = useSendLinkedIn();
  const suggest = useSuggest(item.id);
  const discard = useDiscardDraft();
  const qc = useQueryClient();
  const { workspaceId } = useWorkspace();
  const broken = account && account.status !== "active";
  const sendingAs = (account?.name || account?.account_name || item.account?.name || null) as string | null;
  const profileUrl = safeLinkedInUrl(lead.data?.profile_url ?? lead.data?.profileUrl);

  const messagesWithBot = useMemo(() => list, [list]);

  const doSend = useCallback((text: string, attachments: AttachmentRef[]) => {
    if (!accountId || !item.chat_id) { toast.error("No LinkedIn account is connected for this chat"); return; }
    send.mutate(
      { item, accountId, text, draftId: composer.draftId, attachments },
      { onSuccess: () => { onComposer(emptyComposer); toast.success("Message sent"); onSent(); } },
    );
  }, [accountId, composer.draftId, item, onComposer, onSent, send]);

  const fill = (d: DraftView, caret: "end" | "start") => {
    onComposer({ text: d.draft_text, draftId: d.id });
    requestAnimationFrame(() => {
      composerRef.current?.focus();
      if (caret === "start") (document.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement | null)?.setSelectionRange(0, 0);
    });
  };
  const handOff = async (d: DraftView) => {
    if (!item.lead.id) return;
    try {
      await apiJson(`/api/v1/bot/leads/${encodeURIComponent(item.lead.id)}/freeze`, { method: "POST", body: {} });
      await discard.mutateAsync({ id: d.id, reason: "A person took over this chat" });
      toast.success("The bot stays out of this chat. It is yours now.");
      void qc.invalidateQueries({ queryKey: ["inbox", workspaceId] });
    } catch (err) {
      toast.error("Could not hand the chat over", { description: apiMessage(err) });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ThreadHeader item={item} sendingAs={sendingAs} actions={{ ...actions, profileUrl, canWrite }} />
      {broken && (
        <div role="alert" className="flex items-center gap-2 border-b bg-warning-bg px-4 py-2 text-xs text-warning-fg">
          <AlertTriangleIcon className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">The LinkedIn account {sendingAs ? `"${sendingAs}" ` : ""}needs to be reconnected before you can send from it. You can still read this chat.</span>
          <Link to="/accounts" className="shrink-0 font-semibold underline underline-offset-2">Reconnect</Link>
        </div>
      )}
      {list.length >= SUMMARY_MIN_MESSAGES && <SummaryStrip query={summary as any} />}
      <MessageList
        messages={messagesWithBot}
        loading={messages.isLoading}
        error={messages.isError ? apiMessage(messages.error) : null}
        onRetry={() => messages.refetch()}
        leadName={item.lead.name}
        avatar={item.lead.avatar_url}
        resetKey={item.id}
      />
      {item.meeting && <MeetingCard startsAt={item.meeting.starts_at} prepareHref="/meeting-notes" />}
      {item.bot_draft_id && (
        <BotDraftCard
          draft={draft.data}
          loading={draft.isLoading}
          error={draft.isError}
          busy={send.isPending || discard.isPending}
          canWrite={canWrite}
          inComposer={composer.draftId === item.bot_draft_id && !!composer.text}
          onApprove={(d) => fill(d, "end")}
          onEdit={(d) => fill(d, "start")}
          onHandOff={handOff}
          onDiscard={(d) => discard.mutate({ id: d.id, reason: null })}
        />
      )}
      {removed && canWrite && (
        <div className="border-t p-3">
          <ChooseAccountNotice action="Send from this account" onChoose={choose}>
            Choose the account to read and reply with. The reply goes out from the account you pick, nothing is switched for you.
          </ChooseAccountNotice>
        </div>
      )}
      <InboxComposer
        ref={composerRef}
        value={composer.text}
        onChange={(text) => onComposer({ ...composer, text })}
        onSend={doSend}
        attachments={composer.attachments ?? []}
        onAttachments={composer.draftId ? undefined : (attachments) => onComposer({ ...composer, attachments })}
        sending={send.isPending}
        sendingAs={sendingAs}
        disabled={!canWrite || !!broken || !accountId}
        disabledReason={!canWrite ? "Your role can read the inbox but not send." : removed ? "Choose a LinkedIn account to send from." : broken ? "Reconnect the LinkedIn account to send." : "Connect a LinkedIn account to send."}
        leadId={item.lead.id}
        onSuggest={canWrite ? async () => (await suggest.mutateAsync()).suggestions : undefined}
        draftNote={composer.draftId ? "From the bot draft. Review it, then press Send." : null}
        onClearDraftNote={() => onComposer({ ...composer, draftId: null })}
      />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------ email

interface EmailProps {
  item: InboxItem;
  accounts: InboxAccount[];
  canWrite: boolean;
  replyTick: number;
  onBack: () => void;
  onArchived: (threadId: string) => void;
  onForward: (seed: { threadId: string; accountId: string }) => void;
  onSend: React.ComponentProps<typeof ThreadView>["onSend"];
  restored: EmailOutbox | null;
  onRestoredUsed: () => void;
}

/** An email thread keeps the Email features (folders marks, star, snooze, assignment, linked person, undo send) and gets the AI summary on top. */
export function EmailThread(p: EmailProps) {
  const long = (p.item.message_count ?? 0) >= SUMMARY_MIN_MESSAGES;
  const summary = useAiSummary(p.item, long);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {long && <SummaryStrip query={summary as any} />}
      <div className="min-h-0 flex-1">
        <ThreadView
          key={p.item.thread_id!}
          threadId={p.item.thread_id!}
          accounts={p.accounts}
          canWrite={p.canWrite}
          replyTick={p.replyTick}
          onBack={p.onBack}
          onArchived={p.onArchived}
          onForward={p.onForward}
          onSend={p.onSend}
          restored={p.restored}
          onRestoredUsed={p.onRestoredUsed}
        />
      </div>
    </div>
  );
}

