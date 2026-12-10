"use client";

/**
 * The Activity tab: what Engagement did, newest first, grouped by day. Each row shows the post, the comment that was written and
 * the result. A skipped check says why in plain words, and repeated skips for the same reason are one row ("14 checks"). Filters
 * and cursor pagination run on the server (GET /feed-automation-activity). Comments post automatically; nothing here is a queue.
 */
import { safeLinkedInUrl } from "@/lib/safe-link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { AlertCircle, ExternalLink, Heart, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusPill, type Tone } from "@/components/campaigns/StatusPill";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { engagementApi, engagementKeys, type FeedAccountStatus, type FeedActivityItem, type FeedOutcome } from "@/lib/api/engagement-api";
import { PERIODS, dayHeading, reasonWords } from "@/lib/engagement";
import { relativeTime } from "@/lib/campaign-list";
import { Activity as ActivityIcon } from "lucide-react";

const OUTCOME_TONE: Record<FeedOutcome, Tone> = { posted: "success", skipped: "neutral", failed: "danger" };
const OUTCOME_LABEL: Record<FeedOutcome, string> = { posted: "Posted", skipped: "Skipped", failed: "Failed" };

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border bg-card px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-2xl font-semibold tabular-nums">{value}</p>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function CommentText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 160;
  return (
    <div className="min-w-0">
      <p className={`whitespace-pre-wrap break-words text-sm ${long && !open ? "line-clamp-2" : ""}`}>{text}</p>
      {long && (
        <button type="button" className="mt-0.5 text-xs text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? "Show less" : "Read the full comment"}
        </button>
      )}
    </div>
  );
}

