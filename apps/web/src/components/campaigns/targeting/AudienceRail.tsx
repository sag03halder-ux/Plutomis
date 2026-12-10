import type { ReactNode } from "react";
import { Loader2Icon, SearchIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { audienceHeadline, filterCountLabel, type AudienceState } from "./targeting-model";
import { ValueChip, type ChipTone } from "./ValueChip";
import { cn } from "@/lib/utils";

export interface RailFilter {
  id: string;
  label: string;
  tone?: ChipTone;
  onRemove?: () => void;
}

/**
 * The audience at a glance: how many people match (or "Not searched yet"), the filters that are set as chips you can take
 * off one by one, and the import controls underneath. Everything it shows comes from the screen's own state; it never
 * makes a number up.
 */
export function AudienceRail({
  state,
  total,
  loaded,
  filters = [],
  onClearAll,
  title = "Audience",
  emptyFiltersText = "No filters set yet.",
  headline,
  hideFilters = false,
  children,
  footer,
  className,
}: {
  state: AudienceState;
  total?: number | null;
  loaded?: number | null;
  filters?: RailFilter[];
  onClearAll?: () => void;
  title?: string;
  emptyFiltersText?: string;
  /** Replaces the computed number and caption (for sources that count something other than matches). */
  headline?: { value: string; caption: string };
  /** Leave out the Filters block (sources with no filters). */
  hideFilters?: boolean;
  /** The import controls: a count field and buttons. */
  children?: ReactNode;
  /** A line under the controls ("Will run 3 searches"). */
  footer?: ReactNode;
  className?: string;
}) {
  const head = headline ?? audienceHeadline({ state, total, loaded });
  const Icon = state === "searching" ? Loader2Icon : state === "idle" ? SearchIcon : UsersIcon;
  const big = state === "ready" || state === "error";
  return (
    <section aria-labelledby="audience-rail-title" className={cn("rounded-xl border bg-card text-card-foreground", className)}>
      <div className="p-4 md:p-5">
        <h3 id="audience-rail-title" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {title}
        </h3>
        <div className="mt-3 flex items-start gap-3" aria-live="polite" aria-busy={state === "searching"}>
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Icon className={cn("size-5", state === "searching" && "animate-spin motion-reduce:animate-none")} />
          </span>
          <div className="min-w-0">
            <p className={cn("font-semibold tabular-nums leading-tight", big ? "text-2xl" : "text-base")}>{head.value}</p>
            <p className="mt-1 text-sm text-muted-foreground">{head.caption}</p>
          </div>
        </div>
      </div>

      {!hideFilters && <div className="border-t p-4 md:p-5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-sm font-medium">{filters.length > 0 ? filterCountLabel(filters.length) : "Filters"}</h4>
          {filters.length > 0 && onClearAll && (
            <Button type="button" variant="ghost" size="sm" className="-mr-2 h-8 text-muted-foreground max-sm:h-11" onClick={onClearAll}>
              Clear all
            </Button>
          )}
        </div>
        {filters.length > 0 ? (
          <ul className="mt-2 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto" aria-label="Filters that are set">
            {filters.map((f) => (
              <li key={f.id} className="max-w-full">
                <ValueChip label={f.label} tone={f.tone} onRemove={f.onRemove} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">{emptyFiltersText}</p>
        )}
      </div>}

      {children && <div className="space-y-3 border-t p-4 md:p-5">{children}</div>}
      {footer && <div className="border-t px-4 py-3 text-xs text-muted-foreground md:px-5">{footer}</div>}
    </section>
  );
}
