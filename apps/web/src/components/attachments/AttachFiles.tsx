"use client";

/**
 * "Attach files" for a message a person writes: a campaign follow-up (LinkedIn or email), a message template, the inbox composer.
 *
 * Files go to the workspace Files once (the same upload the Files page uses) and a message only keeps a reference to them; the bytes are read from storage when
 * the message is sent. The pitch deck can be attached as "Pitch deck (current)": it is whatever deck is current at send time.
 *
 * A connection note and an InMail cannot carry a file, so there the control only explains that (and offers to remove files that are already listed).
 * Email gets a short deliverability note. Nothing here sends anything.
 */
import { useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { FileText, FolderOpen, Loader2, Paperclip, Presentation, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InlineNotice } from "@/components/campaigns/flow/FlowParts";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { filesApi, uploadFile, type WorkspaceFile } from "@/lib/api/files-api";
import { messageAttachmentsApi } from "@/lib/api/message-attachments-api";
import {
  CONNECTION_NOTE_NOTICE,
  DEFAULT_LIMITS,
  DECK_TOO_BIG_FOR_EMAIL,
  DELIVERABILITY_NOTE,
  INMAIL_NOTICE,
  channelOf,
  deckTooBigForEmail,
  formatBytes,
  limitsLine,
  refKey,
  refuseAddition,
  refuseDeck,
  type AttachmentContext,
  type AttachmentRef,
} from "@/lib/message-attachments";

interface Props {
  value: AttachmentRef[];
  onChange: (next: AttachmentRef[]) => void;
  context: AttachmentContext;
  disabled?: boolean;
  /** The heading above the list. */
  label?: string;
  /** Email only: show the deliverability note. On by default. */
  deliverabilityNote?: boolean;
}

export function useAttachmentConfig() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: ["message-attachments", "config", workspaceId], enabled: !!workspaceId, staleTime: 60_000, retry: 0, queryFn: ({ signal }) => messageAttachmentsApi.config(signal) });
}

const iconFor = (r: AttachmentRef) => (r.kind === "pitch_deck" || /presentation|powerpoint/.test(r.mime ?? "") ? Presentation : FileText);

