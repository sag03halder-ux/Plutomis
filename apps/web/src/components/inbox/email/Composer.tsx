"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, Loader2Icon, SendIcon, SparklesIcon, Trash2Icon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { emailInboxApi, type EmailDraft, type EmailOutbox, type InboxAccount } from "@/lib/api/email-inbox-api";
import { addressesToText, parseRecipients } from "@/lib/email-inbox";
import { apiMessage } from "@/hooks/useEmailInbox";
import { isMac } from "@/lib/shortcuts";
import { EmailAiButtons, EmailAiPanel, useEmailAi } from "@/components/inbox/email/EmailAiTools";
import { AttachFiles } from "@/components/attachments/AttachFiles";
import type { AttachmentRef } from "@/lib/message-attachments";
import { cn } from "@/lib/utils";

export type ComposerMode = "compose" | "reply" | "forward";

export interface ComposerSeed {
  accountId?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  draftId?: string;
  /** files of a message that was undone: they come back with the text */
  attachments?: AttachmentRef[];
}

interface Props {
  mode: ComposerMode;
  accounts: InboxAccount[];
  threadId?: string;
  /** The mailbox of the thread (reply and forward send from it). */
  threadAccountId?: string;
  seed?: ComposerSeed;
  /** Reply-all is offered when the last message had other recipients. */
  replyAllCc?: string;
  autoFocus?: boolean;
  compact?: boolean;
  /** Queue the message; resolve when the server accepted it. */
  onSend: (input: { mode: ComposerMode; accountId: string; to: string; cc: string; bcc: string; subject: string; body: string; draftId: string; replyAll: boolean; attachments: AttachmentRef[] }) => Promise<EmailOutbox | void>;
  onDiscard: () => void;
}

