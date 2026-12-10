"use client";

/**
 * The unified inbox: LinkedIn chats and email threads in one list with views, a thread, and a context panel. One state, four shapes
 * (design doc section 3): 1280+ four regions, 1024 to 1279 and 768 to 1023 list + thread with the details as a sheet, under 768 one column
 * with the thread pushed over the list. Selection, search, filters, the half written message and the open panel live here, above the
 * layout, so resizing or rotating never loses them.
 *
 * Nothing in this file sends a message. Sends happen in the message box (LinkedIn) or the email composer, by their own Send buttons.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { GuideLink } from "@/components/guides";
import { AlertTriangleIcon, InboxIcon, KeyboardIcon, PenSquareIcon, SparklesIcon, ZapIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Composer as EmailComposer, type ComposerMode, type ComposerSeed } from "@/components/inbox/email/Composer";
import { AccountsMenu } from "@/components/inbox/email/AccountsMenu";
import { ContextPanel } from "@/components/inbox/hub/ContextPanel";
import { ConversationListPane, noFilters, type Filters, type ListPaneHandle } from "@/components/inbox/hub/ConversationListPane";
import { ShortcutsSheet } from "@/components/inbox/hub/ShortcutsSheet";
import { emptyComposer, EmailThread, LinkedInThread, type ComposerState } from "@/components/inbox/hub/ThreadPanes";
import { TriageMode } from "@/components/inbox/hub/TriageMode";
import { ViewsDropdown, ViewsRail, ViewsSegmented } from "@/components/inbox/hub/ViewSwitcher";
import type { ComposerHandle } from "@/components/inbox/hub/InboxComposer";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useElementWidth, useInboxLayout, usePersistedState } from "@/hooks/useBreakpoint";
import { useEmailThread, useInboxAccounts, useSendWithUndo } from "@/hooks/useEmailInbox";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { apiMessage, useInboxList, useInboxState, useLinkedInAccounts } from "@/hooks/useInbox";
import { emailInboxApi, type EmailOutbox } from "@/lib/api/email-inbox-api";
import { inboxApi, type InboxItem, type InboxView, type StatePatch } from "@/lib/api/inbox-api";
import { addressesToText } from "@/lib/email-inbox";
import { VIEWS, neighbourAfterRemoval, rangeBetween, readMarksToImport, resolveShortcut, snoozePresets, stepSelection } from "@/lib/inbox-ui";
import { isTypingTarget } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

const isView = (v: string | null): v is InboxView => !!v && VIEWS.some((x) => x.id === v);
const modalOpen = () => !!document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [data-radix-popper-content-wrapper]');
const readKey = (workspaceId: string) => `gp_inbox_read:${workspaceId}`;

type SendInput = Parameters<React.ComponentProps<typeof EmailComposer>["onSend"]>[0] & { threadId?: string };

/** An email thread opened from a link (a notification, a search result) that is not in the loaded page of the list. */
function useLinkedEmailItem(threadId: string | null, present: boolean): InboxItem | null {
  const q = useEmailThread(threadId && !present ? threadId : null);
  return useMemo(() => {
    const t = q.data?.thread;
    if (!t) return null;
    const other = t.participants.find((p) => p.address.toLowerCase() !== t.account.email_address.toLowerCase()) ?? t.participants[0];
    return {
      id: `em:${t.id}`, channel: "email", lead: { id: t.lead_id, name: t.linked_name || other?.name || other?.address || "Unknown", headline: null, company: null, avatar_url: null, stage: null, hot: false, score: null },
      last_message: { text: t.snippet, at: t.last_message_at, from: t.needs_reply ? "them" : "us" }, unread: t.unread, needs_reply: t.needs_reply, bot_draft_id: null, intent: null,
      snoozed_until: t.snoozed_until, archived: t.archived, pinned: false, assigned_to: t.assignee ? { id: t.assignee.user_id, name: t.assignee.name } : null, campaign: null,
      account: { id: t.email_account_id, name: t.account.name || t.account.email_address, kind: "email" }, meeting: null, also_on: null, subject: t.subject, message_count: t.message_count, chat_id: null, thread_id: t.id,
    } as InboxItem;
  }, [q.data]);
}

