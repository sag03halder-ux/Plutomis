import type { ReactNode } from "react";
import { Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { InlineNotice } from "@/components/campaigns/targeting";
import LeadAvatar from "@/components/leads/LeadAvatar";
import LeadScore from "@/components/leads/LeadScore";
import StatusPill from "@/components/leads/StatusPill";
import { cn } from "@/lib/utils";
import { emptyPeopleCopy } from "./sheet-model";

export type PersonRow = Record<string, unknown>;

const COLS = "md:grid-cols-[minmax(0,2.4fr)_minmax(0,1.3fr)_4.5rem_7.5rem_6rem]";

function rowName(lead: PersonRow): string {
  return (lead.firstName && lead.lastName ? `${lead.firstName} ${lead.lastName}` : (lead.fullName || lead.name || "Unknown")) as string;
}

/**
 * The People tab of a list. A table on a tablet or desktop, stacked rows on a phone; the same rows, the same paging (50 at a
 * time, the next batch loads when the end scrolls into view), the same drawer on click. Loading keeps the table shape, an
 * error says so and offers Retry, an empty list says what to do for this kind of list.
 */
export function PeopleTab({
  leads,
  total,
  loading,
  loadingMore,
  loadError,
  hasMore,
  sheetType,
  onOpen,
  onRetry,
  onLoadMore,
  onAdd,
  listRef,
  sentinelRef,
  canAdd = true,
}: {
  leads: PersonRow[];
  total: number;
  loading: boolean;
  loadingMore: boolean;
  loadError: string | null;
  hasMore: boolean;
  sheetType: string;
  onOpen: (lead: PersonRow) => void;
  onRetry: () => void;
  onLoadMore: () => void;
  onAdd: () => void;
  listRef: (node: HTMLDivElement | null) => void;
  sentinelRef: (node: HTMLDivElement | null) => void;
  canAdd?: boolean;
}) {
  const empty = emptyPeopleCopy(sheetType);
  let body: ReactNode;
  if (loading) {
    body = (
      <ul aria-busy="true" aria-label="Loading people" className="divide-y">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <li key={i} className="flex items-center gap-3 px-4 py-3 md:px-5">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-1/3" />
              <Skeleton className="h-3 w-1/2" />
            </div>
            <Skeleton className="hidden h-5 w-12 md:block" />
            <Skeleton className="hidden h-5 w-20 md:block" />
          </li>
        ))}
      </ul>
    );
  } else if (leads.length === 0) {
    body = loadError ? null : (
      <div className="flex flex-col items-center px-6 py-14 text-center">
        <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="size-5" />
        </span>
        <h4 className="mt-3 text-base font-semibold">{empty.title}</h4>
        <p className="mt-1 max-w-sm text-sm text-muted-foreground">{empty.body}</p>
        {canAdd && (
          <Button className="mt-4 max-sm:h-11" onClick={onAdd}>
            {empty.action}
          </Button>
        )}
      </div>
    );
  } else {
    body = (
      <div ref={listRef} className="max-h-[70vh] overflow-y-auto overscroll-contain" data-testid="lead-sheet-lead-list">
        <div aria-hidden className={cn("sticky top-0 z-10 hidden gap-4 border-b bg-card/95 px-5 py-2 text-xs font-medium text-muted-foreground backdrop-blur md:grid", COLS)}>
          <span>Person</span>
          <span>Company</span>
          <span>Score</span>
          <span>Status</span>
          <span>Added</span>
        </div>
        <ul className="divide-y">
          {leads.map((lead) => {
            const status = (lead.connectionStatus || lead.status || "pending") as string;
            const name = rowName(lead);
            const title = (lead.title || lead.headline || lead.occupation || "") as string;
            const company = (lead.company || "") as string;
            const picUrl = (lead.profile_picture_url || "") as string;
            const importedAt = (lead.importedAt || "") as string;
            const added = importedAt ? new Date(importedAt).toLocaleDateString() : "";
            return (
              <li key={lead.id as string}>
                <div
                  role="button"
                  tabIndex={0}
                  aria-label={`Open ${name}`}
                  onClick={() => onOpen(lead)}
                  onKeyDown={(e) => {
                    if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) {
                      e.preventDefault();
                      onOpen(lead);
                    }
                  }}
                  className={cn(
                    "grid min-h-16 cursor-pointer items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors hover:bg-accent/50 md:px-5",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    COLS,
                  )}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <LeadAvatar name={name} src={picUrl} className="size-10" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{name}</p>
                      {title && <p className="line-clamp-2 break-words text-xs text-muted-foreground">{title}</p>}
                      <p className="truncate text-xs text-muted-foreground md:hidden">{[company, added].filter(Boolean).join(" · ")}</p>
                    </div>
                  </div>
                  <p className="hidden min-w-0 truncate text-sm text-muted-foreground md:block" title={company}>
                    {company || "–"}
                  </p>
                  <div className="hidden md:block">
                    <LeadScore score={lead.total_score} grade={lead.score_grade as string | undefined} />
                  </div>
                  <div className="hidden md:block">
                    <StatusPill status={(lead.status as string) || status} />
                  </div>
                  <p className="hidden text-xs tabular-nums text-muted-foreground md:block">{added || "–"}</p>
                  <div className="flex items-center gap-2 md:hidden">
                    <LeadScore score={lead.total_score} grade={lead.score_grade as string | undefined} />
                    <StatusPill status={(lead.status as string) || status} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
        {hasMore && (
          <div ref={sentinelRef} className="flex items-center justify-center border-t py-3 text-xs text-muted-foreground">
            {loadingMore ? (
              <span className="flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> Loading more leads…
              </span>
            ) : loadError ? null : (
              <Button variant="ghost" size="sm" onClick={onLoadMore} className="max-sm:h-11">
                Load more
              </Button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <section aria-labelledby="people-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 p-4 md:px-5">
        <h3 id="people-title" className="text-base font-semibold leading-6">
          People ({total.toLocaleString()})
        </h3>
        {total > 0 && !loading && (
          <p className="text-sm text-muted-foreground tabular-nums">
            Open a person for their details, score and history.
          </p>
        )}
      </header>
      {loadError && (
        <div className="px-4 pb-3 md:px-5">
          <InlineNotice tone="danger" title="Could not load people" action={<Button variant="outline" size="sm" onClick={onRetry} className="max-sm:h-11">Retry</Button>}>
            {loadError}
          </InlineNotice>
        </div>
      )}
      <div className={cn(!loading && leads.length > 0 && "border-t")}>{body}</div>
      {total > 0 && (
        <p className="border-t px-4 py-3 text-sm text-muted-foreground md:px-5" data-testid="lead-sheet-showing">
          Showing {leads.length} of {total} leads{hasMore ? " · scroll for more" : ""}
        </p>
      )}
    </section>
  );
}