const uuid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`.padEnd(36, "0").slice(0, 36));

export function Composer({ mode, accounts, threadId, threadAccountId, seed, replyAllCc, autoFocus, compact, onSend, onDiscard }: Props) {
  const sendable = accounts.filter((a) => a.can_send).sort((a, b) => Number(b.mine) - Number(a.mine));
  const [accountId, setAccountId] = useState(seed?.accountId ?? threadAccountId ?? sendable[0]?.id ?? "");
  const [to, setTo] = useState(seed?.to ?? "");
  const [cc, setCc] = useState(seed?.cc ?? "");
  const [bcc, setBcc] = useState(seed?.bcc ?? "");
  const [showCc, setShowCc] = useState(!!(seed?.cc || seed?.bcc));
  const [subject, setSubject] = useState(seed?.subject ?? "");
  const [body, setBody] = useState(seed?.body ?? "");
  const [replyAll, setReplyAll] = useState(false);
  const [attachments, setAttachments] = useState<AttachmentRef[]>(seed?.attachments ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<"idle" | "saving" | "saved">("idle");
  const draftId = useRef(seed?.draftId ?? uuid());
  const dirty = useRef(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  // AI helpers (reply box only): they put a draft in the editor and never send
  const aiOn = mode === "reply" && !!threadId;
  const ai = useEmailAi(aiOn ? threadId : undefined);
  const [aiNote, setAiNote] = useState(false);

  useEffect(() => {
    if (autoFocus) bodyRef.current?.focus();
  }, [autoFocus]);

  const recipients = useMemo(() => parseRecipients(to), [to]);
  const ready = !!accountId && recipients.length > 0 && body.trim().length > 0;

  // Autosave: a moment after the last keystroke, only once something was typed.
  useEffect(() => {
    if (!dirty.current || !accountId) return;
    if (!body.trim() && !to.trim() && !subject.trim()) return;
    const t = setTimeout(async () => {
      setSaved("saving");
      try {
        await emailInboxApi.saveDraft(draftId.current, { email_account_id: accountId, thread_id: threadId ?? null, kind: mode, to, cc, bcc, subject, body });
        setSaved("saved");
      } catch {
        setSaved("idle");
      }
    }, 1200);
    return () => clearTimeout(t);
  }, [accountId, to, cc, bcc, subject, body, mode, threadId]);

  const touch = <T,>(set: (v: T) => void) => (v: T) => {
    dirty.current = true;
    setSaved("idle");
    set(v);
  };

  /** Puts an AI draft in the editor. What was typed before comes back with Undo. */
  const fillFromAi = (text: string) => {
    const previous = body;
    touch(setBody)(text);
    setAiNote(true);
    if (previous.trim() && previous !== text) toast("The AI draft replaced your text", { action: { label: "Undo", onClick: () => { touch(setBody)(previous); setAiNote(false); } } });
    // focus the box and show the draft from its first line (not scrolled to the end)
    requestAnimationFrame(() => {
      const el = bodyRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(0, 0);
      el.scrollTop = 0;
    });
  };

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSend({ mode, accountId, to, cc: replyAll && replyAllCc ? [cc, replyAllCc].filter(Boolean).join(", ") : cc, bcc, subject, body, draftId: draftId.current, replyAll, attachments });
    } catch (err) {
      setError(apiMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    if (dirty.current || seed?.draftId) await emailInboxApi.deleteDraft(draftId.current).catch(() => undefined);
    onDiscard();
  };

  const modKey = isMac() ? "⌘" : "Ctrl";
  return (
    <div className="space-y-3" onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); } }}>
      {(mode === "compose" || (mode === "forward" && sendable.length > 1)) && (
        <div className="grid grid-cols-[3.5rem_1fr] items-center gap-2">
          <Label className="text-xs text-muted-foreground">From</Label>
          <Select value={accountId} onValueChange={touch(setAccountId)}>
            <SelectTrigger className="h-9" aria-label="Send from"><SelectValue placeholder="Choose an account" /></SelectTrigger>
            <SelectContent>
              {sendable.map((a) => <SelectItem key={a.id} value={a.id}>{a.email_address}{a.shared ? " (shared)" : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid grid-cols-[3.5rem_1fr] items-center gap-2">
        <Label htmlFor={`to-${draftId.current}`} className="text-xs text-muted-foreground">To</Label>
        <div className="flex items-center gap-2">
          <Input id={`to-${draftId.current}`} value={to} onChange={(e) => touch(setTo)(e.target.value)} placeholder="name@company.com, another@company.com" className="h-9" autoComplete="off" />
          {!showCc && <Button type="button" variant="ghost" size="sm" className="h-8 shrink-0 text-xs" onClick={() => setShowCc(true)}>Cc Bcc</Button>}
        </div>
        {showCc && (
          <>
            <Label className="text-xs text-muted-foreground">Cc</Label>
            <Input value={cc} onChange={(e) => touch(setCc)(e.target.value)} className="h-9" aria-label="Cc" autoComplete="off" />
            <Label className="text-xs text-muted-foreground">Bcc</Label>
            <Input value={bcc} onChange={(e) => touch(setBcc)(e.target.value)} className="h-9" aria-label="Bcc" autoComplete="off" />
          </>
        )}
        {mode !== "reply" && (
          <>
            <Label className="text-xs text-muted-foreground">Subject</Label>
            <Input value={subject} onChange={(e) => touch(setSubject)(e.target.value)} className="h-9" aria-label="Subject" placeholder={mode === "forward" ? "Fwd: original subject" : ""} />
          </>
        )}
      </div>
      {aiOn && <EmailAiPanel ai={ai} onPick={fillFromAi} />}
      {aiNote && (
        <div className="flex items-center gap-1.5 rounded-md bg-primary/[0.07] px-2 py-1 text-xs text-primary" data-testid="email-ai-note">
          <SparklesIcon className="size-3 shrink-0" />Written by AI. Read it and edit it before you send.
          <button type="button" onClick={() => setAiNote(false)} className="ml-auto rounded p-0.5 hover:bg-primary/10" aria-label="Dismiss this note"><XIcon className="size-3" /></button>
        </div>
      )}
      <Textarea
        ref={bodyRef}
        value={body}
        onChange={(e) => touch(setBody)(e.target.value)}
        aria-label="Message"
        placeholder={mode === "forward" ? "Add a note. The original message is included below it." : "Write your message"}
        className={cn("resize-y", compact ? "min-h-24" : "min-h-48")}
      />
      {aiOn && <EmailAiButtons ai={ai} disabled={busy} onDraft={fillFromAi} />}
      <AttachFiles value={attachments} onChange={touch(setAttachments)} context="email" label="Attachments" />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={submit} disabled={!ready || busy} className="h-9">
          {busy ? <Loader2Icon className="mr-1.5 size-4 animate-spin" /> : <SendIcon className="mr-1.5 size-4" />}
          Send
          <span className="ml-2 hidden items-center gap-0.5 sm:inline-flex"><Kbd className="h-4 min-w-4 bg-primary-foreground/15 text-primary-foreground">{modKey}</Kbd><Kbd className="h-4 min-w-4 bg-primary-foreground/15 text-primary-foreground">↵</Kbd></span>
        </Button>
        {mode === "reply" && replyAllCc && (
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <input type="checkbox" checked={replyAll} onChange={(e) => setReplyAll(e.target.checked)} className="size-4 rounded border-input accent-primary" />
            Reply all
          </label>
        )}
        <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground" aria-live="polite">
          {saved === "saving" && "Saving draft"}
          {saved === "saved" && (<><CheckIcon className="size-3" /> Draft saved</>)}
        </span>
        <Button type="button" variant="ghost" size="sm" className="h-9 text-muted-foreground" onClick={discard}>
          <Trash2Icon className="mr-1.5 size-4" />
          Discard
        </Button>
      </div>
    </div>
  );
}

/** What the reply box starts with: the saved reply draft of this thread, or the sender of the last message. */
export function replySeed(draft: EmailDraft | undefined, defaults: { to: string }): ComposerSeed {
  if (draft) return { accountId: draft.email_account_id, to: addressesToText(draft.to), cc: addressesToText(draft.cc), bcc: addressesToText(draft.bcc), body: draft.body, draftId: draft.id };
  return { to: defaults.to };
}