export function AttachFiles({ value, onChange, context, disabled, label = "Attachments", deliverabilityNote = true }: Props) {
  const { workspaceId } = useWorkspace();
  const config = useAttachmentConfig();
  const limits = config.data?.limits ?? DEFAULT_LIMITS;
  const deck = config.data?.pitch_deck;
  const channel = channelOf(context);
  const input = useRef<HTMLInputElement>(null);
  const noteId = useId();
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const files = useQuery({
    queryKey: ["message-attachments", "files", workspaceId],
    enabled: menuOpen && !!workspaceId,
    staleTime: 10_000,
    queryFn: ({ signal }) => filesApi.list({ sort: "created", dir: "desc", limit: 60 }, signal),
  });

  const remove = (key: string) => onChange(value.filter((r) => refKey(r) !== key));

  // A connection note and an InMail: the reason, and a way out for files that are already there.
  if (!channel) {
    const notice = context === "connection_note" ? CONNECTION_NOTE_NOTICE : INMAIL_NOTICE;
    return (
      <div className="space-y-2" data-testid="attach-files">
        <InlineNotice tone={value.length > 0 ? "warning" : "info"} role={value.length > 0 ? "alert" : undefined}>
          {notice}
          {value.length > 0 && <> The {value.length === 1 ? "file" : `${value.length} files`} listed below will not be sent.</>}
        </InlineNotice>
        {value.length > 0 && <AttachmentRows value={value} onRemove={remove} disabled={disabled} />}
      </div>
    );
  }

  const add = (next: AttachmentRef) => {
    setError(null);
    onChange([...value, next]);
  };

  const onPick = async (picked: FileList | null) => {
    if (!picked || picked.length === 0) return;
    setError(null);
    let current = value;
    for (const file of Array.from(picked)) {
      const refusal = refuseAddition(current, { name: file.name, size: file.size }, channel, limits);
      if (refusal) {
        setError(refusal);
        break;
      }
      setUploading(file.name);
      try {
        const stored = await uploadFile(file);
        current = [...current, { kind: "file", file_id: stored.id, name: stored.name, mime: stored.mime, size_bytes: stored.size_bytes }];
        onChange(current);
      } catch (err) {
        setError(`${file.name} was not uploaded. ${err instanceof Error ? err.message : "Try again."}`);
        break;
      } finally {
        setUploading(null);
      }
    }
    if (input.current) input.current.value = "";
  };

  const chooseExisting = (f: WorkspaceFile) => {
    const ref: AttachmentRef = { kind: "file", file_id: f.id, name: f.name, mime: f.mime, size_bytes: f.size_bytes };
    const refusal = refuseAddition(value, { name: f.name, size: f.size_bytes }, channel, limits);
    if (refusal) setError(refusal);
    else add(ref);
  };

  const attachDeck = () => {
    if (!deck || !deck.available) return;
    const refusal = refuseDeck(value, deck.size_bytes, channel, limits);
    if (refusal) setError(refusal);
    else add({ kind: "pitch_deck", name: deck.name, mime: deck.mime, size_bytes: deck.size_bytes });
  };

  const full = value.length >= limits.max_files;
  const deckTooBig = !!deck?.available && !!channel && deckTooBigForEmail(deck.size_bytes, channel, limits);
  const attached = new Set(value.filter((r) => r.kind === "file").map((r) => r.file_id));
  const usable = (files.data?.files ?? []).filter((f) => limits.extensions.includes((/\.([A-Za-z0-9]+)$/.exec(f.name)?.[1] ?? "").toLowerCase()));

  return (
    <div className="space-y-2.5" data-testid="attach-files">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground" id={`${noteId}-label`}>
          {label}
          {value.length > 0 && <span className="ml-1 font-normal">({value.length} of {limits.max_files})</span>}
        </p>
        {!disabled && (
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={input}
              type="file"
              multiple
              className="hidden"
              accept={limits.extensions.map((e) => `.${e}`).join(",")}
              onChange={(e) => void onPick(e.target.files)}
              aria-label="Choose files to attach"
              data-testid="attach-input"
            />
            <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 sm:h-8" onClick={() => input.current?.click()} disabled={full || !!uploading}>
              {uploading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Paperclip className="size-4" aria-hidden />}
              {uploading ? "Uploading" : "Upload file"}
            </Button>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 sm:h-8" disabled={full || !!uploading}>
                  <FolderOpen className="size-4" aria-hidden /> From Files
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-72 w-72 overflow-y-auto">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Files already in your workspace</DropdownMenuLabel>
                {files.isLoading && <p className="px-2 py-1.5 text-sm text-muted-foreground">Loading</p>}
                {files.isError && <p className="px-2 py-1.5 text-sm text-muted-foreground">Could not load your files.</p>}
                {files.isSuccess && usable.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No PDF, Office or image files yet. Upload one instead.</p>}
                {usable.map((f) => (
                  <DropdownMenuItem key={f.id} disabled={attached.has(f.id)} onSelect={() => chooseExisting(f)} className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate">{f.name}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(f.size_bytes)}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {deck?.available && (
              <Button type="button" variant="outline" size="sm" className="h-9 gap-1.5 sm:h-8" onClick={attachDeck} disabled={full || deckTooBig || value.some((r) => r.kind === "pitch_deck")}>
                <Presentation className="size-4" aria-hidden /> Pitch deck (current)
              </Button>
            )}
          </div>
        )}
      </div>

      <p className="text-xs text-muted-foreground">{limitsLine(context, limits)}</p>

      {error && (
        <InlineNotice tone="danger" role="alert">
          <div className="flex items-start justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)} className="rounded p-1 hover:bg-background/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label="Dismiss this message">
              <X className="size-4" aria-hidden />
            </button>
          </div>
        </InlineNotice>
      )}

      <AttachmentRows value={value} onRemove={remove} disabled={disabled} />

      {deckTooBig && <p className="text-xs text-muted-foreground" data-testid="deck-too-big">{DECK_TOO_BIG_FOR_EMAIL}</p>}
      {context === "email" && deliverabilityNote && <p className="text-xs text-muted-foreground" data-testid="deliverability-note">{DELIVERABILITY_NOTE}</p>}
      {context === "linkedin_message" && value.length > 0 && (
        <p className="text-xs text-muted-foreground">Files go with follow-up messages in a chat. A connection request cannot carry a file.</p>
      )}
    </div>
  );
}

function AttachmentRows({ value, onRemove, disabled }: { value: AttachmentRef[]; onRemove: (key: string) => void; disabled?: boolean }) {
  if (value.length === 0) return null;
  return (
    <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2" aria-label="Attached files">
      {value.map((r) => {
        const Icon = iconFor(r);
        const name = r.kind === "pitch_deck" ? "Pitch deck (current)" : r.name || "File";
        return (
          <li key={refKey(r)} data-attachment-chip className="flex min-w-0 items-center gap-3 rounded-lg border bg-background p-2.5">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <Icon className="size-4" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{name}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {r.kind === "pitch_deck" ? `Sends the deck that is current when the message goes out${r.name ? ` (now ${r.name})` : ""}` : formatBytes(Number(r.size_bytes) || 0)}
              </span>
            </span>
            {!disabled && (
              <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 text-muted-foreground hover:text-danger-fg" onClick={() => onRemove(refKey(r))} aria-label={`Remove attachment ${name}`}>
                <X className="size-4" aria-hidden />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
