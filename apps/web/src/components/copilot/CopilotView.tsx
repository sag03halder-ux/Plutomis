"use client";

/**
 * Xupy conversation, used by the side panel and the full page. Everything it shows comes from the store in CopilotProvider, so both views
 * (and a page change) share one conversation. Tool results render as typed cards; the model never sends markup.
 */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle, ArrowLeft, ArrowUp, History, MessageSquarePlus, PowerOff, Sparkles, Square, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Markdownish } from "@/components/agent/Markdownish";
import { cn } from "@/lib/utils";
import { useCopilot } from "./CopilotProvider";
import { ApprovalsTab } from "./ApprovalsTab";
import { TodayTab } from "./TodayTab";
import { InterviewWizard } from "./InterviewWizard";
import { QuietGroup } from "./cards/SetupFlowCards";
import { ToolItem, groupItems, type ToolEnv } from "./chat-items";
import { CopilotAvatar } from "./CopilotAvatar";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useAiCredits } from "@/hooks/useAiCredits";
import { CreditsChip } from "@/components/credits/CreditsChip";
import { groupConversationsByDay, filterConversations } from "@/lib/copilot-layout";

const SUGGESTIONS: { label: string; send?: string; prefill?: string }[] = [
  { label: "What should I do next?", send: "Look at my workspace and tell me what to do next" },
  { label: "Set up outreach for a new audience", prefill: "Set up outreach for " },
  { label: "Find my best customers", send: "Look at my leads and tell me which kind of lead replies and books most often" },
  { label: "Why are replies low?", send: "Diagnose my outreach funnel and tell me what holds results back" },
  { label: "My ICP changed", prefill: "My ICP changed. I now target " },
  { label: "What is trending for me?", send: "What is trending for me right now?" },
];

function Avatar() {
  return <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-3.5" /></span>;
}

/** The assistant's face next to its messages on the full page: the newest one is alive (eyes follow the pointer, thinking while it works), older ones sit still. */
function PageAvatar({ live, thinking }: { live: boolean; thinking: boolean }) {
  const { name } = useCopilot();
  const { workspaceId } = useWorkspace();
  return <CopilotAvatar workspaceId={workspaceId} name={name} size={28} live={live} thinking={thinking} className="mt-0.5" />;
}

/**
 * `top` (page only) is shown at the head of the chat's own scroll area, for example a plan opened from the approval inbox (?plan=...). It
 * scrolls with the chat, so it gets the whole height instead of a capped box above an empty chat, and the welcome is not shown under it.
 */
