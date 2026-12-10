"use client";

import { forwardRef, useCallback, useImperativeHandle, useRef, useState } from "react";
import { serializeRef } from "@plutomis/shared-constants";
import { MentionList, type MentionListHandle } from "@/components/members/MentionList";
import { Textarea } from "@/components/ui/textarea";
import type { WorkspaceMember } from "@/lib/api/workspace-members-api";
import { cn } from "@/lib/utils";

interface MentionTextareaProps {
  value: string;
  onChange: (value: string) => void;
  /** Cmd or Ctrl + Enter. */
  onSubmit?: () => void;
  /** Escape while no mention list is open. */
  onCancel?: () => void;
  placeholder?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  rows?: number;
  maxLength?: number;
  className?: string;
  "aria-label"?: string;
}

export interface MentionTextareaHandle {
  focus: () => void;
}

/** True while a mention list is open on the event target. Dialogs use it to keep Escape from closing them. */
export const mentionListOpen = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.dataset.mentionOpen === "true";

/** "@" followed by name characters, right before the caret and at a word start. */
const TRIGGER = /(^|\s)@([\p{L}\p{N}_.'-]*)$/u;

/**
 * A plain textarea with @mentions. Typing "@" opens the member list (MentionList); picking a member
 * writes the reference `[Name](gp:user/<id>)` into the text. This is the markdown-ish fallback for
 * a rich editor: the stored text is the same grammar either way.
 */
export const MentionTextarea = forwardRef<MentionTextareaHandle, MentionTextareaProps>(function MentionTextarea(
  { value, onChange, onSubmit, onCancel, placeholder, disabled, autoFocus, rows = 4, maxLength, className, ...rest },
  ref,
) {
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<MentionListHandle>(null);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);

  useImperativeHandle(ref, () => ({ focus: () => areaRef.current?.focus() }), []);

  const detect = useCallback((text: string, caret: number) => {
    const m = TRIGGER.exec(text.slice(0, caret));
    setMention(m ? { query: m[2]!, start: caret - m[2]!.length - 1 } : null);
  }, []);

  const pick = useCallback(
    (member: WorkspaceMember) => {
      const el = areaRef.current;
      if (!el || !mention) return;
      const caret = el.selectionStart ?? value.length;
      let ref: string;
      try {
        ref = serializeRef({ type: "user", id: member.user_id, label: member.name });
      } catch {
        setMention(null);
        return;
      }
      const next = `${value.slice(0, mention.start)}${ref} ${value.slice(caret)}`;
      const pos = mention.start + ref.length + 1;
      onChange(next);
      setMention(null);
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(pos, pos);
      });
    },
    [mention, onChange, value],
  );

  return (
    <div className="relative">
      <Textarea
        ref={areaRef}
        value={value}
        rows={rows}
        maxLength={maxLength}
        disabled={disabled}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-label={rest["aria-label"]}
        data-mention-open={mention ? "true" : undefined}
        className={cn("resize-y", className)}
        onChange={(e) => {
          onChange(e.target.value);
          detect(e.target.value, e.target.selectionStart ?? e.target.value.length);
        }}
        onClick={(e) => detect(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)}
        onBlur={() => setMention(null)}
        onKeyDown={(e) => {
          if (mention) {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setMention(null);
              return;
            }
            if (listRef.current?.onKeyDown(e.nativeEvent)) {
              e.preventDefault();
              return;
            }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit) {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (onCancel) onCancel();
            else e.currentTarget.blur();
          }
        }}
      />
      {mention && (
        <div className="absolute left-0 top-full z-50 mt-1">
          <MentionList ref={listRef} query={mention.query} onSelect={pick} />
        </div>
      )}
    </div>
  );
});
