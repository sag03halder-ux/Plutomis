"use client";

import { BotIcon, CheckCheckIcon, ChevronDownIcon, ClockIcon, HourglassIcon, InboxIcon, LayersIcon, PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { InboxCounts, InboxView } from "@/lib/api/inbox-api";
import { VIEWS, badgeText, countFor } from "@/lib/inbox-ui";
import { cn } from "@/lib/utils";

const ICONS: Record<InboxView, React.ComponentType<{ className?: string }>> = {
  needs_reply: InboxIcon,
  bot_drafts: BotIcon,
  waiting: HourglassIcon,
  snoozed: ClockIcon,
  done: CheckCheckIcon,
  all: LayersIcon,
};

interface Props {
  view: InboxView;
  counts: InboxCounts | undefined;
  onView: (v: InboxView) => void;
}

function Badge({ n, active, strong }: { n: number; active?: boolean; strong?: boolean }) {
  const t = badgeText(n);
  if (!t) return null;
  return (
    <span className={cn("ml-auto min-w-5 rounded-full px-1.5 text-center text-[11px] font-medium leading-5 tabular-nums", strong ? "bg-primary text-primary-foreground" : active ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground")}>{t}</span>
  );
}

/** The left rail of the desktop layout (1280 and wider). Collapses to icons; the collapsed state is a per-browser convenience. */
export function ViewsRail({ view, counts, onView, collapsed, onToggle, footer }: Props & { collapsed: boolean; onToggle: () => void; footer?: React.ReactNode }) {
  return (
    <nav aria-label="Inbox views" data-tour="inbox-views" className={cn("flex shrink-0 flex-col border-r bg-card/50 transition-[width] duration-150", collapsed ? "w-14" : "w-56")}>
      <div className={cn("flex items-center px-3 pb-1 pt-3", collapsed ? "justify-center" : "justify-between")}>
        {!collapsed && <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Inbox</h2>}
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" onClick={onToggle} aria-label={collapsed ? "Expand views" : "Collapse views"} className="flex size-7 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
              {collapsed ? <PanelLeftOpenIcon className="size-4" /> : <PanelLeftCloseIcon className="size-4" />}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{collapsed ? "Expand" : "Collapse"}</TooltipContent>
        </Tooltip>
      </div>
      <ul className="space-y-0.5 px-2 py-1">
        {VIEWS.map((v) => {
          const Icon = ICONS[v.id];
          const active = v.id === view;
          const n = countFor(counts, v.id);
          const row = (
            <button
              type="button"
              onClick={() => onView(v.id)}
              aria-current={active ? "page" : undefined}
              className={cn("flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring", collapsed && "justify-center px-0", active ? "bg-primary/10 font-medium text-primary" : "text-foreground/80 hover:bg-accent")}
            >
              <Icon className="size-4 shrink-0" />
              {!collapsed && (
                <>
                  <span className="truncate">{v.label}</span>
                  <Badge n={n} active={active} strong={v.id === "needs_reply" || v.id === "bot_drafts"} />
                  <Kbd className="hidden border-0 bg-transparent px-0 text-[10px] opacity-0 group-hover:opacity-100">{v.key}</Kbd>
                </>
              )}
              {collapsed && n > 0 && <span aria-hidden className="absolute ml-5 mt-[-14px] size-2 rounded-full bg-primary" />}
            </button>
          );
          return (
            <li key={v.id} className="relative">
              {collapsed ? (
                <Tooltip>
                  <TooltipTrigger asChild>{row}</TooltipTrigger>
                  <TooltipContent side="right">{v.label}{n > 0 ? ` (${n})` : ""}</TooltipContent>
                </Tooltip>
              ) : row}
            </li>
          );
        })}
      </ul>
      <div className="mt-auto p-2">{footer}</div>
    </nav>
  );
}

/** 1024 to 1279: the views fold into a dropdown above the list. */
export function ViewsDropdown({ view, counts, onView }: Props) {
  const current = VIEWS.find((v) => v.id === view)!;
  const Icon = ICONS[view];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" data-tour="inbox-views" className="h-9 gap-2 px-2 text-sm font-semibold" aria-label={`View: ${current.label}`}>
          <Icon className="size-4 text-primary" />
          {current.label}
          <Badge n={countFor(counts, view)} active />
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60">
        {VIEWS.map((v) => {
          const I = ICONS[v.id];
          return (
            <DropdownMenuItem key={v.id} onSelect={() => onView(v.id)} className="gap-2.5">
              <I className="size-4" />
              <span>{v.label}</span>
              <Badge n={countFor(counts, v.id)} />
              <Kbd className="ml-1">{v.key}</Kbd>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Under 768: a segmented control with counts that scrolls sideways when it must. */
export function ViewsSegmented({ view, counts, onView }: Props) {
  return (
    <div role="tablist" aria-label="Inbox views" data-tour="inbox-views" className="flex gap-1 overflow-x-auto px-3 py-2 [scrollbar-width:none]">
      {VIEWS.map((v) => {
        const active = v.id === view;
        const t = badgeText(countFor(counts, v.id));
        return (
          <button
            key={v.id}
            role="tab"
            aria-selected={active}
            type="button"
            onClick={() => onView(v.id)}
            className={cn("flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-colors", active ? "border-primary/30 bg-primary/10 font-medium text-primary" : "border-transparent bg-muted/60 text-foreground/80")}
          >
            {v.label}
            {t && <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", active ? "bg-primary text-primary-foreground" : "bg-background text-muted-foreground")}>{t}</span>}
          </button>
        );
      })}
    </div>
  );
}
