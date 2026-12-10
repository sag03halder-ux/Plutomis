import { useMutation, useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { toast } from "sonner";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ApiError } from "@/lib/api/http";
import { addTarget, deleteTarget, getBoard, getFundPeople, getFunnelCuts, getMatches, getRaiseProfile, getRaiseSummary, getTarget, getTargetsPage, patchTarget, undoTargetStage, type BoardAnswer, type RaiseSummary, type Target, type TargetPage, type TargetPatch, type TargetStage } from "@/lib/api/funding-raise-api";
import { queryKeys } from "@/lib/query";
import { PAGE_SIZE, useInfiniteList, type ListPage } from "@/hooks/useInfiniteList";
import { BOARD_COLUMNS } from "@/lib/funding-raise";

import { isUnavailable } from "./raise-errors";
export { isUnavailable };

export function useRaiseProfile() {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.fundingRaise.profile(workspaceId), enabled: !!workspaceId, queryFn: ({ signal }) => getRaiseProfile(signal), retry: (n, e) => !isUnavailable(e) && n < 1 });
}
const unavailableRetry = (n: number, e: unknown) => !isUnavailable(e) && n < 1;
type TargetsList = ListPage<Target, string>;

/**
 * The cockpit (GET /summary): one request for the Overview and the step bar of every Raise page. Its parts are the same answers as GET /profile,
 * GET /funnel-cuts and GET /deck, so they are put in those caches too and the next page opens without asking again. Data that is equal to what is
 * cached keeps the cached object (react-query compares deeply), so a form showing the profile is never reset by it.
 */
export function useRaiseSummary(enabled = true) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useQuery({ ...summaryQuery(qc, workspaceId), enabled: !!workspaceId && enabled, retry: unavailableRetry });
}
/** The summary query (key and fetch), shared by the hook and the prefetch so both seed the same caches. */
function summaryQuery(qc: ReturnType<typeof useQueryClient>, workspaceId: string | null) {
  return {
    queryKey: queryKeys.fundingRaise.summary(workspaceId),
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<RaiseSummary> => {
      const s = await getRaiseSummary(signal);
      qc.setQueryData(queryKeys.fundingRaise.profile(workspaceId), s.profile);
      qc.setQueryData(queryKeys.fundingRaise.cuts(workspaceId), s.cuts);
      qc.setQueryData(queryKeys.fundingRaise.deck(workspaceId), s.deck);
      return s;
    },
  };
}

/** The board answer (every column in one request). Fresh for a few seconds, so the seven columns that ask for it at once share one request. */
const BOARD_FRESH_MS = 15_000;
const boardKey = (workspaceId: string | null) => [...queryKeys.fundingRaise.targets(workspaceId), "board"] as const;

/** The targets, 50 at a time, newest first. `stage` keeps one stage: a column of the board. The total is the server's. */
export function useRaiseTargetList(stage: TargetStage | undefined, enabled = true) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return useInfiniteList<Target, string | null, TargetsList & { next: string | null }>({
    queryKey: [...queryKeys.fundingRaise.targets(workspaceId), stage ?? "all"],
    enabled: !!workspaceId && enabled,
    firstCursor: null,
    getId: (t) => t.id,
    retry: unavailableRetry,
    fetchPage: async (cursor, signal) => {
      // the first page of a column comes from the board answer: one request for every column instead of one per column
      // (an API older than the board answers 404: then each column asks for its own page, as before)
      if (stage && cursor === null) {
        try {
          const board = await qc.fetchQuery({ queryKey: boardKey(workspaceId), queryFn: ({ signal: s }) => getBoard(s), staleTime: BOARD_FRESH_MS });
          const col = board.columns.find((c) => c.stage === stage);
          if (col) return { items: col.items, next: col.next_cursor, total: col.total };
        } catch (e) {
          if (!(e instanceof ApiError && e.status === 404)) throw e;
        }
      }
      const page: TargetPage = await getTargetsPage({ ...(stage ? { stage } : {}), cursor, limit: 50 }, signal);
      return { items: page.items, next: page.next_cursor, total: page.total };
    },
  });
}
/** The columns of the board: one list per stage, each with its own 50 and its own total; the first 50 of every column arrive in one request. */
export function useBoardColumns(enabled = true) {
  // BOARD_COLUMNS never changes, so the hooks always run in the same order
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return BOARD_COLUMNS.map((c) => ({ key: c.key, list: useRaiseTargetList(c.key, enabled) }));
}

/** The default filters of the Matches page (no tier, no stretch, no type): the key its first page is cached under. */
export const DEFAULT_MATCH_FILTERS = { tier: undefined, stretch: undefined, type: undefined } as const;

