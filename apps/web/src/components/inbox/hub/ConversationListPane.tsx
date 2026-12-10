"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertCircleIcon, ArchiveIcon, ArrowUpIcon, BellOffIcon, ClockIcon, FilterIcon, InboxIcon, MailIcon, MailOpenIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { AssignMenu, SnoozeMenuButton } from "@/components/inbox/hub/RowMenus";
import { ConversationRow, ROW_HEIGHT, type RowActions } from "@/components/inbox/hub/ConversationRow";
import { useInboxAccounts } from "@/hooks/useEmailInbox";
import { useLinkedInAccounts } from "@/hooks/useInbox";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { campaignsApi } from "@/lib/api/campaigns-api";
import type { InboxChannel, InboxItem, InboxView } from "@/lib/api/inbox-api";
import { VIEWS, windowRange } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

export interface Filters {
  channel: InboxChannel;
  campaign_id?: string;
  account_id?: string;
  assigned?: "me";
  hot?: boolean;
}
export const noFilters: Filters = { channel: "all" };
export const activeFilterCount = (f: Filters) => (f.channel !== "all" ? 1 : 0) + (f.campaign_id ? 1 : 0) + (f.account_id ? 1 : 0) + (f.assigned ? 1 : 0) + (f.hot ? 1 : 0);

export interface ListPaneHandle {
  focusSearch: () => void;
  scrollToTop: () => void;
}

interface Props extends RowActions {
  items: InboxItem[];
  view: InboxView;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  onRetry: () => void;
  onRefresh: () => void;
  hasMore: boolean;
  fetchingMore: boolean;
  onLoadMore: () => void;
  selectedId: string | null;
  checked: Set<string>;
  onOpen: (item: InboxItem) => void;
  onCheck: (item: InboxItem, range: boolean) => void;
  onClearChecked: () => void;
  onSelectAll: () => void;
  onBulk: (patch: { read?: boolean; archived?: boolean; snoozed_until?: string | null; assigned_to?: string | null }) => void;
  search: string;
  onSearch: (s: string) => void;
  filters: Filters;
  onFilters: (f: Filters) => void;
  canWrite: boolean;
  compact: boolean;
  /** a row above the search box: the view switcher and the tool buttons on mid sized screens */
  topRow?: React.ReactNode;
  /** a broken LinkedIn account banner and similar, above the rows */
  banner?: React.ReactNode;
  resetKey: string;
}

/** Items that arrived while the person is scrolled down wait behind a "N new" pill, so the list never jumps under the cursor. */
export function splitArrivals<T extends { id: string }>(items: T[], seen: Set<string>, scrolledDown: boolean): { shown: T[]; pending: number } {
  if (!scrolledDown || seen.size === 0) return { shown: items, pending: 0 };
  const shown = items.filter((i) => seen.has(i.id));
  return { shown, pending: items.length - shown.length };
}

