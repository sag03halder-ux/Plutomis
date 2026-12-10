"use client";

/**
 * The message box of the unified inbox (LinkedIn chats). The guardrails of the design doc (section 13) live here:
 *  - a message leaves ONLY through the Send button or Cmd/Ctrl+Enter pressed inside this focused box with text in it;
 *  - Suggest, snippets, Offer times and "Approve and send" on a bot draft only put text in the box, never send it;
 *  - the "Sending as" line always says which account the message goes through.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, CalendarClockIcon, Loader2Icon, SendHorizontalIcon, SparklesIcon, XIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Kbd } from "@/components/ui/kbd";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useMeetingTypes } from "@/hooks/useBooking";
import { apiMessage } from "@/hooks/useInbox";
import { bookingApi, type Slot } from "@/lib/api/booking-api";
import type { Suggestion } from "@/lib/api/inbox-api";
import { templatesApi } from "@/lib/api/templates-api";
import { describeSuggestError } from "@/lib/inbox-ui";
import { isMac } from "@/lib/shortcuts";
import { AttachFiles } from "@/components/attachments/AttachFiles";
import type { AttachmentRef } from "@/lib/message-attachments";
import { cn } from "@/lib/utils";

export interface ComposerHandle {
  focus: () => void;
  /** replaces the text (a suggestion, a bot draft). Never sends. */
  setText: (text: string, source?: string | null) => void;
}

interface Props {
  value: string;
  onChange: (v: string) => void;
  /** called with the trimmed text (and the attached files), only from the Send button or Cmd/Ctrl+Enter in this box */
  onSend: (text: string, attachments: AttachmentRef[]) => void;
  /** files attached to the reply (references to workspace Files, or the current pitch deck). Omit `onAttachments` to hide the control (a bot draft has none). */
  attachments?: AttachmentRef[];
  onAttachments?: (next: AttachmentRef[]) => void;
  sending: boolean;
  sendingAs: string | null;
  disabled?: boolean;
  disabledReason?: string;
  leadId: string | null;
  /** "Suggest" asks for three drafts; they come back as chips. Omit to hide the button. A rejection is shown in the box, never swallowed. */
  onSuggest?: () => Promise<Suggestion[] | undefined>;
  /** set when the text started from a bot draft, shown as a small note */
  draftNote?: string | null;
  onClearDraftNote?: () => void;
  placeholder?: string;
  autoFocus?: boolean;
}

/** What Cmd/Ctrl+Enter does in the box: send only when the person typed or reviewed something and nothing is already sending. */
export function shouldSendOnChord(e: { key: string; metaKey: boolean; ctrlKey: boolean }, text: string, sending: boolean, disabled?: boolean): boolean {
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !!text.trim() && !sending && !disabled;
}

const SNIPPET_RE = /(^|\s)@([\w-]{0,30})$/;

/** The `@word` the caret is at the end of, or null. */
export function snippetQuery(textBeforeCaret: string): string | null {
  const m = SNIPPET_RE.exec(textBeforeCaret);
  return m ? m[2]! : null;
}

