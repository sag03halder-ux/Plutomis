"use client";

import { useState } from "react";
import { format } from "date-fns";
import { MessageSquareIcon, PencilIcon, SmilePlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { MessageBody } from "@/components/messages/MessageBody";
import { parseTime, toEditable, toStored, type PickedMentions } from "@/components/messages/messages-model";
import { REACTION_EMOJIS, type CommsMessage } from "@/lib/api/comms-api";
import { cn } from "@/lib/utils";

export interface MemberLookup {
  myId: string | null;
  myRole: string | null;
  get: (id: string | null) => { name: string; avatar_url: string | null } | null;
  nameOf: (id: string | null) => string;
}

interface MessageItemProps {
  message: CommsMessage;
  showHeader: boolean;
  lookup: MemberLookup;
  editing: boolean;
  onStartEdit: (id: string) => void;
  onStopEdit: () => void;
  onSaveEdit: (id: string, body: string) => Promise<unknown>;
  onDelete: (id: string) => void;
  onReact: (id: string, emoji: string, on: boolean) => void;
  /** Omit for flat lists such as record comments and thread replies. */
  onOpenThread?: (message: CommsMessage) => void;
  highlight?: boolean;
}

export function MessageItem({ message, showHeader, lookup, editing, onStartEdit, onStopEdit, onSaveEdit, onDelete, onReact, onOpenThread, highlight }: MessageItemProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const author = lookup.get(message.author_user_id);
  const mine = !!lookup.myId && message.author_user_id === lookup.myId && message.author_kind === "user";
  const canDelete = !message.deleted && (mine || lookup.myRole === "owner" || lookup.myRole === "admin");
  const at = parseTime(message.created_at);

  if (message.deleted) {
    return (
      <div className="flex items-center gap-2 py-1 pl-10 text-xs italic text-muted-foreground">
        This message was deleted.
        {message.reply_count > 0 && onOpenThread && (
          <button type="button" className="not-italic text-primary hover:underline" onClick={() => onOpenThread(message)}>
            {message.reply_count} {message.reply_count === 1 ? "reply" : "replies"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      data-message-id={message.id}
      className={cn("group relative flex gap-3 rounded-md px-2 py-0.5 hover:bg-muted/50", showHeader && "mt-3", highlight && "bg-primary/5")}
    >
      <div className="w-7 shrink-0 pt-0.5">
        {showHeader ? (
          <MemberAvatar member={{ name: author?.name ?? (message.author_kind === "agent" ? "Agent" : "Member"), avatar_url: author?.avatar_url ?? null }} className="size-7" />
        ) : (
          <span className="invisible pt-1 text-[10px] text-muted-foreground group-hover:visible">{format(at, "HH:mm")}</span>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {showHeader && (
          <div className="flex items-baseline gap-2">
            <span className="text-sm font-semibold">{lookup.nameOf(message.author_user_id)}</span>
            <time className="text-xs text-muted-foreground" dateTime={at.toISOString()} title={format(at, "PPpp")}>
              {format(at, "p")}
            </time>
          </div>
        )}

        {editing ? (
          <EditBox
            initial={message.body_md ?? ""}
            lookup={lookup}
            onCancel={onStopEdit}
            onSave={async (body) => {
              await onSaveEdit(message.id, body);
              onStopEdit();
            }}
          />
        ) : (
          <MessageBody
            body={message.body_md ?? ""}
            nameOf={(id) => lookup.nameOf(id)}
            suffix={message.edited_at ? <span className="ml-1 text-[11px] text-muted-foreground">(edited)</span> : null}
          />
        )}

        {(message.reactions.length > 0 || (onOpenThread && message.reply_count > 0)) && !editing && (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {message.reactions.map((r) => (
              <Tooltip key={r.emoji}>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-pressed={r.reacted_by_me}
                    onClick={() => onReact(message.id, r.emoji, !r.reacted_by_me)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors",
                      r.reacted_by_me ? "border-primary/40 bg-primary/10 text-primary" : "bg-background hover:bg-muted",
                    )}
                  >
                    <span>{r.emoji}</span>
                    <span className="tabular-nums">{r.count}</span>
                  </button>
                </TooltipTrigger>
                <TooltipContent>{r.user_ids.map((id) => lookup.nameOf(id)).join(", ")}</TooltipContent>
              </Tooltip>
            ))}
            {onOpenThread && message.reply_count > 0 && (
              <button type="button" onClick={() => onOpenThread(message)} className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-primary hover:bg-primary/10">
                <MessageSquareIcon className="size-3" />
                {message.reply_count} {message.reply_count === 1 ? "reply" : "replies"}
              </button>
            )}
          </div>
        )}
      </div>

      {!editing && (
        <div className="absolute -top-3 right-2 hidden items-center gap-0.5 rounded-md border bg-background p-0.5 shadow-sm group-hover:flex group-focus-within:flex">
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" aria-label="Add reaction">
                <SmilePlusIcon />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="flex w-auto gap-1 p-1">
              {REACTION_EMOJIS.map((emoji) => {
                const on = message.reactions.find((r) => r.emoji === emoji)?.reacted_by_me ?? false;
                return (
                  <button key={emoji} type="button" onClick={() => onReact(message.id, emoji, !on)} className={cn("rounded p-1.5 text-base hover:bg-muted", on && "bg-primary/10")} aria-label={`React ${emoji}`}>
                    {emoji}
                  </button>
                );
              })}
            </PopoverContent>
          </Popover>
          {onOpenThread && (
            <Button variant="ghost" size="icon" className="size-7" aria-label="Reply in thread" onClick={() => onOpenThread(message)}>
              <MessageSquareIcon />
            </Button>
          )}
          {mine && (
            <Button variant="ghost" size="icon" className="size-7" aria-label="Edit message" onClick={() => onStartEdit(message.id)}>
              <PencilIcon />
            </Button>
          )}
          {canDelete && (
            <Button variant="ghost" size="icon" className="size-7 text-destructive hover:text-destructive" aria-label="Delete message" onClick={() => setConfirmDelete(true)}>
              <Trash2Icon />
            </Button>
          )}
        </div>
      )}

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this message?</AlertDialogTitle>
            <AlertDialogDescription>The text is removed for everyone. Replies stay in the thread.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => onDelete(message.id)}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** In-place editor: Enter saves, Escape cancels, Shift+Enter adds a line. */
function EditBox({ initial, lookup, onSave, onCancel }: { initial: string; lookup: MemberLookup; onSave: (body: string) => Promise<unknown>; onCancel: () => void }) {
  const start = toEditable(initial);
  const [text, setText] = useState(start.text);
  const [picked] = useState<PickedMentions>(start.picked);
  const [saving, setSaving] = useState(false);
  void lookup;
  const save = async () => {
    const body = toStored(text, picked);
    if (!body || saving) return;
    setSaving(true);
    try {
      await onSave(body);
    } catch {
      setSaving(false);
    }
  };
  return (
    <div className="mt-1 space-y-1.5">
      <Textarea
        autoFocus
        value={text}
        rows={2}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") onCancel();
          else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
        className="min-h-0 text-sm"
        aria-label="Edit message"
      />
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => void save()} disabled={saving || text.trim() === ""}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
        <span className="text-[11px] text-muted-foreground">Enter to save, Esc to cancel</span>
      </div>
    </div>
  );
}