/**
 * Warms the next step before the click: the page's code and the data it opens with. Called on hover and focus of a link, so the page is usually ready when
 * it opens. Never throws; a failed warm up only means the page loads as it would have.
 */
export function usePrefetchRaise() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return (to: string) => prefetchRaise(qc, workspaceId, to);
}
/** The same without a hook (the funding route gate loads this module only while it waits). */
export function prefetchRaise(qc: ReturnType<typeof useQueryClient>, workspaceId: string | null, to: string) {
  if (!workspaceId) return;
  const path = to.split(/[?#]/)[0];
  const quiet = (p: Promise<unknown>) => { p.catch(() => undefined); };
  // every Raise page shows the step bar, which reads the summary
  if (path === "/raise" || path.startsWith("/raise/")) quiet(qc.prefetchQuery(summaryQuery(qc, workspaceId)));
  if (path === "/raise") quiet(import("@/pages/RaiseHome"));
  if (path === "/raise/profile") {
    quiet(import("@/pages/RaiseProfile"));
    quiet(qc.prefetchQuery({ queryKey: queryKeys.fundingRaise.profile(workspaceId), queryFn: ({ signal }) => getRaiseProfile(signal) }));
  }
  if (path === "/raise/matches") {
    quiet(import("@/pages/RaiseMatches"));
    quiet(qc.prefetchInfiniteQuery({
      queryKey: queryKeys.fundingRaise.matches(workspaceId, DEFAULT_MATCH_FILTERS),
      initialPageParam: null as string | null,
      queryFn: async ({ signal }) => { const p = await getMatches({ limit: PAGE_SIZE, cursor: null }, signal); return { ...p, next: p.next_cursor }; },
    }));
  }
  if (path === "/raise/pipeline") {
    quiet(import("@/pages/RaisePipeline"));
    quiet(qc.prefetchQuery({ queryKey: boardKey(workspaceId), queryFn: ({ signal }) => getBoard(signal), staleTime: BOARD_FRESH_MS }));
  }
}
export type { BoardAnswer };
/** One target by id: for a link to an investor beyond the pages loaded so far. */
export function useRaiseTarget(id: string | null, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: [...queryKeys.fundingRaise.targets(workspaceId), "one", id], enabled: !!workspaceId && !!id && enabled, queryFn: ({ signal }) => getTarget(id as string, signal), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && !isUnavailable(e) && n < 1 });
}
export function useFunnelCuts(enabled = true) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: queryKeys.fundingRaise.cuts(workspaceId), enabled: !!workspaceId && enabled, queryFn: ({ signal }) => getFunnelCuts(signal), retry: (n, e) => !isUnavailable(e) && n < 1 });
}

/**
 * Everything that depends on the target list: the lists of targets, the cuts and the #194 funnel are read again now. The matches (the "in pipeline" flag) are
 * only marked out of date: they change when an investor is added or removed, and a person who scrolled through hundreds of matches should not wait for every
 * loaded page to be read again. They are read again on the next visit.
 */
export function useInvalidateRaise() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  return () => {
    const all = queryKeys.fundingRaise.all(workspaceId);
    qc.invalidateQueries({ queryKey: all, predicate: (q) => q.queryKey[2] !== "matches" });
    qc.invalidateQueries({ queryKey: [...all, "matches"], refetchType: "none" });
    qc.invalidateQueries({ queryKey: ["fundraising", workspaceId] });
  };
}

type MatchesCache = InfiniteData<{ items: Array<{ fund: { id: string }; in_pipeline: boolean; target_id: string | null }> }, string | null>;

export function useAddTarget() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const invalidate = useInvalidateRaise();
  const matchesKey = [...queryKeys.fundingRaise.all(workspaceId), "matches"];
  const mark = (fundId: string, inPipeline: boolean, targetId: string | null) =>
    qc.setQueriesData<MatchesCache>({ queryKey: matchesKey }, (old) =>
      old && Array.isArray(old.pages) ? { ...old, pages: old.pages.map((p) => ({ ...p, items: p.items.map((m) => (m.fund.id === fundId ? { ...m, in_pipeline: inPipeline, target_id: targetId } : m)) })) } : old);
  return useMutation({
    mutationFn: (fundId: string) => addTarget(fundId),
    // one click: the card says "In your pipeline" at once, wherever it is in the loaded pages; a failure puts it back
    onMutate: (fundId) => { mark(fundId, true, null); },
    onSuccess: ({ created, target }, fundId) => {
      toast.success(created ? `${target.fund.name} is in your pipeline` : `${target.fund.name} was already in your pipeline`, { description: "Nothing is sent. You decide when to reach out." });
      mark(fundId, true, target.id ?? null);
      invalidate();
    },
    onError: (e: Error, fundId) => { mark(fundId, false, null); toast.error("Could not add this investor", { description: e.message }); },
  });
}

