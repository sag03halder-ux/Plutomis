import type { ReactNode } from "react";
import { Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { showingText } from "./targeting-model";
import { cn } from "@/lib/utils";

/**
 * The preview of what a search found. It owns the frame only: the header (title, count, select all), a list slot for rows,
 * the loading skeleton, the empty state, the footer ("Showing 50 of 12,400", Load more) and a selection bar that sticks to
 * the bottom of the screen while rows are ticked. The caller passes rows and keeps all state.
 */
export function ResultsPanel({
  title = "Results",
  loading,
  empty,
  emptyTitle = "Nothing to preview yet",
  emptyBody = "Set a filter and the people it finds appear here.",
  emptyIcon,
  total,
  shown,
  selectedCount,
  allSelected,
  onToggleAll,
  onClearSelection,
  hasMore,
  loadingMore,
  onLoadMore,
  selectionActions,
  children,
  className,
  scrollClassName,
}: {
  title?: string;
  /** First load, nothing on screen yet. */
  loading?: boolean;
  /** Not loading, no rows. */
  empty?: boolean;
  emptyTitle?: string;
  emptyBody?: ReactNode;
  emptyIcon?: ReactNode;
  total?: number | null;
  shown: number;
  selectedCount: number;
  allSelected: boolean;
  onToggleAll: () => void;
  onClearSelection: () => void;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  /** Buttons for the selection bar (Import). */
  selectionActions?: ReactNode;
  children: ReactNode;
  className?: string;
  scrollClassName?: string;
}) {
  const showHead = !loading && !empty;
  return (
    <section aria-labelledby="results-title" className={cn("min-w-0 rounded-xl border bg-card text-card-foreground", className)}>
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 md:px-5">
        <div className="min-w-0">
          <h3 id="results-title" className="text-base font-semibold leading-6">
            {title}
          </h3>
          {showHead && (
            <p className="text-sm text-muted-foreground tabular-nums" data-testid="results-showing">
              {showingText(shown, total)}
            </p>
          )}
        </div>
        {showHead && (
          <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm max-sm:min-h-11">
            <Checkbox checked={allSelected} onCheckedChange={onToggleAll} aria-label={allSelected ? "Deselect all results" : "Select all results"} />
            {allSelected ? "Deselect all" : "Select all"}
          </label>
        )}
      </header>

      {loading ? (
        <ul className="divide-y border-t" aria-busy="true" aria-label="Loading results">
          {[0, 1, 2, 3, 4].map((i) => (
            <li key={i} className="flex items-center gap-3 px-5 py-3">
              <Skeleton className="size-4 rounded-sm" />
              <Skeleton className="size-10 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-1/2" />
              </div>
            </li>
          ))}
        </ul>
      ) : empty ? (
        <div className="flex flex-col items-center border-t px-6 py-12 text-center">
          <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            {emptyIcon ?? <SearchIcon className="size-5" />}
          </span>
          <p className="mt-3 text-base font-semibold">{emptyTitle}</p>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">{emptyBody}</p>
        </div>
      ) : (
        <>
          <ul className={cn("divide-y border-t px-1 py-1", scrollClassName)} aria-label="Search results">
            {children}
          </ul>
          {(hasMore || shown > 0) && (
            <footer className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3 md:px-5">
              <span className="text-xs text-muted-foreground tabular-nums">{showingText(shown, total)}</span>
              {hasMore && (
                <Button type="button" variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore} className="max-sm:h-11">
                  {loadingMore && <Loader2Icon className="animate-spin motion-reduce:animate-none" aria-hidden />}
                  Load more results
                </Button>
              )}
            </footer>
          )}
        </>
      )}

      {selectedCount > 0 && (
        <div
          role="region"
          aria-label="Selection"
          className="sticky bottom-3 z-10 mx-3 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-popover px-3 py-2 text-popover-foreground shadow-lg"
        >
          <p className="text-sm font-medium tabular-nums" aria-live="polite">
            {selectedCount.toLocaleString("en-US")} selected
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClearSelection} className="max-sm:h-11">
              <XIcon aria-hidden /> Clear
            </Button>
            {selectionActions}
          </div>
        </div>
      )}
    </section>
  );
}
