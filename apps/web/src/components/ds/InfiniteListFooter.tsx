import { useEffect, useRef } from "react";
import { AlertCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface InfiniteListFooterProps {
  /** rows on screen */
  loaded: number;
  /** the server's count of every row, when it says */
  total?: number | null;
  hasMore: boolean;
  isLoadingMore?: boolean;
  /** the next page failed: the loaded rows stay and Retry appears */
  failed?: boolean;
  errorMessage?: string;
  onLoadMore: () => void;
  /** Retry after a failed page. Defaults to onLoadMore. */
  onRetry?: () => void;
  /** what the rows are, plural: "investors" */
  noun: string;
  /** a scrolling box that holds the list, when it is not the page */
  root?: Element | null;
  /** a footer inside a narrow column: shorter, same states */
  compact?: boolean;
  /** the line at the end of the list */
  endText?: string;
}

/**
 * The end of every list that loads as you scroll. An invisible sentinel asks for the next page when it comes within 400px of the screen (it is
 * rebuilt after every page, so a list that does not fill the screen keeps loading, and it pauses on an error so a failing request is not hammered).
 * The Load more button is always there while more exist: it is the way for the keyboard and for a browser without IntersectionObserver.
 * The footer keeps one height in every state, so the rows above never jump.
 */
export function InfiniteListFooter({ loaded, total, hasMore, isLoadingMore = false, failed = false, errorMessage, onLoadMore, onRetry, noun, root = null, compact = false, endText = "You have reached the end of the list." }: InfiniteListFooterProps) {
  const sentinel = useRef<HTMLDivElement>(null);
  const more = useRef(onLoadMore);
  more.current = onLoadMore;

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore || isLoadingMore || failed || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) more.current(); }, { root, rootMargin: "0px 0px 400px 0px" });
    io.observe(node);
    return () => io.disconnect();
  }, [hasMore, isLoadingMore, failed, loaded, root]);

  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 text-sm", compact ? "min-h-12 py-2" : "min-h-16 py-3")} data-testid="list-footer">
      <div ref={sentinel} aria-hidden className="h-px w-full" data-testid="list-sentinel" />
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-2 text-muted-foreground">
          <span className="inline-flex items-center gap-1.5"><AlertCircle className="size-4 text-destructive" aria-hidden />{errorMessage ? `Could not load more ${noun}: ${errorMessage}` : `Could not load more ${noun}.`}</span>
          <Button variant="outline" size="sm" onClick={onRetry ?? onLoadMore} className="max-sm:h-11">Retry</Button>
        </div>
      ) : isLoadingMore ? (
        <p role="status" className="inline-flex items-center gap-2 text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Loading more {noun}</p>
      ) : hasMore ? (
        <>
          <p className="text-muted-foreground" aria-live="polite">Showing {loaded.toLocaleString()}{total != null && total > loaded ? ` of ${total.toLocaleString()}` : ""}</p>
          <Button variant="outline" onClick={onLoadMore} className="max-sm:h-11 max-sm:w-full">Load more</Button>
        </>
      ) : loaded > 0 ? (
        <p className="text-muted-foreground" data-testid="list-end">{endText}</p>
      ) : null}
    </div>
  );
}