function OfferTimes({ leadId, onInsert }: { leadId: string | null; onInsert: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const types = useMeetingTypes();
  const active = (types.data ?? []).filter((t) => t.is_active);
  const [typeId, setTypeId] = useState<string>("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [working, setWorking] = useState(false);
  const meetingTypeId = typeId || active[0]?.id || "";
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const slots = useQuery({
    queryKey: ["inbox", "offer-times", meetingTypeId, tz],
    enabled: open && !!meetingTypeId,
    queryFn: ({ signal }) => {
      const from = new Date();
      const to = new Date(Date.now() + 10 * 86_400_000);
      return bookingApi.slots({ meeting_type_id: meetingTypeId, from: from.toISOString(), to: to.toISOString(), attendee_timezone: tz, limit: 12 }, signal);
    },
    staleTime: 30_000,
  });
  const data = slots.data;
  const list: Slot[] = data && data.mode === "slots" ? data.slots : [];
  const label = (s: Slot) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(s.starts_at));

  const insert = async () => {
    setWorking(true);
    try {
      const picked = list.filter((s) => chosen.has(s.starts_at));
      let link = "";
      if (data?.mode === "link_only") link = data.url;
      else if (leadId && meetingTypeId) {
        const res = await bookingApi.createLink({ meeting_type_id: meetingTypeId, lead_id: leadId });
        link = `${window.location.origin}${res.link.path}`;
      }
      const lines: string[] = [];
      if (picked.length) {
        lines.push(`I have these times free (${tz.replace(/_/g, " ")}):`);
        for (const s of picked) lines.push(`- ${label(s)}`);
      }
      if (link) lines.push(picked.length ? `Or pick any other time here: ${link}` : `You can pick a time that suits you here: ${link}`);
      if (lines.length === 0) { toast.error("Pick at least one time"); return; }
      onInsert(lines.join("\n"));
      setOpen(false);
      setChosen(new Set());
    } catch (err) {
      toast.error("Could not make a booking link", { description: apiMessage(err) });
    } finally {
      setWorking(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground"><CalendarClockIcon className="size-4" />Offer times</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2.5 p-3">
        <div className="text-sm font-medium">Offer times</div>
        {types.isLoading ? (
          <p className="text-xs text-muted-foreground">Loading your meeting types</p>
        ) : active.length === 0 ? (
          <p className="text-xs text-muted-foreground">There is no active meeting type yet. Create one under Calendar, then come back.</p>
        ) : (
          <>
            {active.length > 1 && (
              <select aria-label="Meeting type" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={meetingTypeId} onChange={(e) => { setTypeId(e.target.value); setChosen(new Set()); }}>
                {active.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.duration_min} min)</option>)}
              </select>
            )}
            {slots.isLoading && <p className="text-xs text-muted-foreground">Looking at your calendar</p>}
            {slots.isError && <p className="text-xs text-destructive">Could not read your availability: {apiMessage(slots.error)}</p>}
            {data?.mode === "link_only" && <p className="text-xs text-muted-foreground">This meeting type uses your own booking page, so the message gets its link.</p>}
            {data?.mode === "slots" && data.provider_degraded && <p className="text-xs text-warning-fg">Your calendar connection is degraded, so these times may miss a busy block.</p>}
            {data?.mode === "slots" && list.length === 0 && <p className="text-xs text-muted-foreground">No free times in the next 10 days.</p>}
            {list.length > 0 && (
              <ul className="max-h-52 space-y-1 overflow-y-auto pr-1">
                {list.map((s) => (
                  <li key={s.starts_at}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-accent">
                      <Checkbox
                        checked={chosen.has(s.starts_at)}
                        onCheckedChange={(v) => setChosen((c) => { const n = new Set(c); if (v) n.add(s.starts_at); else n.delete(s.starts_at); return n; })}
                      />
                      {label(s)}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-muted-foreground">Adds the text and a booking link. Nothing is sent.</span>
              <Button type="button" size="sm" disabled={working || (!chosen.size && data?.mode !== "link_only")} onClick={insert}>
                {working && <Loader2Icon className="mr-1.5 size-3.5 animate-spin" />}Insert
              </Button>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

export const InboxComposer = forwardRef<ComposerHandle, Props>(function InboxComposer(
  { value, onChange, onSend, attachments = [], onAttachments, sending, sendingAs, disabled, disabledReason, leadId, onSuggest, draftNote, onClearDraftNote, placeholder, autoFocus },
  ref,
) {
  const { workspaceId } = useWorkspace();
  const area = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [snipIndex, setSnipIndex] = useState(0);
  const [suggestions, setSuggestions] = useState<Suggestion[] | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<{ message: string; needsAccount: boolean } | null>(null);

  useImperativeHandle(ref, () => ({
    focus: () => { area.current?.focus(); const l = area.current?.value.length ?? 0; area.current?.setSelectionRange(l, l); },
    setText: (t) => { onChange(t); requestAnimationFrame(() => { area.current?.focus(); area.current?.setSelectionRange(t.length, t.length); }); },
  }), [onChange]);

  useEffect(() => { if (autoFocus) area.current?.focus(); }, [autoFocus]);
  // auto grow, up to a limit
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);
  useEffect(() => { setSuggestions(null); setSuggestNote(null); }, [leadId]);

  const q = snippetQuery(value.slice(0, caret));
  const snippets = useQuery({
    queryKey: ["inbox", workspaceId, "snippets"],
    queryFn: async () => ((await templatesApi.list(workspaceId!)).data ?? []).filter((t) => (t.message ?? "").trim()),
    enabled: !!workspaceId && q !== null,
    staleTime: 5 * 60_000,
  });
  const matches = useMemo(() => {
    if (q === null) return [];
    const needle = q.toLowerCase();
    return (snippets.data ?? []).filter((t) => !needle || (t.name ?? "").toLowerCase().includes(needle)).slice(0, 6);
  }, [q, snippets.data]);
  useEffect(() => setSnipIndex(0), [q]);

  const insertSnippet = (body: string) => {
    const before = value.slice(0, caret).replace(SNIPPET_RE, (_m, lead) => lead);
    const after = value.slice(caret);
    onChange(`${before}${body}${after}`);
    requestAnimationFrame(() => { const pos = before.length + body.length; area.current?.focus(); area.current?.setSelectionRange(pos, pos); setCaret(pos); });
  };

  const send = useCallback(() => { const t = value.trim(); if (t) onSend(t, attachments); }, [onSend, value, attachments]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (q !== null && matches.length > 0) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSnipIndex((i) => (i + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSnipIndex((i) => (i - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) { e.preventDefault(); insertSnippet(matches[snipIndex]!.message); return; }
      if (e.key === "Tab") { e.preventDefault(); insertSnippet(matches[snipIndex]!.message); return; }
    }
    if (shouldSendOnChord(e, value, sending, disabled)) { e.preventDefault(); send(); }
  };

  const suggest = async () => {
    if (!onSuggest) return;
    setSuggesting(true);
    setSuggestNote(null);
    try {
      const list = (await onSuggest()) ?? null;
      setSuggestions(list);
      if (!list || list.length === 0) setSuggestNote({ message: "No reply ideas came back this time. Try again, or write your own.", needsAccount: false });
    } catch (err) {
      setSuggestions(null);
      setSuggestNote(describeSuggestError(err));
    } finally { setSuggesting(false); }
  };

  const mod = isMac() ? "Cmd" : "Ctrl";
  return (
    <div className="shrink-0 border-t bg-card px-3 pb-3 pt-2.5" data-tour="inbox-composer">
      {suggestions && suggestions.length > 0 && (
        <div className="mb-2 space-y-1.5" aria-label="Suggested replies">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <SparklesIcon className="size-3 text-primary" />AI drafts, not sent. Pick one to edit.
            <button type="button" onClick={() => setSuggestions(null)} className="ml-auto rounded p-0.5 hover:bg-accent" aria-label="Hide suggestions"><XIcon className="size-3" /></button>
          </div>
          <div className="grid gap-1.5 sm:grid-cols-3">
            {suggestions.map((s) => (
              <button key={s.id} type="button" onClick={() => { onChange(s.text); setSuggestions(null); requestAnimationFrame(() => area.current?.focus()); }} className="rounded-lg border bg-background p-2 text-left text-xs leading-snug transition-colors hover:border-primary/40 hover:bg-primary/[0.04] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                <span className="mb-0.5 block text-[10.5px] font-semibold uppercase tracking-wide text-primary">{s.label}</span>
                <span className="line-clamp-4 text-foreground/90">{s.text}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {suggestNote && (
        <div role="alert" className="mb-2 flex items-start gap-1.5 rounded-md border bg-warning-bg px-2.5 py-1.5 text-xs text-warning-fg">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 flex-1">{suggestNote.message}</span>
          {suggestNote.needsAccount && <Link to="/accounts" className="shrink-0 font-semibold underline underline-offset-2">Open Accounts</Link>}
          <button type="button" onClick={() => setSuggestNote(null)} className="shrink-0 rounded p-0.5 hover:bg-black/5" aria-label="Dismiss"><XIcon className="size-3" /></button>
        </div>
      )}
      {draftNote && (
        <div className="mb-1.5 flex items-center gap-1.5 rounded-md bg-primary/[0.07] px-2 py-1 text-xs text-primary">
          <SparklesIcon className="size-3" />{draftNote}
          <button type="button" onClick={onClearDraftNote} className="ml-auto rounded p-0.5 hover:bg-primary/10" aria-label="Detach from the draft"><XIcon className="size-3" /></button>
        </div>
      )}
      <div className={cn("relative rounded-lg border bg-background transition-shadow focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/15", disabled && "opacity-70")}>
        {q !== null && matches.length > 0 && (
          <ul role="listbox" aria-label="Snippets" className="absolute bottom-full left-0 z-20 mb-1 w-72 overflow-hidden rounded-lg border bg-popover p-1 shadow-lg">
            <li className="px-2 py-1 text-[11px] font-medium text-muted-foreground">Snippets from your Message library</li>
            {matches.map((t, i) => (
              <li key={t.id} role="option" aria-selected={i === snipIndex}>
                <button type="button" onMouseDown={(e) => { e.preventDefault(); insertSnippet(t.message); }} className={cn("block w-full rounded px-2 py-1.5 text-left", i === snipIndex && "bg-accent")}>
                  <span className="block truncate text-sm font-medium">{t.name || "Untitled"}</span>
                  <span className="block truncate text-xs text-muted-foreground">{t.message}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Textarea
          ref={area}
          value={value}
          rows={2}
          disabled={disabled}
          aria-label="Message"
          placeholder={disabled ? disabledReason : (placeholder ?? "Write a message. Type @ for a snippet.")}
          onChange={(e) => { onChange(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          className="max-h-56 min-h-[3.25rem] resize-none border-0 bg-transparent px-3 py-2.5 text-sm shadow-none focus-visible:ring-0"
        />
        <div className="flex items-center gap-1 px-1.5 pb-1.5">
          {onSuggest && (
            <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground" onClick={suggest} disabled={disabled || suggesting}>
              {suggesting ? <Loader2Icon className="size-4 animate-spin" /> : <SparklesIcon className="size-4" />}Suggest
            </Button>
          )}
          <OfferTimes leadId={leadId} onInsert={(t) => onChange(value ? `${value.replace(/\s+$/, "")}\n\n${t}` : t)} />
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" className="h-8 gap-1.5" title={`Send (${mod}+Enter)`} disabled={disabled || sending || !value.trim()} onClick={send}>
              {sending ? <Loader2Icon className="size-4 animate-spin" /> : <SendHorizontalIcon className="size-4" />}Send
            </Button>
          </div>
        </div>
      </div>
      {onAttachments && (
        <div className="mt-2">
          <AttachFiles value={attachments} onChange={onAttachments} context="linkedin_message" disabled={disabled} label="Attach files" />
        </div>
      )}
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 px-0.5 text-[11px] text-muted-foreground">
        {sendingAs && <span>Sending as <span className="font-medium text-foreground/80">{sendingAs}</span></span>}
        <span className="ml-auto flex items-center gap-1"><Kbd className="h-4 min-w-4 text-[10px]">{mod}</Kbd><Kbd className="h-4 min-w-4 text-[10px]">Enter</Kbd>to send</span>
      </p>
    </div>
  );
});