type ListCache = InfiniteData<TargetsList, string | null>;
const stageOfKey = (key: readonly unknown[]) => (typeof key[3] === "string" ? (key[3] as string) : "all");

/**
 * Applies a change to every cached list of targets: the card is updated where it is, leaves a column it no longer belongs to, and joins the top of its new column
 * (counts follow). The server's answer refetches the lists afterwards, so a wrong guess here lasts a moment at most.
 */
export function patchTargetCaches(qc: ReturnType<typeof useQueryClient>, listsKey: readonly unknown[], id: string, patch: (t: Target) => Target) {
  const caches = qc.getQueriesData<ListCache>({ queryKey: listsKey }).filter(([k, d]) => !!d && Array.isArray((d as ListCache).pages) && k[3] !== "one");
  let found: Target | null = null;
  for (const [, d] of caches) for (const p of d!.pages) { const t = p.items.find((x) => x.id === id); if (t) { found = t; break; } }
  const next = found ? patch(found) : null;
  for (const [key, d] of caches) {
    const at = stageOfKey(key);
    const here = d!.pages.some((p) => p.items.some((x) => x.id === id));
    const belongs = at === "all" || !next || next.stage === at;
    let pages = d!.pages;
    if (here && belongs && next) pages = pages.map((p) => ({ ...p, items: p.items.map((x) => (x.id === id ? patch(x) : x)) }));
    else if (here && !belongs) pages = pages.map((p, i) => ({ ...p, items: p.items.filter((x) => x.id !== id), total: i === 0 && typeof p.total === "number" ? p.total - 1 : p.total }));
    else if (!here && belongs && next && at !== "all") pages = pages.map((p, i) => (i === 0 ? { ...p, items: [next, ...p.items], total: typeof p.total === "number" ? p.total + 1 : p.total } : p));
    if (pages !== d!.pages) qc.setQueryData<ListCache>(key, { ...d!, pages });
  }
  return caches;
}

export function usePatchTarget(opts: { onDone?: (t: Target) => void } = {}) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const invalidate = useInvalidateRaise();
  const key = queryKeys.fundingRaise.targets(workspaceId);
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: TargetPatch; success?: string }) => patchTarget(id, patch),
    // the card moves at once; the server's answer replaces it, and a failure puts every list back
    onMutate: async ({ id, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueriesData<ListCache>({ queryKey: key });
      patchTargetCaches(qc, key, id, (t) => ({ ...t, ...patch, pass_reason: patch.stage && patch.stage !== "passed" ? null : patch.pass_reason !== undefined ? patch.pass_reason : t.pass_reason }));
      return { prev };
    },
    onSuccess: (t: Target, v) => { if (v.success) toast.success(v.success); opts.onDone?.(t); },
    onError: (e: Error, _v, ctx) => {
      for (const [k, d] of ctx?.prev ?? []) qc.setQueryData(k, d);
      toast.error("Could not save the change", { description: e instanceof ApiError && e.status === 404 ? "This investor is no longer in your pipeline." : e.message });
    },
    onSettled: () => invalidate(),
  });
}

/** Takes the latest stage mark back (the server decides who may). */
export function useUndoStage() {
  const invalidate = useInvalidateRaise();
  return useMutation({
    mutationFn: (id: string) => undoTargetStage(id),
    onSuccess: (t: Target) => { toast.success(`Undid the latest mark for ${t.fund.name}`); invalidate(); },
    onError: (e: Error) => { toast.error("Could not undo the mark", { description: e.message }); invalidate(); },
  });
}
export function useRemoveTarget(onDone?: () => void) {
  const invalidate = useInvalidateRaise();
  return useMutation({
    mutationFn: (id: string) => deleteTarget(id),
    onSuccess: () => { toast.success("Removed from your pipeline", { description: "People you saved from this fund are untouched." }); invalidate(); onDone?.(); },
    onError: (e: Error) => { toast.error("Could not remove this investor", { description: e.message }); invalidate(); },
  });
}
/** The people saved from a fund (VC funds, save as list): the leads an intro path can be asked about. */
export function useFundPeople(fundId: string | undefined, enabled: boolean) {
  const { workspaceId } = useWorkspace();
  return useQuery({ queryKey: [...queryKeys.fundingRaise.all(workspaceId), "fund-people", fundId], enabled: !!workspaceId && !!fundId && enabled, queryFn: ({ signal }) => getFundPeople(fundId as string, signal) });
}