export default function InboxShell() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { canWrite } = useWorkspaceRole();
  const [params, setParams] = useSearchParams();
  const rootRef = useRef<HTMLDivElement>(null);
  const roomWidth = useElementWidth(rootRef);
  const layout = useInboxLayout(roomWidth);
  // the app sidebar takes room from the window: with less than this the details panel is a slide over instead of a fourth region
  const inlineContext = layout === "desktop";
  const railIsCollapsed = layout === "desktop" && (roomWidth > 0 && roomWidth < 1250 ? true : false);
  const listRef = useRef<ListPaneHandle>(null);
  const composerRef = useRef<ComposerHandle>(null);

  // ---- address state: the view and the open conversation live in the URL (links, back button, notifications) ----
  const legacyThread = params.get("channel") === "email" ? params.get("thread") : null;
  const view: InboxView = isView(params.get("view")) ? (params.get("view") as InboxView) : legacyThread ? "all" : "needs_reply";
  const selectedId = params.get("c") ?? (legacyThread ? `em:${legacyThread}` : null);
  const setUrl = useCallback((patch: Record<string, string | null>) => {
    setParams((prev) => {
      const n = new URLSearchParams(prev);
      n.delete("channel"); n.delete("thread");
      for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
      return n;
    }, { replace: true });
  }, [setParams]);
  const setView = useCallback((v: InboxView) => { setChecked(new Set()); setUrl({ view: v === "needs_reply" ? null : v, c: null }); }, [setUrl]);
  const select = useCallback((id: string | null) => setUrl({ c: id }), [setUrl]);

  // ---- list ----
  const [filters, setFilters] = useState<Filters>(noFilters);
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 250); return () => clearTimeout(t); }, [search]);
  const listFilters = useMemo(() => ({ view, channel: filters.channel, campaign_id: filters.campaign_id, account_id: filters.account_id, assigned: filters.assigned, hot: filters.hot, q: q || undefined }), [view, filters, q]);
  const list = useInboxList(listFilters);
  const items = list.items;
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const anchor = useRef<string | null>(null);

  // remember what we have seen, so the open conversation stays open when it leaves the current view (archived, snoozed)
  const known = useRef(new Map<string, InboxItem>());
  for (const it of items) known.current.set(it.id, it);
  const linkedEmail = useLinkedEmailItem(selectedId?.startsWith("em:") ? selectedId.slice(3) : null, !!selectedId && known.current.has(selectedId));
  const item = selectedId ? known.current.get(selectedId) ?? linkedEmail ?? null : null;

  // ---- state changes ----
  const state = useInboxState();
  const change = useCallback((ids: string[], patch: StatePatch) => { if (ids.length) state.mutate({ ids, patch }); }, [state]);

  const afterRemoval = useCallback((id: string) => {
    if (selectedId !== id) return;
    select(layout === "phone" ? null : neighbourAfterRemoval(items.map((i) => i.id), id));
  }, [items, layout, select, selectedId]);

  const archive = useCallback((it: InboxItem) => {
    const next = !it.archived;
    change([it.id], { archived: next });
    if (next) {
      afterRemoval(it.id);
      toast("Archived", { description: "Only in Plutomis. Nothing changes on LinkedIn or in the mailbox.", action: { label: "Undo", onClick: () => change([it.id], { archived: false }) } });
    }
  }, [afterRemoval, change]);
  const snooze = useCallback((it: InboxItem, at: Date | null) => {
    change([it.id], { snoozed_until: at ? at.toISOString() : null });
    if (at) {
      afterRemoval(it.id);
      toast(`Snoozed until ${at.toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" })}`, { action: { label: "Undo", onClick: () => change([it.id], { snoozed_until: null }) } });
    }
  }, [afterRemoval, change]);
  const toggleRead = useCallback((it: InboxItem) => change([it.id], { read: it.unread }), [change]);
  const assign = useCallback((it: InboxItem, userId: string | null) => change([it.id], { assigned_to: userId }), [change]);

  // opening a conversation marks it read for this person on every device
  const lastOpened = useRef<string | null>(null);
  useEffect(() => {
    if (!selectedId || lastOpened.current === selectedId) return;
    lastOpened.current = selectedId;
    const it = known.current.get(selectedId);
    if (it?.unread) change([selectedId], { read: true });
  }, [selectedId, items, change]);
  useEffect(() => { if (!selectedId) lastOpened.current = null; }, [selectedId]);

  // one time: the old inbox remembered "opened" per lead in this browser; carry it to the server so there is no wall of unread dots
  const imported = useRef(false);
  useEffect(() => {
    if (imported.current || !workspaceId || view !== "needs_reply" || items.length === 0) return;
    imported.current = true;
    try {
      const raw = localStorage.getItem(readKey(workspaceId));
      if (!raw) return;
      const ids = readMarksToImport(items, JSON.parse(raw) || {});
      localStorage.removeItem(readKey(workspaceId));
      if (ids.length) inboxApi.bulkState(ids.slice(0, 200), { read: true }).then(() => qc.invalidateQueries({ queryKey: ["inbox", workspaceId, "list"] })).catch(() => undefined);
    } catch { /* storage unavailable: nothing to carry over */ }
  }, [items, qc, view, workspaceId]);

  // ---- per conversation message box state (survives switching and resizing) ----
  const [composers, setComposers] = useState<Record<string, ComposerState>>({});
  const composerFor = (id: string): ComposerState => composers[id] ?? emptyComposer;

  // ---- panels ----
  const [contextOpen, setContextOpen] = usePersistedState<boolean>("gp_inbox_context", true);
  const [contextSheet, setContextSheet] = useState(false);
  const [railCollapsed, setRailCollapsed] = usePersistedState<boolean>("gp_inbox_rail_collapsed", false);
  const [listWidth, setListWidth] = usePersistedState<number>("gp_inbox_list_w", 340);
  const [helpOpen, setHelpOpen] = useState(false);
  const [triage, setTriage] = useState<InboxItem[] | null>(null);
  const toggleContext = useCallback(() => { if (inlineContext) setContextOpen(!contextOpen); else setContextSheet((s) => !s); }, [contextOpen, inlineContext, setContextOpen]);

  // ---- email: accounts, sending with undo, compose and forward ----
  const emailAccounts = useInboxAccounts();
  const accounts = emailAccounts.data ?? [];
  const liAccounts = useLinkedInAccounts();
  const brokenLinkedIn = (liAccounts.data ?? []).filter((a: any) => a.status !== "active");
  const [replyTick, setReplyTick] = useState(0);
  const [restored, setRestored] = useState<EmailOutbox | null>(null);
  const [dialog, setDialog] = useState<{ mode: ComposerMode; seed?: ComposerSeed; threadId?: string; threadAccountId?: string; key: string } | null>(null);
  const onUndone = useCallback((o: EmailOutbox) => {
    setRestored(o);
    if (o.kind === "reply" && o.thread_id) select(`em:${o.thread_id}`);
    else setDialog({ mode: "compose", key: `restored-${o.id}`, seed: { accountId: o.email_account_id, to: addressesToText(o.to), cc: addressesToText(o.cc), bcc: addressesToText(o.bcc), subject: o.subject, body: o.body, attachments: o.attachments } });
  }, [select]);
  const withUndo = useSendWithUndo(onUndone);
  const queue = useCallback((i: SendInput) => withUndo(() => {
    if (i.mode === "reply") return emailInboxApi.reply(i.threadId!, { body: i.body, to: i.to, cc: i.cc || undefined, bcc: i.bcc || undefined, reply_all: undefined, draft_id: i.draftId, attachments: i.attachments });
    if (i.mode === "forward") return emailInboxApi.forward(i.threadId!, { to: i.to, cc: i.cc || undefined, body: i.body, draft_id: i.draftId, attachments: i.attachments });
    return emailInboxApi.compose({ email_account_id: i.accountId, to: i.to, cc: i.cc || undefined, bcc: i.bcc || undefined, subject: i.subject || undefined, body: i.body, draft_id: i.draftId, attachments: i.attachments });
  }), [withUndo]);
  const noMailbox = emailAccounts.isSuccess && accounts.length === 0;

  // ---- selection and bulk ----
  const toggleCheck = useCallback((it: InboxItem, range: boolean) => {
    setChecked((cur) => {
      const n = new Set(cur);
      if (range && anchor.current) for (const id of rangeBetween(items.map((i) => i.id), anchor.current, it.id)) n.add(id);
      else if (n.has(it.id)) n.delete(it.id); else n.add(it.id);
      return n;
    });
    anchor.current = it.id;
  }, [items]);
  const bulk = useCallback((patch: StatePatch) => {
    const ids = [...checked];
    change(ids, patch);
    setChecked(new Set());
    if (selectedId && ids.includes(selectedId) && (patch.archived || patch.snoozed_until)) afterRemoval(selectedId);
    toast.success(`${ids.length} conversation${ids.length === 1 ? "" : "s"} updated`, { description: "Nothing was sent." });
  }, [afterRemoval, change, checked, selectedId]);

  // ---- triage ----
  const startTriage = useCallback(async () => {
    try {
      const res = await inboxApi.list({ view: "needs_reply", channel: filters.channel, campaign_id: filters.campaign_id, account_id: filters.account_id, assigned: filters.assigned, hot: filters.hot, limit: 50 });
      setTriage(res.items);
    } catch (err) { toast.error("Could not start triage", { description: apiMessage(err) }); }
  }, [filters]);

  // ---- keyboard (capture phase so it wins over the app wide "?" help; nothing here can send) ----
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const act = useRef<(e: KeyboardEvent) => void>(() => undefined);
  act.current = (e) => {
    if (triage || document.querySelector('[data-testid="triage"]')) return;
    const a = resolveShortcut(e, { typing: isTypingTarget(e.target), modalOpen: modalOpen() });
    if (!a) return;
    const ids = itemsRef.current.map((i) => i.id);
    const target = item;
    const consume = () => { e.preventDefault(); e.stopPropagation(); };
    switch (a.type) {
      case "next": case "prev": consume(); select(stepSelection(ids, selectedId, a.type === "next" ? 1 : -1)); break;
      case "open": consume(); if (!selectedId && ids[0]) select(ids[0]); break;
      case "reply": if (target) { consume(); if (target.channel === "email") setReplyTick((n) => n + 1); else composerRef.current?.focus(); } break;
      case "archive": if (canWrite) { consume(); if (checked.size) bulk({ archived: true }); else if (target) archive(target); } break;
      case "snooze": if (canWrite && target) { consume(); snooze(target, snoozePresets().find((p) => p.id === "tomorrow")!.at); } break;
      case "unread": if (target) { consume(); change([target.id], { read: false }); if (layout === "phone") select(null); } break;
      case "assign": if (canWrite && target) { consume(); (document.querySelector('[aria-label="Conversation actions"] button[aria-label="More actions"]') as HTMLElement | null)?.click(); } break;
      case "toggle-context": consume(); toggleContext(); break;
      case "triage": consume(); void startTriage(); break;
      case "view": consume(); setView(a.view); break;
      case "search": consume(); listRef.current?.focusSearch(); break;
      case "help": consume(); setHelpOpen(true); break;
      case "select": if (target) { consume(); toggleCheck(target, false); } break;
      case "escape": if (checked.size) { consume(); setChecked(new Set()); } else if (selectedId && layout !== "desktop") { consume(); select(null); } break;
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => act.current(e);
    window.addEventListener("keydown", h, true);
    return () => window.removeEventListener("keydown", h, true);
  }, []);

  // ---- list width drag (desktop) ----
  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const start = listWidth;
    const move = (ev: PointerEvent) => setListWidth(Math.min(440, Math.max(320, start + ev.clientX - startX)));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // ---- pieces ----
  const toolbarButtons = (
    <div className="flex shrink-0 items-center gap-0.5">
      <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-9" onClick={() => void startTriage()} aria-label="Triage mode"><ZapIcon className="size-4" /></Button></TooltipTrigger><TooltipContent>Triage mode (T)</TooltipContent></Tooltip>
      {canWrite && <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="size-9" disabled={noMailbox} onClick={() => setDialog({ mode: "compose", key: `new-${Date.now()}` })} aria-label="Write an email"><PenSquareIcon className="size-4" /></Button></TooltipTrigger><TooltipContent>{noMailbox ? "Connect a mailbox to write email" : "Write an email"}</TooltipContent></Tooltip>}
      <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" className="hidden size-9 sm:inline-flex" onClick={() => setHelpOpen(true)} aria-label="Keyboard shortcuts"><KeyboardIcon className="size-4" /></Button></TooltipTrigger><TooltipContent>Keyboard (?)</TooltipContent></Tooltip>
      <GuideLink slug="handle-replies" variant="icon" className="size-9" />
    </div>
  );

  const draftsStrip = view === "bot_drafts" ? (
    <div className="flex items-center gap-2 border-b bg-primary/[0.04] px-3 py-2 text-xs text-muted-foreground">
      <SparklesIcon className="size-3.5 shrink-0 text-primary" />
      <span className="min-w-0 flex-1">Replies the bot wrote wait for you here. Approve many at once in the</span>
      <Link to="/bot/review" className="shrink-0 font-semibold text-foreground underline underline-offset-2">Review queue</Link>
    </div>
  ) : null;
  const brokenBanner = brokenLinkedIn.length > 0 ? (
    <div role="alert" className="flex items-center gap-2 border-b bg-warning-bg px-3 py-2 text-xs text-warning-fg">
      <AlertTriangleIcon className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1">{brokenLinkedIn.length === 1 ? "A LinkedIn account needs to be reconnected." : `${brokenLinkedIn.length} LinkedIn accounts need to be reconnected.`} Email and the rest of the list still work.</span>
      <Link to="/accounts" className="shrink-0 font-semibold underline underline-offset-2">Reconnect</Link>
    </div>
  ) : null;
  const banner = <>{brokenBanner}{draftsStrip}</>;

  const listPane = (
    <ConversationListPane
      ref={listRef}
      items={items}
      view={view}
      loading={list.isLoading}
      refreshing={list.isFetching && !list.isLoading}
      error={list.isError ? apiMessage(list.error) : null}
      onRetry={() => list.refetch()}
      onRefresh={() => { void qc.invalidateQueries({ queryKey: ["inbox", workspaceId] }); void qc.invalidateQueries({ queryKey: ["email-inbox", workspaceId] }); }}
      hasMore={!!list.hasNextPage}
      fetchingMore={list.isFetchingNextPage}
      onLoadMore={() => list.fetchNextPage()}
      selectedId={selectedId}
      checked={checked}
      onOpen={(it) => select(it.id)}
      onCheck={toggleCheck}
      onClearChecked={() => setChecked(new Set())}
      onSelectAll={() => setChecked(new Set(items.map((i) => i.id)))}
      onBulk={bulk}
      search={search}
      onSearch={setSearch}
      filters={filters}
      onFilters={setFilters}
      canWrite={canWrite}
      compact={layout === "phone"}
      onArchive={archive}
      onSnooze={snooze}
      onToggleRead={toggleRead}
      onAssign={assign}
      topRow={layout === "laptop" || layout === "tablet" ? <div className="flex items-center justify-between gap-1 pb-0.5"><ViewsDropdown view={view} counts={list.counts} onView={setView} />{toolbarButtons}</div> : undefined}
      banner={banner}
      resetKey={JSON.stringify(listFilters)}
    />
  );

  const headerActions = (it: InboxItem) => ({
    onBack: () => select(null),
    onArchive: () => archive(it),
    onSnooze: (at: Date | null) => snooze(it, at),
    onAssign: (id: string | null) => assign(it, id),
    onToggleRead: () => { toggleRead(it); if (!it.unread && layout === "phone") select(null); },
    onToggleContext: toggleContext,
    contextOpen: inlineContext ? contextOpen : contextSheet,
  });

  const thread = item ? (
    item.channel === "email" && item.thread_id ? (
      <EmailThread
        item={item}
        accounts={accounts}
        canWrite={canWrite}
        replyTick={replyTick}
        onBack={() => select(null)}
        onArchived={(id) => afterRemoval(`em:${id}`)}
        onForward={({ threadId, accountId }) => setDialog({ mode: "forward", key: `fwd-${threadId}-${Date.now()}`, threadId, threadAccountId: accountId })}
        onSend={queue}
        restored={restored}
        onRestoredUsed={() => setRestored(null)}
      />
    ) : (
      <LinkedInThread
        key={item.id}
        item={item}
        actions={headerActions(item)}
        canWrite={canWrite}
        composer={composerFor(item.id)}
        onComposer={(next) => setComposers((c) => ({ ...c, [item.id]: next }))}
        composerRef={composerRef}
        onSent={() => undefined}
      />
    )
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-muted-foreground">
      <div className="flex size-12 items-center justify-center rounded-full bg-muted"><InboxIcon className="size-5" /></div>
      <p className="text-sm font-medium text-foreground">{items.length === 0 && !list.isLoading ? "Nothing to open here" : "Pick a conversation"}</p>
      <p className="flex flex-wrap items-center justify-center gap-1.5 text-xs"><Kbd>J</Kbd><Kbd>K</Kbd> move <span aria-hidden>·</span> <Kbd>T</Kbd> triage <span aria-hidden>·</span> <Kbd>?</Kbd> all keys</p>
    </div>
  );

  const context = item ? <ContextPanel key={item.id} item={item} onClose={inlineContext ? () => setContextOpen(false) : () => setContextSheet(false)} /> : null;

  const railFooter = (
    <div className="space-y-1">
      <Button type="button" variant="ghost" size="sm" className={cn("h-9 w-full justify-start gap-2 text-muted-foreground", (railCollapsed || railIsCollapsed) && "justify-center px-0")} onClick={() => void startTriage()} title="Triage mode (T)"><ZapIcon className="size-4" />{!(railCollapsed || railIsCollapsed) && "Triage mode"}</Button>
      {canWrite && <Button type="button" variant="ghost" size="sm" className={cn("h-9 w-full justify-start gap-2 text-muted-foreground", (railCollapsed || railIsCollapsed) && "justify-center px-0")} disabled={noMailbox} onClick={() => setDialog({ mode: "compose", key: `new-${Date.now()}` })} title="Write an email"><PenSquareIcon className="size-4" />{!(railCollapsed || railIsCollapsed) && "Write an email"}</Button>}
      <Button type="button" variant="ghost" size="sm" className={cn("h-9 w-full justify-start gap-2 text-muted-foreground", (railCollapsed || railIsCollapsed) && "justify-center px-0")} onClick={() => setHelpOpen(true)} title="Keyboard (?)"><KeyboardIcon className="size-4" />{!(railCollapsed || railIsCollapsed) && <>Keyboard <Kbd className="ml-auto">?</Kbd></>}</Button>
      <GuideLink slug="handle-replies" variant={railCollapsed || railIsCollapsed ? "icon" : "text"} className={cn("w-full text-muted-foreground", !(railCollapsed || railIsCollapsed) && "h-9 justify-start gap-2")} />
      {!(railCollapsed || railIsCollapsed) && accounts.length > 0 && <AccountsMenu accounts={accounts} accountId={filters.account_id && accounts.some((a) => a.id === filters.account_id) ? filters.account_id : "all"} onAccount={(id) => setFilters({ ...filters, account_id: id === "all" ? undefined : id })} />}
    </div>
  );

  // ---- layouts ----
  let body: React.ReactNode;
  if (layout === "phone") {
    body = selectedId && item ? (
      <div className="flex h-full min-h-0 flex-col">{thread}</div>
    ) : (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center justify-between border-b pr-1"><ViewsSegmented view={view} counts={list.counts} onView={setView} />{toolbarButtons}</div>
        {listPane}
      </div>
    );
  } else if (layout === "desktop") {
    body = (
      <div className="flex h-full min-h-0">
        <ViewsRail view={view} counts={list.counts} onView={setView} collapsed={railCollapsed || railIsCollapsed} onToggle={() => setRailCollapsed(!railCollapsed)} footer={railFooter} />
        <div className="relative flex min-h-0 shrink-0 flex-col border-r" style={{ width: listWidth }}>
          {listPane}
          <div role="separator" aria-orientation="vertical" aria-label="Resize the list" tabIndex={0} onPointerDown={startDrag}
            onKeyDown={(e) => { if (e.key === "ArrowLeft") setListWidth(Math.max(320, listWidth - 16)); if (e.key === "ArrowRight") setListWidth(Math.min(440, listWidth + 16)); }}
            className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none" />
        </div>
        <div className="min-w-0 flex-1">{thread}</div>
        {item && inlineContext && contextOpen && <div className="w-[19rem] shrink-0 min-[1500px]:w-96">{context}</div>}
      </div>
    );
  } else {
    body = (
      <div className="flex h-full min-h-0">
        <div className={cn("flex min-h-0 shrink-0 flex-col border-r", layout === "laptop" ? "w-[22rem]" : "w-80")}>
          {listPane}
        </div>
        <div className="min-w-0 flex-1">{thread}</div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="h-full min-h-0 overflow-hidden rounded-lg border bg-card" data-layout={layout} data-testid="inbox-shell">
      <h1 className="sr-only">Inbox</h1>
      {body}

      {!inlineContext && item && (
        <Sheet open={contextSheet} onOpenChange={setContextSheet}>
          <SheetContent side={layout === "phone" ? "bottom" : "right"} className={cn("p-0", layout === "phone" ? "h-[88dvh] rounded-t-xl" : "w-[24rem] sm:max-w-sm")}>
            <SheetHeader className="sr-only"><SheetTitle>Details</SheetTitle><SheetDescription>The person, their activity, meetings and tasks.</SheetDescription></SheetHeader>
            {context}
          </SheetContent>
        </Sheet>
      )}

      <ShortcutsSheet open={helpOpen} onOpenChange={setHelpOpen} />

      {triage && (
        <TriageMode
          queue={triage}
          canWrite={canWrite}
          onExit={() => { setTriage(null); void qc.invalidateQueries({ queryKey: ["inbox", workspaceId] }); }}
          onArchive={(it) => change([it.id], { archived: true })}
          onSnooze={(it, at) => change([it.id], { snoozed_until: at.toISOString() })}
          onOpenEmail={(it) => select(it.id)}
        />
      )}

      <Dialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent className="max-h-[90vh] gap-3 overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{dialog?.mode === "forward" ? "Forward" : "New email"}</DialogTitle>
            <DialogDescription className="sr-only">Write an email. It is sent after a short moment in which you can undo it.</DialogDescription>
          </DialogHeader>
          {dialog && (
            <EmailComposer
              key={dialog.key}
              mode={dialog.mode}
              accounts={accounts}
              threadId={dialog.threadId}
              threadAccountId={dialog.threadAccountId}
              seed={dialog.seed}
              autoFocus={false}
              onSend={async (input) => { const o = await queue({ ...input, threadId: dialog.threadId }); setDialog(null); return o; }}
              onDiscard={() => setDialog(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

