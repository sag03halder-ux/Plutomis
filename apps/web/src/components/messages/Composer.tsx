"use client";

import { useCallback, useEffect, useImperativeHandle, useRef, useState, forwardRef } from "react";
import { SendIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { MentionList, type MentionListHandle } from "@/components/members/MentionList";
import { toStored, type PickedMentions } from "@/components/messages/messages-model";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { cn } from "@/lib/utils";

export interface ComposerHandle {
  focus: () => void;
}

interface ComposerProps {
  placeholder: string;
  /** Resolves when the message is saved; the composer clears itself then and keeps the text if it rejects. */
  onSend: (bodyMd: string) => Promise<unknown>;
  /** Up arrow in an empty composer: edit my last message. */
  onEditLast?: () => void;
  autoFocus?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  compact?: boolean;
}

/** The text after the "@" that the caret is in, and where that "@" is; null when the caret is not in a mention. */
function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret);
  const m = /(^|\s)@([^\s@]{0,30})$/.exec(before);
  return m ? { start: caret - m[2]!.length - 1, query: m[2]! } : null;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { placeholder, onSend, onEditLast, autoFocus, disabled, disabledReason, className, compact },
  ref,
) {
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<PickedMentions>(new Map());
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const list = useRef<MentionListHandle>(null);

  useImperativeHandle(ref, () => ({ focus: () => area.current?.focus() }), []);
  // grow with the text up to the max-h class, then scroll
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    if (autoFocus) area.current?.focus();
  }, [autoFocus]);

  const refreshMention = useCallback((value: string, caret: number) => setMention(mentionAt(value, caret)), []);

  const pick = (member: WorkspaceMember) => {
    if (!mention) return;
    const caret = area.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, mention.start)}@${member.name} ${text.slice(caret)}`;
    setText(next);
    setPicked((p) => new Map(p).set(member.name, member.user_id));
    setMention(null);
    const pos = mention.start + member.name.length + 2;
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(pos, pos);
    });
  };

  const send = async () => {
    const body = toStored(text, picked);
    if (!body || sending || disabled) return;
    setSending(true);
    try {
      await onSend(body);
      setText("");
      setPicked(new Map());
      setMention(null);
    } catch {
      // the caller shows the error; keep the text
    } finally {
      setSending(false);
      requestAnimationFrame(() => area.current?.focus());
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && list.current?.onKeyDown(e.nativeEvent)) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && mention) {
      setMention(null);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
      return;
    }
    if (e.key === "ArrowUp" && text === "" && onEditLast) {
      e.preventDefault();
      onEditLast();
    }
  };

  return (
    <div className={cn("relative", className)}>
      {mention && (
        <div className="absolute bottom-full left-0 z-20 mb-1">
          <MentionList ref={list} query={mention.query} onSelect={pick} />
        </div>
      )}
      <div className="flex items-end gap-2 rounded-lg border bg-background p-2 focus-within:ring-1 focus-within:ring-ring">
        <Textarea
          ref={area}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={disabled ? disabledReason ?? placeholder : placeholder}
          aria-label={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            refreshMention(e.target.value, e.target.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => {
            if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) refreshMention(e.currentTarget.value, e.currentTarget.selectionStart);
          }}
          onClick={(e) => refreshMention(e.currentTarget.value, e.currentTarget.selectionStart)}
          onBlur={() => setMention(null)}
          className={cn("min-h-0 resize-none border-0 bg-transparent p-1 text-sm shadow-none focus-visible:ring-0", compact ? "max-h-28" : "max-h-40")}
        />
        <Button type="button" size="icon" className="size-8 shrink-0" disabled={disabled || sending || text.trim() === ""} onClick={() => void send()}>
          <SendIcon />
          <span className="sr-only">Send</span>
        </Button>
      </div>
      {!compact && (
        <p className="mt-1 px-1 text-[11px] text-muted-foreground">Enter to send, Shift+Enter for a new line, @ to mention a teammate.</p>
      )}
    </div>
  );
});