function Skeletons() {
  return (
    <div aria-busy="true" aria-label="Loading conversations">
      {Array.from({ length: 9 }, (_, i) => (
        <div key={i} className="flex gap-3 border-b border-border/70 px-3 py-2.5" style={{ height: ROW_HEIGHT }}>
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex-1 space-y-2 pt-0.5">
            <div className="flex justify-between"><Skeleton className="h-3.5 w-1/3" /><Skeleton className="h-3 w-8" /></div>
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

function FilterPopover({ filters, onFilters }: { filters: Filters; onFilters: (f: Filters) => void }) {
  const { workspaceId } = useWorkspace();
  const li = useLinkedInAccounts();
  const email = useInboxAccounts();
  const camps = useQuery({ queryKey: ["inbox", workspaceId, "campaign-options"], queryFn: async () => ((await campaignsApi.list(workspaceId!)).data ?? []) as any[], enabled: !!workspaceId, staleTime: 5 * 60_000 });
  const n = activeFilterCount(filters);
  const accounts = [
    ...(li.data ?? []).map((a: any) => ({ id: a.id as string, name: (a.name || a.account_name || "LinkedIn") as string, kind: "LinkedIn" })),
    ...(email.data ?? []).map((a) => ({ id: a.id, name: a.name || a.email_address, kind: "Email" })),
  ];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className={cn("h-9 gap-1.5 px-2.5", n > 0 && "border-primary/40 text-primary")} aria-label="Filters">
          <FilterIcon className="size-3.5" />
          {n > 0 ? n : <span className="sr-only">Filters</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3">
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-muted-foreground">Channel</div>
          <ToggleGroup type="single" value={filters.channel} onValueChange={(v) => v && onFilters({ ...filters, channel: v as InboxChannel })} variant="outline" size="sm" className="w-full">
            <ToggleGroupItem value="all" className="flex-1 text-xs">All</ToggleGroupItem>
            <ToggleGroupItem value="linkedin" className="flex-1 text-xs">LinkedIn</ToggleGroupItem>
            <ToggleGroupItem value="email" className="flex-1 text-xs">Email</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">Campaign</span>
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={filters.campaign_id ?? ""} onChange={(e) => onFilters({ ...filters, campaign_id: e.target.value || undefined })}>
            <option value="">Any campaign</option>
            {(camps.data ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5">
          <span className="text-xs font-medium text-muted-foreground">LinkedIn account or mailbox</span>
          <select className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={filters.account_id ?? ""} onChange={(e) => onFilters({ ...filters, account_id: e.target.value || undefined })}>
            <option value="">Any account</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.kind})</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={!!filters.assigned} onCheckedChange={(v) => onFilters({ ...filters, assigned: v ? "me" : undefined })} />Assigned to me</label>
        <label className="flex items-center gap-2 text-sm"><Checkbox checked={!!filters.hot} onCheckedChange={(v) => onFilters({ ...filters, hot: !!v })} />Hot leads only</label>
        {n > 0 && <Button type="button" variant="ghost" size="sm" className="h-8 w-full" onClick={() => onFilters(noFilters)}>Clear filters</Button>}
      </PopoverContent>
    </Popover>
  );
}

export const ConversationListPane = forwardRef<ListPaneHandle, Props>(function ConversationListPane(props, ref) {
  const { items, view, loading, refreshing, error, onRetry, onRefresh, hasMore, fetchingMore, onLoadMore, selectedId, checked, onOpen, onCheck, onClearChecked, onSelectAll, onBulk, search, onSearch, filters, onFilters, canWrite, compact, topRow, banner, resetKey } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const anchor = useRef<string | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(600);
  const seen = useRef<Set<string>>(new Set());
  const [, bump] = useState(0);

  useImperativeHandle(ref, () => ({ focusSearch: () => searchRef.current?.focus(), scrollToTop: () => scroller.current?.scrollTo({ top: 0 }) }), []);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewport(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // a different view or filter starts a fresh list
  useEffect(() => {
    seen.current = new Set();
    scroller.current?.scrollTo({ top: 0 });
    setScrollTop(0);
    anchor.current = null;
  }, [resetKey]);

  const scrolledDown = scrollTop > ROW_HEIGHT * 1.5;
  const { shown, pending } = useMemo(() => splitArrivals(items, seen.current, scrolledDown), [items, scrolledDown, bumpless(seen.current.size)]);
  useEffect(() => {
    if (!scrolledDown) {
      let changed = false;
      for (const it of items) if (!seen.current.has(it.id)) { seen.current.add(it.id); changed = true; }
      if (changed) bump((n) => n + 1);
    }
  }, [items, scrolledDown]);

  const reveal = useCallback(() => {
    scroller.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  // keep the keyboard selection in view
  useEffect(() => {
    if (!selectedId || !scroller.current) return;
    const i = shown.findIndex((x) => x.id === selectedId);
    if (i < 0) return;
    const top = i * ROW_HEIGHT;
    const el = scroller.current;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_HEIGHT > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_HEIGHT - el.clientHeight;
  }, [selectedId, shown]);

  const total = shown.length;
  const { start, end } = windowRange(scrollTop, viewport, ROW_HEIGHT, total);

  const onScroll = (e: React.UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    setScrollTop(el.scrollTop);
    if (hasMore && !fetchingMore && el.scrollTop + el.clientHeight > total * ROW_HEIGHT - ROW_HEIGHT * 8) onLoadMore();
  };

  const anyChecked = checked.size > 0;
  const meta = VIEWS.find((v) => v.id === view)!;
  const openRow = useCallback((item: InboxItem, e: React.MouseEvent) => {
    if (e.shiftKey && anyChecked) { onCheck(item, true); return; }
    if (e.metaKey || e.ctrlKey) { onCheck(item, false); return; }
    onOpen(item);
  }, [anyChecked, onCheck, onOpen]);
  const checkRow = useCallback((item: InboxItem, e: React.MouseEvent | React.KeyboardEvent) => {
    onCheck(item, (e as React.MouseEvent).shiftKey === true);
    anchor.current = item.id;
  }, [onCheck]);

  const body = (() => {
    if (error && items.length === 0) {
      return (
        <Empty className="border-0 py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><AlertCircleIcon /></EmptyMedia>
            <EmptyTitle>The inbox did not load</EmptyTitle>
            <EmptyDescription>{error}</EmptyDescription>
          </EmptyHeader>
          <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
        </Empty>
      );
    }
    if (loading && items.length === 0) return <Skeletons />;
    if (items.length === 0) {
      const searching = search.trim() || activeFilterCount(filters) > 0;
      return (
        <Empty className="border-0 py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon">{searching ? <SearchIcon /> : view === "snoozed" ? <BellOffIcon /> : view === "done" ? <ArchiveIcon /> : view === "waiting" ? <ClockIcon /> : <InboxIcon />}</EmptyMedia>
            <EmptyTitle>{searching ? "Nothing matches" : meta.empty.title}</EmptyTitle>
            <EmptyDescription>{searching ? "Try another word, or clear the filters." : meta.empty.body}</EmptyDescription>
          </EmptyHeader>
          {searching && <Button size="sm" variant="outline" onClick={() => { onSearch(""); onFilters(noFilters); }}>Clear search and filters</Button>}
        </Empty>
      );
    }
    return (
      <div style={{ height: total * ROW_HEIGHT, position: "relative" }} role="listbox" aria-label="Conversations">
        {shown.slice(start, end).map((item, i) => (
          <div key={item.id} style={{ position: "absolute", top: (start + i) * ROW_HEIGHT, left: 0, right: 0, height: ROW_HEIGHT }}>
            <ConversationRow
              item={item}
              view={view}
              selected={item.id === selectedId}
              checked={checked.has(item.id)}
              anyChecked={anyChecked}
              canWrite={canWrite}
              compact={compact}
              onOpen={openRow}
              onCheck={checkRow}
              onArchive={props.onArchive}
              onSnooze={props.onSnooze}
              onToggleRead={props.onToggleRead}
              onAssign={props.onAssign}
            />
          </div>
        ))}
      </div>
    );
  })();

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-card" aria-label="Conversations">
      <div className="shrink-0 space-y-2 border-b p-2.5">
        {topRow}
        <div className="flex items-center gap-1.5">
          <div className="relative min-w-0 flex-1">
            <SearchIcon className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              value={search}
              onChange={(e) => onSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") { if (search) onSearch(""); else (e.target as HTMLInputElement).blur(); } }}
              placeholder="Search the inbox"
              aria-label="Search the inbox"
              className="h-9 pl-8 pr-7 text-sm"
            />
            {search && (
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground" onClick={() => onSearch("")} aria-label="Clear search"><XIcon className="size-3.5" /></button>
            )}
          </div>
          <FilterPopover filters={filters} onFilters={onFilters} />
          <Button type="button" variant="outline" size="icon" className="size-9 shrink-0" aria-label="Refresh" onClick={onRefresh}>
            <RefreshCwIcon className={cn("size-3.5", refreshing && "animate-spin")} />
          </Button>
        </div>
        {anyChecked && (
          <div className="flex flex-wrap items-center gap-1 rounded-md bg-primary/[0.07] px-2 py-1" role="toolbar" aria-label="Actions for the selected conversations">
            <Checkbox checked aria-label="Clear selection" onCheckedChange={onClearChecked} className="mr-1" />
            <span className="mr-1 text-xs font-medium">{checked.size} selected</span>
            {checked.size < items.length && <button type="button" className="text-xs text-primary underline-offset-2 hover:underline" onClick={onSelectAll}>Select all {items.length}</button>}
            {canWrite && (
              <div className="ml-auto flex items-center gap-0.5">
                <Button type="button" variant="ghost" size="sm" className="h-7 px-2" onClick={() => onBulk({ archived: true })}><ArchiveIcon className="mr-1 size-3.5" />Archive</Button>
                <SnoozeMenuButton compact onSnooze={(at) => onBulk({ snoozed_until: at ? at.toISOString() : null })}><ClockIcon className="size-3.5" /></SnoozeMenuButton>
                <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Mark read" title="Mark read" onClick={() => onBulk({ read: true })}><MailOpenIcon className="size-3.5" /></Button>
                <Button type="button" variant="ghost" size="icon" className="size-7" aria-label="Mark unread" title="Mark unread" onClick={() => onBulk({ read: false })}><MailIcon className="size-3.5" /></Button>
                <AssignMenu compact current={null} onAssign={(id) => onBulk({ assigned_to: id })} />
              </div>
            )}
          </div>
        )}
      </div>
      {banner}
      <div className="relative min-h-0 flex-1">
        {pending > 0 && (
          <button
            type="button"
            onClick={reveal}
            className="absolute left-1/2 top-2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow-md transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowUpIcon className="size-3" />
            {pending} new
          </button>
        )}
        <div ref={scroller} onScroll={onScroll} className="absolute inset-0 overflow-y-auto overscroll-contain" data-testid="conversation-scroller" data-tour="inbox-list">
          {body}
          {fetchingMore && <div className="py-3 text-center text-xs text-muted-foreground">Loading more</div>}
          {!hasMore && total > 8 && <div className="py-4 text-center text-xs text-muted-foreground">That is everything in {meta.label}</div>}
        </div>
      </div>
    </section>
  );
});

// useMemo dependency that changes when the seen set grows, without putting a mutable object in the list
function bumpless(n: number) {
  return n;
}
