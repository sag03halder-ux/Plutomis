"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { cn } from "@/lib/utils";
import { CountChip } from "./StatusBadge";

export interface RouteTab {
  label: string;
  to: string;
  /** Marks this tab current. The page decides (usually by pathname), so nested pages stay inside their tab. */
  active: boolean;
  count?: number;
}

/**
 * Underline tabs where each tab is a link: sections of a page or a suite (Campaign detail, Settings, Content). On a phone the
 * bar scrolls sideways and keeps the active tab in view.
 */
export function RouteTabs({ tabs, label, className }: { tabs: RouteTab[]; label: string; className?: string }) {
  const nav = useRef<HTMLElement>(null);
  const activeKey = tabs.find((t) => t.active)?.to;
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView?.({ inline: "center", block: "nearest" });
  }, [activeKey]);
  return (
    <nav ref={nav} aria-label={label} className={cn("-mb-px flex gap-1 overflow-x-auto border-b", className)}>
      {tabs.map((t) => (
        <Link
          key={t.to}
          to={t.to}
          aria-current={t.active ? "page" : undefined}
          className={cn(
            "inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
            t.active ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
          {t.count !== undefined && <CountChip>{t.count}</CountChip>}
        </Link>
      ))}
    </nav>
  );
}

export interface SegmentOption {
  value: string;
  label: ReactNode;
  count?: number;
}

/**
 * Pill chips with counts for filtering one dataset (status of posts, channel of the inbox, the 7 or 30 day range).
 * One value is selected; the selected pill is the secondary fill with strong text, never a dark pill.
 */
export function SegmentedFilter({ options, value, onChange, label, className }: { options: SegmentOption[]; value: string; onChange: (value: string) => void; label: string; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-lg bg-muted p-1", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors",
              on ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
            {o.count !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{o.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export interface SavedView {
  id: string;
  label: string;
  count?: number;
}

/**
 * Saved views of a large list ("All people", "No reply in 14 days"): underline tabs that switch a named filter set. The page
 * owns what a view means; `trailing` is where "Save view" or "Edit views" goes.
 */
export function SavedViewTabs({ views, activeId, onSelect, label = "Saved views", trailing, className }: { views: SavedView[]; activeId: string; onSelect: (id: string) => void; label?: string; trailing?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-end justify-between gap-3 border-b", className)}>
      <div role="tablist" aria-label={label} className="-mb-px flex min-w-0 gap-1 overflow-x-auto">
        {views.map((v) => {
          const on = v.id === activeId;
          return (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onSelect(v.id)}
              className={cn(
                "inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2 text-sm font-medium transition-colors",
                on ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {v.label}
              {v.count !== undefined && <CountChip>{v.count}</CountChip>}
            </button>
          );
        })}
      </div>
      {trailing && <div className="shrink-0 pb-1">{trailing}</div>}
    </div>
  );
}