function Row({ item }: { item: FeedActivityItem }) {
  const when = new Date(item.occurred_at);
  const time = when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const why = reasonWords(item.outcome, item.reason_code);
  return (
    <li className="grid gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.4fr)_9rem]">
      <time dateTime={item.occurred_at} title={when.toLocaleString()} className="text-sm tabular-nums text-muted-foreground">
        {time}
      </time>
      <div className="min-w-0">
        {item.post_author || item.post_excerpt ? (
          <>
            <p className="truncate text-sm font-medium">{item.post_author || "A post in your feed"}</p>
            {item.post_excerpt && <p className="line-clamp-2 break-words text-xs text-muted-foreground">{item.post_excerpt}</p>}
            {safeLinkedInUrl(item.post_url) && (
              <a href={safeLinkedInUrl(item.post_url) ?? undefined} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                View on LinkedIn <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </>
        ) : (
          <p className="text-sm text-muted-foreground" aria-label="No post">-</p>
        )}
      </div>
      <div className="min-w-0">
        {item.comment_text ? (
          <>
            <CommentText text={item.comment_text} />
            {item.liked && (
              <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                <Heart className="size-3" aria-hidden /> Also liked the post
              </p>
            )}
          </>
        ) : item.outcome === "failed" && item.error ? (
          <p className="break-words text-xs text-muted-foreground">{item.error}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-start gap-1.5 md:flex-col md:items-start">
        <StatusPill tone={OUTCOME_TONE[item.outcome]}>{OUTCOME_LABEL[item.outcome]}</StatusPill>
        {item.outcome !== "posted" && (
          <p className="text-xs text-muted-foreground">
            {why}
            {item.repeat_count > 1 ? `, ${item.repeat_count} checks` : ""}
          </p>
        )}
      </div>
    </li>
  );
}

export function EngagementActivity({
  settingsId,
  status,
  configured,
  onOpenSettings,
}: {
  settingsId: string | null;
  status: FeedAccountStatus | null;
  configured: boolean;
  onOpenSettings: () => void;
}) {
  const { workspaceId } = useWorkspace();
  const [outcome, setOutcome] = useState<"all" | FeedOutcome>("all");
  const [period, setPeriod] = useState("7");
  const [search, setSearch] = useState("");
  const q = useDebounced(search);
  const days = PERIODS.find((p) => p.value === period)?.days ?? null;
  const params = { settingsId: settingsId ?? undefined, outcome: outcome === "all" ? "" : outcome, days, q } as const;

  const query = useInfiniteQuery({
    queryKey: engagementKeys.activity(workspaceId, params),
    queryFn: ({ pageParam, signal }) => engagementApi.activity({ ...params, cursor: pageParam as string | null }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled: !!workspaceId && !!settingsId,
    staleTime: 15_000,
  });
  const items = useMemo(() => query.data?.pages.flatMap((p) => p.items) ?? [], [query.data]);
  const total = query.data?.pages[0]?.total ?? 0;
  const filtersOn = outcome !== "all" || !!q || period !== "7";
  const resetFilters = () => {
    setOutcome("all");
    setPeriod("7");
    setSearch("");
  };

  if (!configured || !settingsId) {
    return (
      <Empty className="rounded-lg border border-dashed py-14">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <ActivityIcon />
          </EmptyMedia>
          <EmptyTitle>Nothing to show yet</EmptyTitle>
          <EmptyDescription>Activity appears here once Engagement is set up and running. Set your limits and hours first.</EmptyDescription>
        </EmptyHeader>
        <Button onClick={onOpenSettings}>Set up engagement</Button>
      </Empty>
    );
  }

  // The day groups, newest first (the server already sorts).
  const groups: Array<{ heading: string; rows: FeedActivityItem[] }> = [];
  for (const it of items) {
    const heading = dayHeading(it.occurred_at);
    const last = groups[groups.length - 1];
    if (last && last.heading === heading) last.rows.push(it);
    else groups.push({ heading, rows: [it] });
  }

  return (
    <div className="space-y-4">
      {status && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="Today" value={`${status.comments_today} of ${status.daily_limit}`} hint="comments" />
          <Tile label="Posted, last 7 days" value={String(status.week.posted)} />
          <Tile label="Skipped, last 7 days" value={String(status.week.skipped)} hint="checks with nothing to do" />
          <Tile label="Failed, last 7 days" value={String(status.week.failed)} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search comments and authors" className="h-9 pl-8" aria-label="Search comments and authors" />
        </div>
        <Select value={outcome} onValueChange={(v) => setOutcome(v as any)}>
          <SelectTrigger className="h-9 w-[150px]" aria-label="Result">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All results</SelectItem>
            <SelectItem value="posted">Posted</SelectItem>
            <SelectItem value="skipped">Skipped</SelectItem>
            <SelectItem value="failed">Failed</SelectItem>
          </SelectContent>
        </Select>
        <Select value={period} onValueChange={setPeriod}>
          <SelectTrigger className="h-9 w-[160px]" aria-label="Period">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PERIODS.map((p) => (
              <SelectItem key={p.value} value={p.value}>
                {p.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {filtersOn && (
          <Button variant="ghost" size="sm" className="h-9" onClick={resetFilters}>
            Clear filters
          </Button>
        )}
      </div>

      {query.isError ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" /> We could not load the activity. Your automation is unaffected.
          </span>
          <Button variant="outline" size="sm" onClick={() => query.refetch()}>
            Retry
          </Button>
        </div>
      ) : query.isLoading ? (
        <div className="rounded-lg border" aria-busy="true" aria-label="Loading activity">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex gap-4 border-b px-4 py-4 last:border-0">
              <Skeleton className="h-4 w-12" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="h-3 w-72 max-w-full" />
              </div>
              <Skeleton className="h-5 w-16" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <Empty className="rounded-lg border border-dashed py-12">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <ActivityIcon />
            </EmptyMedia>
            <EmptyTitle>{filtersOn ? "No activity matches" : "No activity yet"}</EmptyTitle>
            <EmptyDescription>{filtersOn ? "Nothing matches these filters." : "The first check runs within 15 minutes of working hours starting."}</EmptyDescription>
          </EmptyHeader>
          {filtersOn && (
            <Button variant="outline" size="sm" onClick={resetFilters}>
              Clear filters
            </Button>
          )}
        </Empty>
      ) : (
        <>
          <div className="overflow-hidden rounded-lg border bg-card">
            <div className="hidden grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1.4fr)_9rem] gap-x-4 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground md:grid" aria-hidden>
              <span>Time</span>
              <span>Post</span>
              <span>Comment</span>
              <span>Result</span>
            </div>
            {groups.map((g) => (
              <Fragment key={g.heading + g.rows[0].id}>
                <h3 className="border-b bg-muted/20 px-4 py-1.5 text-xs font-medium text-muted-foreground">{g.heading}</h3>
                <ul className="divide-y border-b last:border-b-0">
                  {g.rows.map((it) => (
                    <Row key={it.id} item={it} />
                  ))}
                </ul>
              </Fragment>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground tabular-nums" role="status">
              Showing {items.length.toLocaleString()} of {total.toLocaleString()}
            </p>
            {query.hasNextPage && (
              <Button variant="outline" onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
                {query.isFetchingNextPage ? "Loading..." : "Load more"}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">Times are in your time zone. {relativeTime(items[0].occurred_at) !== "Never" ? `Latest entry ${relativeTime(items[0].occurred_at)}.` : ""} To remove a comment, delete it on LinkedIn.</p>
        </>
      )}
    </div>
  );
}