export function CopilotView({ variant, onNavigate, top }: { variant: "panel" | "page"; onNavigate?: () => void; top?: React.ReactNode }) {
  const { name, chat, tab, setTab, approvals, settings, getContext, briefingUnread, contextCarried, dropCarriedContext } = useCopilot();
  const { workspaceId } = useWorkspace();
  const isPage = variant === "page";
  const { items, busy, input, setInput, send, stop, newChat, blocked, conversations, conversationId, openConversation, removeConversation, proposals, onApply, onDismiss, actions, answers, answerQuestion } = chat;
  const toolEnv: ToolEnv = { busy, onAsk: send, proposals, onApply, onDismiss, actions, answers, onAnswer: answerQuestion, onPrefill: setInput };
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const disabled = settings ? !settings.settings.enabled : false;
  const usage = settings?.usage;
  const credits = useAiCredits().data;
  const creditsOn = !!credits?.enabled;
  // AI credits (only shown in enforce mode): out of credits is its own state with its own words, apart from the daily call budget
  const noCredits = blocked?.code === "ai_credits_exhausted" || (!!credits?.enabled && !credits.unlimited && credits.state === "exhausted");
  const exhausted = !noCredits && (!!usage?.exhausted || blocked?.code === "copilot_budget_exhausted");
  const cannotSend = disabled || exhausted || noCredits;
  const empty = items.length === 0;
  const ctx = getContext();
  const where = ctx.page === "other" || ctx.page === "copilot" ? null : `${ctx.page.replace(/_/g, " ")}${ctx.entity_type ? `, ${ctx.entity_type.replace(/_/g, " ")} open` : ""}`;

  useEffect(() => {
    const el = endRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(([e]) => { nearBottom.current = !!e?.isIntersecting; }, { rootMargin: "0px 0px 240px 0px" });
    obs.observe(el);
    return () => obs.disconnect();
  }, [tab]);
  // with something pinned on top (an opened plan) the chat does not jump past it on load; it follows new messages once you write
  const hasTop = isPage && !!top;
  useEffect(() => { if (nearBottom.current && (!hasTop || busy)) endRef.current?.scrollIntoView({ block: "end" }); }, [items, tab, hasTop, busy]);
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, isPage ? 200 : 160) + "px";
  }, [input, tab, isPage]);
  useEffect(() => { if (variant === "panel" && tab === "chat") composerRef.current?.focus(); }, [variant, tab]);

  const pick = (s: (typeof SUGGESTIONS)[number]) => {
    if (s.send) return void send(s.send);
    setInput(s.prefill ?? "");
    composerRef.current?.focus();
  };

  const historyList = (
    <ul className="space-y-0.5">
      {conversations.length === 0 && <li className="px-2 py-1.5 text-xs text-muted-foreground">No chats yet.</li>}
      {conversations.map((c) => (
        <li key={c.id} className="group flex items-center gap-1">
          <button type="button" onClick={() => { void openConversation(c.id); setHistoryOpen(false); }} className={cn("min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted", c.id === conversationId && "bg-muted font-medium")}>{c.title}</button>
          <button type="button" aria-label={`Delete chat: ${c.title}`} onClick={() => void removeConversation(c.id)} className="rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"><Trash2 className="size-3.5" /></button>
        </li>
      ))}
    </ul>
  );

  const tabs = (
    <div role="tablist" aria-label={`${name} sections`} className="flex gap-1 border-b px-3">
      {(["chat", "today", "approvals"] as const).map((t) => (
        <button key={t} type="button" role="tab" aria-selected={tab === t || (t === "today" && tab === "interview")} onClick={() => setTab(t)} className={cn("-mb-px flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm transition-colors", tab === t || (t === "today" && tab === "interview") ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
          {t === "chat" ? "Chat" : t === "today" ? "Briefing" : "Approvals"}
          {t === "today" && briefingUnread && <span className="size-1.5 rounded-full bg-primary" aria-label="A new briefing is ready" />}
          {t === "approvals" && !!approvals?.total && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums" aria-label={`${approvals.total} waiting`}>{approvals.total}</span>}
        </button>
      ))}
      {variant === "panel" && tab === "chat" && (
        <div className="ml-auto flex items-center gap-0.5 self-center">
          <Popover open={historyOpen} onOpenChange={setHistoryOpen}>
            <PopoverTrigger asChild><Button size="icon" variant="ghost" className="size-7" aria-label="History"><History /></Button></PopoverTrigger>
            <PopoverContent align="end" className="w-64 p-2"><p className="px-2 pb-1 text-xs font-medium text-muted-foreground">Recent chats</p>{historyList}</PopoverContent>
          </Popover>
          <Button size="icon" variant="ghost" className="size-7" aria-label="New chat" onClick={() => { newChat(); composerRef.current?.focus(); }}><MessageSquarePlus /></Button>
        </div>
      )}
    </div>
  );

  const blockedBanner = cannotSend && (
    <div role="status" className="mx-4 mb-2 flex items-start gap-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs" data-testid="copilot-blocked">
      {disabled ? <PowerOff className="mt-0.5 size-3.5 shrink-0" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />}
      <div className="min-w-0">
        <p className="font-medium">{disabled ? `${name} is switched off for this workspace` : noCredits ? "Your AI credits are used up" : creditsOn ? `${name}'s daily safety limit is reached` : "Today's model call budget is used up"}</p>
        <p className="mt-0.5 text-muted-foreground">
          {disabled
            ? "An owner or admin can switch it on again."
            : noCredits
              ? `${name} is paused until your credits reset${credits?.resets_at ? ` on ${new Date(credits.resets_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : ""}. ${credits?.can_buy ? "You can add more credits now." : "An owner or admin can add more credits."}`
              : `${usage ? `${usage.used} of ${usage.budget} calls used. ` : ""}${creditsOn ? "You still have credits, but this daily limit is a safety cap. " : ""}It resets at 00:00 UTC${usage ? ` (${new Date(usage.resets_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} your time)` : ""}, or an owner or admin can raise the ${creditsOn ? "limit" : "budget"}.`}
        </p>
        <Link to={noCredits ? "/settings?tab=usage" : "/settings?tab=copilot"} onClick={onNavigate} className="mt-1 inline-block font-medium text-primary hover:underline" data-testid={noCredits ? "copilot-buy-credits" : undefined}>{noCredits ? (credits?.can_buy ? "Add credits" : "See usage") : "Open Xupy settings"}</Link>
      </div>
    </div>
  );

  const panelBody = (
    <>
      <div className={cn("min-h-0 flex-1 overflow-y-auto", variant === "panel" ? "px-4 py-4" : "px-1 py-2")} data-testid="copilot-messages">
        {empty ? (
          <div className="flex flex-col items-center pt-6 text-center sm:pt-10">
            <span className="flex size-11 items-center justify-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-5" /></span>
            <h2 className="mt-4 text-lg font-semibold tracking-tight">What should {name} do?</h2>
            <p className="mt-1 max-w-sm text-sm text-muted-foreground">{name} sets things up as drafts and looks after them: lead sheets, campaigns, templates, SOPs, your profile. It never sends, starts or deletes anything. You press Start.</p>
            <div className="mt-5 flex max-w-md flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => <button key={s.label} type="button" disabled={cannotSend} onClick={() => pick(s)} className="rounded-full border px-3 py-1.5 text-sm transition-colors hover:bg-muted disabled:opacity-50">{s.label}</button>)}
            </div>
          </div>
        ) : (
          <div className="space-y-5 pb-4" aria-live="polite">
            {groupItems(items).map((item) => {
              if (item.kind === "user") return <div key={item.id} className="flex justify-end"><p className="max-w-[88%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-3.5 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]">{item.text}</p></div>;
              if (item.kind === "assistant") return <div key={item.id} className="flex gap-2.5"><Avatar /><Markdownish text={item.text} className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]" /></div>;
              if (item.kind === "quiet_group") return <div key={item.id} className="pl-8"><QuietGroup lines={item.lines} /></div>;
              if (item.kind === "tool") {
                const rendered = <ToolItem item={item} env={toolEnv} />;
                return <div key={item.id} className="pl-8">{rendered}</div>;
              }
              return <div key={item.id} role="alert" className="ml-8 rounded-xl border border-red-500/30 bg-red-500/5 px-3.5 py-2.5 text-sm text-red-800 dark:text-red-200">{item.message}</div>;
            })}
            {busy && items[items.length - 1]?.kind === "user" && (
              <div className="flex gap-2.5"><Avatar /><span className="inline-flex items-center gap-1 pt-1.5" aria-label="Thinking"><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60" /><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 [animation-delay:150ms]" /><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 [animation-delay:300ms]" /></span></div>
            )}
          </div>
        )}
        <div ref={endRef} />
      </div>
      {blockedBanner}
      <div className={cn("shrink-0 bg-gradient-to-t from-background via-background to-transparent pb-3 pt-2", variant === "panel" ? "px-4" : "px-1")}>
        <form className="flex w-full items-end gap-2 rounded-2xl border bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-ring" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
          <textarea
            ref={composerRef}
            value={input}
            rows={1}
            disabled={cannotSend}
            aria-label={`Message ${name}`}
            placeholder={cannotSend ? `${name} is not available right now` : `Ask ${name} or tell it what to set up...`}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); } }}
            className="max-h-[160px] min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          {busy ? (
            <Button type="button" size="icon" variant="outline" className="shrink-0 rounded-full" aria-label="Stop" onClick={stop}><Square className="fill-current" /></Button>
          ) : (
            <Button type="submit" size="icon" className="shrink-0 rounded-full" aria-label="Send" disabled={!input.trim() || cannotSend}><ArrowUp /></Button>
          )}
        </form>
        <p className="mt-1.5 flex flex-wrap items-center justify-center gap-x-2 text-center text-[11px] text-muted-foreground">
          {where && <span data-testid="copilot-context">Looking at: {where}.</span>}
          <span>Drafts only. Starting, sending and deleting stay with you.</span>
          <CreditsChip onNavigate={onNavigate} />
        </p>
      </div>
    </>
  );


  /* The full page: the layout of the old Content agent chat (centered 3xl column, round suggestion chips, sticky rounded composer), now with the
     Xupy's face next to its answers. It shares every handler above with the panel, so there is one chat implementation. */
  const lastAssistant = (() => { for (let i = items.length - 1; i >= 0; i--) if (items[i]!.kind === "assistant") return items[i]!.id; return null; })();
  const thinking = busy;
  const avatarGap = "sm:pl-10";
  const pageBody = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-1" data-testid="copilot-messages">
        <div className="mx-auto w-full max-w-3xl">
        {hasTop && top}
        {empty ? (hasTop ? null : (
          <div className="flex flex-col items-center pt-10 text-center sm:pt-16">
            <CopilotAvatar workspaceId={workspaceId} name={name} size={88} thinking={thinking} />
            <h2 className="mt-4 text-xl font-semibold tracking-tight">What should {name} do?</h2>
            <p className="mt-1 max-w-md text-sm text-muted-foreground">{name} sets things up as drafts and looks after them: lead sheets, campaigns, templates, SOPs, your profile. Ask about your trends, tasks, deals, meetings or funnel. It never sends, starts or deletes anything. You press Start.</p>
            <div className="mt-6 flex max-w-xl flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => <button key={s.label} type="button" disabled={cannotSend} onClick={() => pick(s)} className="rounded-full border px-3.5 py-2 text-sm transition-colors hover:bg-muted disabled:opacity-50">{s.label}</button>)}
            </div>
          </div>
        )) : (
          <div className="space-y-6 pb-6" aria-live="polite">
            {groupItems(items).map((item) => {
              if (item.kind === "user") return <div key={item.id} className="flex justify-end"><p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2.5 text-sm leading-relaxed [overflow-wrap:anywhere]">{item.text}</p></div>;
              if (item.kind === "assistant") return <div key={item.id} className="flex gap-3"><PageAvatar live={item.id === lastAssistant} thinking={thinking && item.id === lastAssistant} /><Markdownish text={item.text} className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]" /></div>;
              if (item.kind === "quiet_group") return <div key={item.id} className={avatarGap}><QuietGroup lines={item.lines} /></div>;
              if (item.kind === "tool") return <div key={item.id} className={avatarGap}><ToolItem item={item} env={toolEnv} /></div>;
              return <div key={item.id} role="alert" className={cn("rounded-xl border border-red-500/30 bg-red-500/5 px-4 py-3 text-sm text-red-800 dark:text-red-200", "sm:ml-10")}>{item.message}</div>;
            })}
            {busy && items[items.length - 1]?.kind === "user" && (
              <div className="flex gap-3"><PageAvatar live thinking /><span className="inline-flex items-center gap-1 pt-1.5" aria-label="Thinking"><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60" /><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 [animation-delay:150ms]" /><span className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 [animation-delay:300ms]" /></span></div>
            )}
          </div>
        )}
        <div ref={endRef} />
        </div>
      </div>
      {blockedBanner && <div className="mx-auto w-full max-w-3xl shrink-0 [&>div]:mx-0">{blockedBanner}</div>}
      <div className="shrink-0 px-1 pb-4 pt-2">
        <form className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border bg-card p-2 shadow-sm focus-within:ring-2 focus-within:ring-ring" onSubmit={(e) => { e.preventDefault(); void send(input); }}>
          <textarea
            ref={composerRef}
            value={input}
            rows={1}
            disabled={cannotSend}
            aria-label={`Message ${name}`}
            placeholder={cannotSend ? `${name} is not available right now` : `Ask ${name} or tell it what to set up...`}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); } }}
            className="max-h-[200px] min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          />
          {busy ? (
            <Button type="button" size="icon" variant="outline" className="shrink-0 rounded-full" aria-label="Stop" onClick={stop}><Square className="fill-current" /></Button>
          ) : (
            <Button type="submit" size="icon" className="shrink-0 rounded-full" aria-label="Send" disabled={!input.trim() || cannotSend}><ArrowUp /></Button>
          )}
        </form>
        <div className="mx-auto mt-2 flex max-w-3xl flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[11px] text-muted-foreground">
          {where && contextCarried && (
            <span data-testid="copilot-context" className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-2 pr-1">
              Looking at: {where}
              <button type="button" onClick={dropCarriedContext} aria-label="Stop looking at that screen" className="rounded-full p-0.5 hover:bg-muted hover:text-foreground"><X className="size-3" /></button>
            </span>
          )}
          <span>Drafts only. Starting, sending and deleting stay with you.</span>
          <CreditsChip onNavigate={onNavigate} />
        </div>
      </div>
    </div>
  );

  if (isPage) return pageBody;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {tabs}
      {tab === "approvals" ? <div className="min-h-0 flex-1 overflow-y-auto"><ApprovalsTab onNavigate={onNavigate} /></div>
        : tab === "today" ? <div className="min-h-0 flex-1 overflow-y-auto"><TodayTab onNavigate={onNavigate} /></div>
        : tab === "interview" ? (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="border-b px-3 py-2"><Button size="sm" variant="ghost" className="h-7" onClick={() => setTab("today")}><ArrowLeft /> Back to the briefing</Button></div>
            <InterviewWizard onClose={() => setTab("today")} />
          </div>
        ) : panelBody}
    </div>
  );
}

/** History for the full page's side column: new chat, search, and the chats grouped by day. Same rows as the old Content agent history (title, delete on hover). */
export function CopilotHistory({ onPick }: { onPick?: () => void }) {
  const { chat, name } = useCopilot();
  const [q, setQ] = useState("");
  const groups = groupConversationsByDay(filterConversations(chat.conversations, q));
  return (
    <div className="space-y-3">
      <Button variant="outline" className="w-full justify-start" onClick={() => { chat.newChat(); onPick?.(); }}><MessageSquarePlus /> New chat</Button>
      {chat.conversations.length > 6 && (
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="h-8 w-full rounded-md border bg-transparent px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />
      )}
      {chat.conversations.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">No chats with {name} yet.</p>}
      {chat.conversations.length > 0 && groups.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">No chat matches.</p>}
      {groups.map((g) => (
        <div key={g.key} className="space-y-0.5" data-testid={`history-${g.key}`}>
          <p className="px-2 pb-0.5 text-xs font-medium text-muted-foreground">{g.label}</p>
          <ul className="space-y-0.5">
            {g.items.map((c) => (
              <li key={c.id} className="group flex items-center gap-1">
                <button type="button" onClick={() => { void chat.openConversation(c.id); onPick?.(); }} aria-current={c.id === chat.conversationId ? "true" : undefined} className={cn("min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-muted", c.id === chat.conversationId && "bg-muted font-medium")}>{c.title}</button>
                <button type="button" aria-label={`Delete chat: ${c.title}`} onClick={() => void chat.removeConversation(c.id)} className="rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"><Trash2 className="size-3.5" /></button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
