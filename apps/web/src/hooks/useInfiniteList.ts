import { useCallback, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, type InfiniteData } from "@tanstack/react-query";

/** The page size of every list in the app that grows: 50 first, then 50 more as the person scrolls. The only place this number lives. */
export const PAGE_SIZE = 50;

/** What one request of a paged list answers. `next` is the cursor (or offset) of the page after this one, null at the end. `total` is the server's count of every row, not of the loaded rows. */
export interface ListPage<T, C = string | number> {
  items: T[];
  next: C | null;
  total?: number | null;
}

export interface InfiniteListOptions<T, C, P extends ListPage<T, C> = ListPage<T, C>> {
  queryKey: readonly unknown[];
  enabled?: boolean;
  /** The cursor of the first page (null or 0). */
  firstCursor: C;
  fetchPage: (cursor: C, signal: AbortSignal) => Promise<P>;
  /** The first page, when the screen already has it (a profile that came with its first 50 people): no second request for it. */
  initialPage?: P;
  /** Ask again every this many ms while the answer says it is not ready (a server still scoring). false stops. */
  pollMs?: (firstPage: P | undefined) => number | false;
  /** Keeps a row once even if two pages carry it (the data moved while the person scrolled). */
  getId?: (item: T) => string;
  /** Keep the old rows on screen while a changed filter loads. */
  keepPrevious?: boolean;
  retry?: (failureCount: number, error: unknown) => boolean;
}

/**
 * A list that loads one page at a time. First load and filter changes show `isLoading`; a failed next page keeps every loaded row and sets
 * `loadMoreFailed` (the footer shows Retry). The count to show in a header is `total`, taken from the server's first page.
 */
export function useInfiniteList<T, C = string | number, P extends ListPage<T, C> = ListPage<T, C>>(o: InfiniteListOptions<T, C, P>) {
  const poll = o.pollMs;
  const q = useInfiniteQuery({
    queryKey: o.queryKey,
    enabled: o.enabled ?? true,
    initialPageParam: o.firstCursor,
    queryFn: ({ signal, pageParam }) => o.fetchPage(pageParam as C, signal),
    getNextPageParam: (last: P) => last.next ?? undefined,
    ...(o.initialPage ? { initialData: { pages: [o.initialPage], pageParams: [o.firstCursor] } as InfiniteData<P, C>, staleTime: 60_000 } : {}),
    ...(poll ? { refetchInterval: (query: { state: { data?: InfiniteData<P, C> } }) => poll(query.state.data?.pages[0]) } : {}),
    ...(o.keepPrevious ? { placeholderData: keepPreviousData } : {}),
    ...(o.retry ? { retry: o.retry } : {}),
  });
  const { fetchNextPage, hasNextPage, isFetching, isFetchingNextPage, isError, data } = q;
  const getId = o.getId;
  const items = useMemo(() => {
    const all = (data?.pages as P[] | undefined)?.flatMap((p) => p.items) ?? [];
    if (!getId) return all;
    const seen = new Set<string>();
    return all.filter((x) => { const id = getId(x); if (seen.has(id)) return false; seen.add(id); return true; });
  }, [data, getId]);
  const first = (data?.pages as P[] | undefined)?.[0];
  const loadMore = useCallback(() => { if (hasNextPage && !isFetching) void fetchNextPage(); }, [hasNextPage, isFetching, fetchNextPage]);
  return {
    query: q,
    /** the first page as the server answered it (counts, status), for what is not a row */
    firstPage: first,
    items,
    /** the server's count of every row, from the first page (null when the server did not say) */
    total: first?.total ?? null,
    hasMore: !!hasNextPage,
    loadMore,
    isLoading: q.isLoading,
    /** the first page failed: nothing to show yet */
    isError: isError && !data,
    error: q.error,
    isLoadingMore: isFetchingNextPage,
    /** a later page failed: the rows already loaded stay */
    loadMoreFailed: isError && !!data,
    refetch: q.refetch,
    isFetching,
  };
}

/** The same footer contract for a list the server already sent whole (a bounded one, such as the routes of an intro path): shows 50, reveals 50 more. */
export function useWindowedList<T>(items: T[], size = PAGE_SIZE) {
  const [shown, setShown] = useState(size);
  const visible = useMemo(() => items.slice(0, shown), [items, shown]);
  const loadMore = useCallback(() => setShown((n) => n + size), [size]);
  return { items: visible, total: items.length, hasMore: shown < items.length, loadMore };
}
