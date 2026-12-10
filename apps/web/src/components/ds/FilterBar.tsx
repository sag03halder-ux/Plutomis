"use client";

import { useEffect, useState, type ReactNode } from "react";
import { CheckIcon, ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface FilterOption {
  value: string;
  label: string;
  count?: number;
}

export interface FilterDef {
  key: string;
  label: string;
  options: FilterOption[];
  /** Single value (a status) or several (tags). Default: single. */
  multiple?: boolean;
}

/** Values by filter key: one string, or a list for multiple filters. Empty means "any". */
export type FilterValues = Record<string, string | string[] | undefined>;

const asList = (v: string | string[] | undefined): string[] => (Array.isArray(v) ? v : v ? [v] : []);

/** Applied filters as { key, label, valueLabel } for the chips under the bar. */
export function activeFilters(defs: FilterDef[], values: FilterValues) {
  return defs.flatMap((d) =>
    asList(values[d.key]).map((value) => ({ key: d.key, value, label: d.label, valueLabel: d.options.find((o) => o.value === value)?.label ?? value })),
  );
}

/**
 * Search first, then up to three filters, then the page's own controls (`trailing`). Applied filters show as chips under
 * the bar with "Clear all". Keep the state in the URL (`useSearchParams`) so a view can be shared and survives a refresh.
 */
export function FilterBar({
  search,
  onSearchChange,
  searchPlaceholder = "Search",
  searchLabel,
  filters = [],
  values = {},
  onChange,
  trailing,
  className,
}: {
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;
  searchLabel?: string;
  filters?: FilterDef[];
  values?: FilterValues;
  onChange?: (next: FilterValues) => void;
  trailing?: ReactNode;
  className?: string;
}) {
  const chips = activeFilters(filters, values);
  const set = (key: string, next: string[], multiple?: boolean) => onChange?.({ ...values, [key]: multiple ? next : next[0] });
  const remove = (key: string, value: string) => {
    const def = filters.find((f) => f.key === key);
    set(key, asList(values[key]).filter((v) => v !== value), def?.multiple);
  };
  const clearAll = () => {
    const cleared: FilterValues = { ...values };
    for (const f of filters) cleared[f.key] = f.multiple ? [] : undefined;
    onChange?.(cleared);
    onSearchChange?.("");
  };
  const anyActive = chips.length > 0 || !!search;

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        {onSearchChange && <SearchField value={search ?? ""} onChange={onSearchChange} placeholder={searchPlaceholder} label={searchLabel ?? searchPlaceholder} />}
        {filters.map((f) => (
          <FilterMenu key={f.key} def={f} selected={asList(values[f.key])} onSelect={(next) => set(f.key, next, f.multiple)} />
        ))}
        {anyActive && (
          <Button variant="ghost" size="sm" onClick={clearAll}>
            Clear all
          </Button>
        )}
        {trailing && <div className="ml-auto flex items-center gap-2">{trailing}</div>}
      </div>
      {chips.length > 0 && (
        <ul className="flex flex-wrap items-center gap-1.5" aria-label="Applied filters">
          {chips.map((c) => (
            <li key={`${c.key}:${c.value}`} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 pl-2.5 pr-1 text-xs">
              <span className="text-muted-foreground">{c.label}:</span>
              <span className="font-medium">{c.valueLabel}</span>
              <button type="button" onClick={() => remove(c.key, c.value)} aria-label={`Remove filter ${c.label}: ${c.valueLabel}`} className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground">
                <XIcon className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Search box that reports changes after a short pause so a page can filter or fetch as the user types. */
export function SearchField({ value, onChange, placeholder, label, delay = 250, className }: { value: string; onChange: (v: string) => void; placeholder?: string; label?: string; delay?: number; className?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    if (draft === value) return;
    const t = setTimeout(() => onChange(draft), delay);
    return () => clearTimeout(t);
  }, [draft, value, delay, onChange]);
  return (
    <div className={cn("relative w-full sm:w-72", className)}>
      <SearchIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input type="search" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={placeholder} aria-label={label ?? placeholder} className="pl-8" />
    </div>
  );
}

function FilterMenu({ def, selected, onSelect }: { def: FilterDef; selected: string[]; onSelect: (next: string[]) => void }) {
  const toggle = (value: string) => {
    if (def.multiple) onSelect(selected.includes(value) ? selected.filter((v) => v !== value) : [...selected, value]);
    else onSelect(selected[0] === value ? [] : [value]);
  };
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className={cn(selected.length > 0 && "border-primary/50 bg-primary/5")}>
          {def.label}
          {selected.length > 0 && <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">{selected.length}</span>}
          <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1">
        <ul role="listbox" aria-label={def.label} aria-multiselectable={def.multiple || undefined}>
          {def.options.map((o) => {
            const on = selected.includes(o.value);
            return (
              <li key={o.value} role="option" aria-selected={on}>
                <button type="button" onClick={() => toggle(o.value)} className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent">
                  <span className="flex size-4 items-center justify-center">{on && <CheckIcon aria-hidden className="size-4 text-primary" />}</span>
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.count !== undefined && <span className="text-xs tabular-nums text-muted-foreground">{o.count}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
