"use client";

import { safeLinkedInUrl } from "@/lib/safe-link";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { ArchiveIcon, ArrowLeftIcon, BotIcon, CalendarCheckIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, InfoIcon, Linkedin, MailIcon, MailOpenIcon, MoreHorizontalIcon, PanelRightIcon, SparklesIcon, UserRoundIcon, VideoIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { PersonAvatar } from "@/components/ds/PersonAvatar";
import { SnoozeMenuButton } from "@/components/inbox/hub/RowMenus";
import type { DraftView } from "@/lib/api/bot-api";
import type { AiSummary, InboxItem } from "@/lib/api/inbox-api";
import { groupByDay, relativeTime, type ThreadMessage } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

// ------------------------------------------------------------------------------------------------------------------ header

export interface HeaderActions {
  onBack?: () => void;
  onArchive: () => void;
  onSnooze: (at: Date | null) => void;
  onAssign: (userId: string | null) => void;
  onToggleRead: () => void;
  onToggleContext?: () => void;
  contextOpen?: boolean;
  profileUrl?: string | null;
  canWrite: boolean;
}

export function ThreadHeader({ item, actions, sendingAs }: { item: InboxItem; actions: HeaderActions; sendingAs: string | null }) {
  const a = actions;
  const sub = [item.lead.headline, item.lead.company && !item.lead.headline?.includes(item.lead.company) ? item.lead.company : null].filter(Boolean).join(" at ");
  return (
    <header className="flex shrink-0 items-center gap-2 border-b bg-card px-3 py-2.5">
      {a.onBack && (
        <Button type="button" variant="ghost" size="icon" className="size-9 shrink-0 md:hidden" onClick={a.onBack} aria-label="Back to the list"><ArrowLeftIcon className="size-4" /></Button>
      )}
      <button type="button" onClick={a.onToggleContext} className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden rounded-md text-left outline-none focus-visible:ring-1 focus-visible:ring-ring" title="Show details (I)">
        <PersonAvatar name={item.lead.name} src={item.lead.avatar_url} className="size-9" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate text-sm font-semibold">{item.lead.name}</span>
            <span className="hidden shrink-0 items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10.5px] font-medium text-muted-foreground sm:inline-flex">
              {item.channel === "email" ? <MailIcon className="size-2.5" /> : <Linkedin className="size-2.5" />}
              {item.channel === "email" ? "Email" : "LinkedIn"}
            </span>
          </span>
          <span className="block truncate text-xs text-muted-foreground">{sub || item.subject || ""}{sendingAs ? `${sub || item.subject ? " · " : ""}via ${sendingAs}` : ""}</span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-0.5" role="toolbar" aria-label="Conversation actions">
        {a.canWrite && (
          <>
            <Tooltip>
              <TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-8" onClick={a.onArchive} aria-label={item.archived ? "Move out of Done" : "Archive"}><ArchiveIcon className="size-4" /></Button></TooltipTrigger>
              <TooltipContent>{item.archived ? "Move out of Done" : "Archive (E)"}</TooltipContent>
            </Tooltip>
            <SnoozeMenuButton compact onSnooze={a.onSnooze} snoozed={!!item.snoozed_until} />
          </>
        )}
        <MoreMenu item={item} actions={a} />
      </div>
      {a.onToggleContext && (
        <Tooltip>
          <TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className={cn("size-8", a.contextOpen && "bg-accent")} onClick={a.onToggleContext} aria-label="Toggle details" aria-pressed={a.contextOpen}><PanelRightIcon className="size-4" /></Button></TooltipTrigger>
          <TooltipContent>Details (I)</TooltipContent>
        </Tooltip>
      )}
    </header>
  );
}

/** Everything that is not worth a button of its own: read state, assignment, the LinkedIn profile. */
function MoreMenu({ item, actions: a }: { item: InboxItem; actions: HeaderActions }) {
  const members = useWorkspaceMembers();
  const list = members.data ?? [];
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-8" aria-label="More actions"><MoreHorizontalIcon className="size-4" /></Button></DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>More</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-60">
        {a.canWrite && (
          <DropdownMenuItem onSelect={a.onToggleRead} className="gap-2">{item.unread ? <MailOpenIcon className="size-4" /> : <MailIcon className="size-4" />}{item.unread ? "Mark read" : "Mark unread"}<span className="ml-auto text-xs text-muted-foreground">U</span></DropdownMenuItem>
        )}
        {safeLinkedInUrl(a.profileUrl) && (
          <DropdownMenuItem asChild className="gap-2"><a href={safeLinkedInUrl(a.profileUrl) ?? undefined} target="_blank" rel="noreferrer"><ExternalLinkIcon className="size-4" />Open in LinkedIn</a></DropdownMenuItem>
        )}
        {a.canWrite && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">Assign to (A)</DropdownMenuLabel>
            {list.length === 0 && <div className="px-2 py-1.5 text-xs text-muted-foreground">No other members yet</div>}
            {list.map((m) => (
              <DropdownMenuItem key={m.user_id} onSelect={() => a.onAssign(m.user_id)} className="gap-2">
                <PersonAvatar name={m.name} src={m.avatar_url} className="size-5" />
                <span className="truncate">{m.name}</span>
                {item.assigned_to?.id === m.user_id && <CheckIcon className="ml-auto size-3.5" />}
              </DropdownMenuItem>
            ))}
            {item.assigned_to && <DropdownMenuItem onSelect={() => a.onAssign(null)} className="text-muted-foreground">Unassign</DropdownMenuItem>}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// ------------------------------------------------------------------------------------------------------------------ AI summary strip

/** One line when collapsed, three short facts when open. Always marked as AI; it never leaves this screen. */
export function SummaryStrip({ query }: { query: { data?: AiSummary; isLoading: boolean; isError: boolean; error: unknown; refetch: () => void } }) {
  const [open, setOpen] = useState(false);
  const s = query.data?.summary;
  if (query.isLoading) {
    return <div className="border-b bg-primary/[0.03] px-4 py-2"><Skeleton className="h-4 w-2/3" /></div>;
  }
  if (query.isError) {
    const msg = query.error instanceof Error ? query.error.message : "Not available";
    return (
      <div className="flex items-center gap-2 border-b bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
        <SparklesIcon className="size-3.5" />Summary unavailable: {msg}
        <button type="button" className="ml-auto text-primary underline-offset-2 hover:underline" onClick={() => query.refetch()}>Retry</button>
      </div>
    );
  }
  if (!s) return null;
  return (
    <div className="shrink-0 border-b bg-primary/[0.035]" data-testid="ai-summary">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-2 text-left text-[13px] outline-none focus-visible:bg-primary/[0.06]">
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary"><SparklesIcon className="size-2.5" />AI summary</span>
        <span className="min-w-0 flex-1 truncate text-foreground/90">{s.wants || "No summary yet"}</span>
        {open ? <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" /> : <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />}
      </button>
      {open && (
        <dl className="max-h-44 space-y-2 overflow-y-auto px-4 pb-3 text-[13px]">
          <div><dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{s.next_step !== undefined ? "Who wants what" : "Wants"}</dt><dd className="text-foreground/90">{s.wants}</dd></div>
          {s.next_step && (<div><dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Next step</dt><dd className="text-foreground/90">{s.next_step}</dd></div>)}
          {s.promised && (<div><dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Promised</dt><dd className="text-foreground/90">{s.promised}</dd></div>)}
          {s.open_questions.length > 0 && (
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Open questions</dt>
              <dd><ul className="list-disc space-y-0.5 pl-4 text-foreground/90">{s.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul></dd>
            </div>
          )}
          <p className="flex items-center gap-1 text-[11px] text-muted-foreground"><InfoIcon className="size-3 shrink-0" />Written by AI from the last messages. Check it before you rely on it.</p>
        </dl>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------ messages

export function MessageList({ messages, loading, error, onRetry, leadName, avatar, resetKey }: { messages: ThreadMessage[]; loading: boolean; error: string | null; onRetry: () => void; leadName: string; avatar: string | null; resetKey: string }) {
  const end = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const lastCount = useRef(0);
  useEffect(() => { lastCount.current = 0; }, [resetKey]);
  useEffect(() => {
    // open at the newest message; a new message scrolls only when the person is already near the bottom
    const el = box.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (lastCount.current === 0 || nearBottom) end.current?.scrollIntoView({ block: "end" });
    lastCount.current = messages.length;
  }, [messages.length, resetKey]);

  if (loading && messages.length === 0) {
    return (
      <div className="flex-1 space-y-4 p-5" aria-busy="true" aria-label="Loading messages">
        {[0, 1, 2].map((i) => <div key={i} className={cn("flex", i % 2 ? "justify-end" : "justify-start")}><Skeleton className={cn("h-12 rounded-2xl", i % 2 ? "w-1/2" : "w-2/3")} /></div>)}
      </div>
    );
  }
  if (error && messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-sm font-medium">The messages did not load</p>
        <p className="max-w-xs text-xs text-muted-foreground">{error}</p>
        <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (messages.length === 0) {
    return <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">No messages in this chat yet.</div>;
  }
  const groups = groupByDay(messages);
  return (
    <div ref={box} className="min-h-[6rem] flex-1 overflow-y-auto px-4 py-3" data-testid="message-list">
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <div className="my-3 flex justify-center"><span className="rounded-full border bg-card px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">{g.label}</span></div>
          <div className="space-y-1.5">
            {g.messages.map((m, i) => {
              const prev = g.messages[i - 1];
              const newRun = !prev || prev.mine !== m.mine;
              return (
                <div key={m.id} className={cn("flex items-end gap-2", m.mine ? "flex-row-reverse" : "flex-row", newRun && i > 0 && "mt-3")}>
                  {!m.mine && (newRun ? <PersonAvatar name={leadName} src={avatar} className="size-6 shrink-0" /> : <span className="size-6 shrink-0" />)}
                  <div className={cn("flex max-w-[78%] flex-col", m.mine ? "items-end" : "items-start")}>
                    <div className={cn("whitespace-pre-wrap break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed", m.mine ? "rounded-br-md bg-primary text-primary-foreground" : "rounded-bl-md bg-muted text-foreground")}>
                      {m.text || <span className="italic opacity-70">Attachment or voice note. Open it in LinkedIn.</span>}
                    </div>
                    <span className="mt-0.5 flex items-center gap-1 px-1 text-[10.5px] text-muted-foreground">
                      {m.bot && <BotIcon className="size-3" aria-label="Sent by the bot" />}
                      {new Date(m.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ))}
      <div ref={end} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------------------------ bot draft card

export function BotDraftCard({ draft, loading, error, onApprove, onEdit, onHandOff, onDiscard, busy, canWrite, inComposer }: {
  draft: DraftView | undefined;
  loading: boolean;
  error: boolean;
  onApprove: (d: DraftView) => void;
  onEdit: (d: DraftView) => void;
  onHandOff: (d: DraftView) => void;
  onDiscard: (d: DraftView) => void;
  busy: boolean;
  canWrite: boolean;
  /** the draft text was handed to the message box: the card shrinks to one line so the thread keeps its room */
  inComposer?: boolean;
}) {
  if (loading) return <div className="mx-3 mb-2 rounded-xl border p-3"><Skeleton className="h-4 w-1/3" /><Skeleton className="mt-2 h-10 w-full" /></div>;
  if (error || !draft || draft.status !== "pending") return null;
  const replyKind = draft.kind === "reply";
  if (inComposer && replyKind) {
    return (
      <section aria-label="Bot draft" data-testid="bot-draft-card" className="mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-xl border border-primary/25 bg-primary/[0.04] px-3 py-1.5 text-xs">
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary"><BotIcon className="size-3" />Bot draft</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">Its text is in the message box below. Not sent.</span>
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" disabled={busy || !canWrite} onClick={() => onDiscard(draft)}>Discard draft</Button>
      </section>
    );
  }
  const warnings = draft.audit?.checks.filter((c) => !c.ok) ?? [];
  return (
    <section aria-label="Bot draft" data-testid="bot-draft-card" className="mx-3 mb-2 shrink-0 overflow-hidden rounded-xl border border-primary/25 bg-primary/[0.04]">
      <div className="flex items-center gap-2 px-3 pt-2.5 text-xs">
        <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 font-semibold text-primary"><BotIcon className="size-3" />Bot draft</span>
        <span className="text-muted-foreground">Written {relativeTime(draft.created_at)} ago. Not sent.</span>
        {!draft.clean && <span className="ml-auto rounded-full bg-warning-bg px-2 py-0.5 font-medium text-warning-fg">Needs a look</span>}
      </div>
      <p className="max-h-24 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-sm leading-relaxed">{draft.draft_text}</p>
      {warnings.length > 0 && (
        <ul className="mx-3 mb-2 space-y-0.5 rounded-md bg-warning-bg px-2.5 py-1.5 text-xs text-warning-fg">{warnings.slice(0, 3).map((w) => <li key={w.id}>{w.message}</li>)}</ul>
      )}
      {replyKind ? (
        <div className="flex flex-wrap items-center gap-1 border-t border-primary/15 bg-card/60 px-2.5 py-2">
          <Button type="button" size="sm" className="h-8 px-3" disabled={busy || !canWrite} onClick={() => onApprove(draft)}>Approve and send</Button>
          <Button type="button" size="sm" variant="outline" className="h-8 px-3" disabled={busy || !canWrite} onClick={() => onEdit(draft)}>Edit</Button>
          <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs" disabled={busy || !canWrite} onClick={() => onHandOff(draft)}><UserRoundIcon className="mr-1 size-3.5" />Hand off to me</Button>
          <Button type="button" size="sm" variant="ghost" className="h-8 px-2 text-xs text-muted-foreground" disabled={busy || !canWrite} onClick={() => onDiscard(draft)}>Discard</Button>
          <span className="mt-0.5 w-full text-[11px] leading-snug text-muted-foreground">Puts the text in the message box. Nothing leaves until you press Send.</span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-primary/15 bg-card/60 px-2.5 py-2 text-xs text-muted-foreground">
          This is a {draft.kind === "scheduling" ? "meeting proposal" : draft.kind} draft. Approving it also acts on the booking, so it is reviewed in the queue.
          <Button asChild size="sm" variant="outline" className="ml-auto h-8"><Link to="/bot/review">Open the Review queue</Link></Button>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------------------------------------------------------ meeting card

export function MeetingCard({ startsAt, prepareHref }: { startsAt: string; prepareHref: string }) {
  const d = new Date(startsAt);
  return (
    <div className="mx-3 mb-2 flex items-center gap-3 rounded-xl border border-success/30 bg-success-bg px-3 py-2 text-success-fg" data-testid="meeting-card">
      <CalendarCheckIcon className="size-4 shrink-0" />
      <div className="min-w-0 text-sm">
        <span className="font-medium">Meeting booked</span>
        <span className="ml-1.5 opacity-90">{d.toLocaleString("en-US", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>
      </div>
      <Button asChild size="sm" variant="outline" className="ml-auto h-7 border-success/30 bg-transparent text-success-fg hover:bg-success/10"><Link to={prepareHref}><VideoIcon className="mr-1 size-3.5" />Prepare</Link></Button>
    </div>
  );
}
