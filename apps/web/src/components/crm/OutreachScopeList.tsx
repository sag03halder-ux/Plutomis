"use client";

/**
 * The two filter options of the Outreach view: a switch between "Lead sheets" and "Campaigns", and under it the names of
 * the chosen kind with their lead counts. A name is a single-select filter: click to show only that lead sheet's or campaign's
 * leads, click it again to clear. The list scrolls and is searchable when it is long. Its state lives in the URL
 * (see outreach-state.ts); the server decides what a selection means (api-server services/crm/lead-scope.ts).
 *
 * `OutreachScopeList` goes in the left rail under "All people"; `OutreachScopeMenu` is the same list in a popover for the
 * narrow layout where the rail is collapsed.
 */

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Check, ChevronDown, ListFilter, Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import { useListOptions } from "@/hooks/useCrm";
import { toggleScope, type OutreachParams, type ScopeBy } from "@/components/crm/outreach-state";
import { cn } from "@/lib/utils";

export type ScopeValue = Pick<OutreachParams, "campaign" | "sheet" | "by">;

interface Props {
  value: ScopeValue;
  onChange: (patch: Partial<ScopeValue>) => void;
  className?: string;
  /** A small title above the switch (the rail shows one so the filter is easy to find; the popover has its button instead). */
  heading?: string;
}

/** "lead sheet" or "campaign", for sentences. */
export const scopeKindLabel = (by: ScopeBy) => (by === "campaigns" ? "campaign" : "lead sheet");

/** Search box from this many names on. */
export const SEARCH_FROM = 8;

const OPTIONS: Array<{ value: ScopeBy; label: string }> = [
  { value: "sheets", label: "Lead sheets" },
  { value: "campaigns", label: "Campaigns" },
];

export interface ScopeItem {
  id: string;
  name: string;
  count: number;
  active?: boolean;
}

/** The names the rail lists for one option, filtered by the search text. Pure, so it is tested. */
export function scopeItems(
  data: { lists: Array<{ id: string; name: string; lead_count: number }>; campaigns?: Array<{ id: string; name: string; status: string; lead_count: number }> } | undefined,
  by: ScopeBy,
  search = "",
): ScopeItem[] {
  const items: ScopeItem[] =
    by === "campaigns"
      ? (data?.campaigns ?? []).map((c) => ({ id: c.id, name: c.name, count: c.lead_count, active: c.status === "active" }))
      : (data?.lists ?? []).map((l) => ({ id: l.id, name: l.name, count: l.lead_count }));
  const q = search.trim().toLowerCase();
  return q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
}

const n = (v: number) => v.toLocaleString();

export function OutreachScopeList({ value, onChange, className, heading }: Props) {
  const options = useListOptions();
  const [search, setSearch] = useState("");
  const all = useMemo(() => scopeItems(options.data, value.by), [options.data, value.by]);
  const items = useMemo(() => scopeItems(options.data, value.by, search), [options.data, value.by, search]);
  const selected = value.by === "campaigns" ? value.campaign : value.sheet;

  // A name that was deleted since a link or a saved view was made is dropped instead of failing the page with a 404.
  useEffect(() => {
    if (!options.data || options.data.truncated || !selected || (value.by === "campaigns" && !options.data.campaigns)) return;
    const known = scopeItems(options.data, value.by);
    if (!known.some((i) => i.id === selected)) {
      onChange({ campaign: null, sheet: null });
      toast.info(`The ${value.by === "campaigns" ? "campaign" : "lead sheet"} in this link no longer exists and was removed from the filters.`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.data, selected, value.by]);

  const switchTo = (by: ScopeBy) => {
    if (by === value.by) return;
    setSearch("");
    // a selection belongs to its option: switching shows the other names and clears the filter
    onChange({ by, campaign: null, sheet: null });
  };

  return (
    <div className={cn("space-y-2", className)}>
      {heading && <h3 className="px-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{heading}</h3>}
      <div role="tablist" aria-label="Filter by" className="grid grid-cols-2 gap-0.5 rounded-lg bg-muted p-0.5">
        {OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={value.by === o.value}
            onClick={() => switchTo(o.value)}
            className={cn(
              "rounded-md px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              value.by === o.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>

      {all.length >= SEARCH_FROM && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={value.by === "campaigns" ? "Find a campaign" : "Find a lead sheet"} aria-label={value.by === "campaigns" ? "Find a campaign" : "Find a lead sheet"} className="h-8 pl-7 text-xs" />
        </div>
      )}

      {options.isLoading ? (
        <div className="space-y-1.5 px-1" aria-busy="true">
          {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-6 w-full" />)}
        </div>
      ) : options.isError ? (
        <div className="space-y-2 px-1 py-2 text-center" role="alert">
          <p className="flex items-center justify-center gap-1.5 text-xs text-destructive"><AlertCircle className="size-3.5" /> Could not load the names.</p>
          <Button variant="outline" size="sm" className="h-7" onClick={() => options.refetch()}>Retry</Button>
        </div>
      ) : all.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">{value.by === "campaigns" ? "No campaigns yet." : "No lead sheets yet. Import leads on the Leads page."}</p>
      ) : items.length === 0 ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">Nothing with that name.</p>
      ) : (
        <ul className="max-h-[min(20rem,45vh)] space-y-0.5 overflow-y-auto overscroll-contain pr-0.5" aria-label={value.by === "campaigns" ? "Campaigns" : "Lead sheets"}>
          {items.map((i) => {
            const on = i.id === selected;
            return (
              <li key={i.id}>
                <button
                  type="button"
                  aria-pressed={on}
                  title={i.name}
                  onClick={() => onChange(toggleScope(value, value.by, i.id))}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "bg-primary/10 font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  {on && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
                  <span className="min-w-0 flex-1 truncate">{i.name}</span>
                  {i.active && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-500" title="This campaign is running">
                      <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                      Active
                    </span>
                  )}
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground" title={`${n(i.count)} ${i.count === 1 ? "lead" : "leads"}`}>{n(i.count)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {options.data?.truncated && <p className="px-2 text-[11px] text-muted-foreground">Only the first names are shown. Search to narrow them.</p>}
    </div>
  );
}

/** The same list in a popover, for the narrow layout. The button names the selection. */
export function OutreachScopeMenu({ value, onChange }: Omit<Props, "className">) {
  const options = useListOptions();
  const selected = value.by === "campaigns" ? value.campaign : value.sheet;
  const name = selected ? scopeItems(options.data, value.by).find((i) => i.id === selected)?.name : null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 max-w-[14rem]" aria-label={name ? `${value.by === "campaigns" ? "Campaign" : "Lead sheet"}: ${name}` : "Filter by lead sheet or campaign"}>
          <ListFilter />
          <span className="truncate">{name ?? "Lead sheet or campaign"}</span>
          <ChevronDown className="opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
        <OutreachScopeList value={value} onChange={onChange} />
      </PopoverContent>
    </Popover>
  );
}

/** The selection as a removable chip above the table (All people), so it is clear why the list is shorter. */
export function ScopeChip({ by, name, onClear }: { by: ScopeBy; name: string | null; onClear: () => void }) {
  const kind = by === "campaigns" ? "Campaign" : "Lead sheet";
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border bg-muted/50 py-1 pl-3 pr-1 text-sm">
      <span className="text-muted-foreground">{kind}:</span>
      <span className="min-w-0 truncate font-medium">{name ?? "Selected"}</span>
      <button
        type="button"
        onClick={onClear}
        aria-label={`Remove the ${kind.toLowerCase()} filter`}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </span>
  );
}
