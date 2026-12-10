"use client";

/**
 * Matches: investors from the directory ranked for your round, each with a tier, a score, and the plain reasons (built from templates, no AI). A founder
 * can add any of them to the pipeline; nothing is sent. Missing data never lowers a score, and every card says how many of the six signals it is based on.
 * Filters live in the URL.
 */
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { SlidersHorizontal, Target as TargetIcon } from "lucide-react";
import { EmptyState, InfiniteListFooter, PageContainer, PageHeader, SegmentedFilter } from "@/components/ds";
import { MatchCard } from "@/components/raise/MatchCard";
import { RaiseNav } from "@/components/raise/RaiseNav";
import { CardsSkeleton, RaiseError } from "@/components/raise/RaiseStates";
import { usePrefetchRaise, useAddTarget, useRaiseProfile } from "@/components/raise/raise-hooks";
import { AddInvestorTemplatesButton } from "@/components/raise/AddInvestorTemplatesButton";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { PAGE_SIZE, useInfiniteList } from "@/hooks/useInfiniteList";
import { ApiError } from "@/lib/api/http";
import { getMatches, type MatchPage, type Tier } from "@/lib/api/funding-raise-api";
import { FUND_TYPE_LABEL } from "@/lib/fundraising";
import { inputOf, profileIsReady } from "@/lib/funding-raise";
import { queryKeys } from "@/lib/query";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** While the server still scores the directory for this round it answers status "scoring": ask again every 2 s until it says ready. */
const SCORING_POLL_MS = 2000;
const ALL = "all";
type TierFilter = "any" | "strong" | "good";
const isTier = (v: string | null): v is "strong" | "good" => v === "strong" || v === "good";

/** The server says a profile is needed with 409 and the code profile_required; a profile without round, size and sector counts too. */
const needsProfile = (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === "profile_required";

/** The server is still ranking the directory for this round. Calm, no spinner storm: the same skeleton as loading, with one line that says what is happening. */
function ScoringState({ progress }: { progress?: { done: number; total: number } }) {
  const pct = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null;
  return (
    <div className="space-y-3" aria-busy="true" data-testid="matches-scoring">
      <div role="status" className="rounded-xl border bg-card p-4">
        <p className="text-sm font-medium">Scoring investors for your round</p>
        <p className="mt-1 text-sm text-muted-foreground">
          {progress && progress.total > 0 ? `${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} investors scored. ` : ""}This takes a moment and the list appears by itself.
        </p>
        {pct !== null && <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${pct}%` }} /></div>}
      </div>
      {[0, 1, 2].map((i) => (
        <div key={i} className="space-y-2 rounded-xl border bg-card p-4" aria-hidden><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-3 w-4/5" /></div>
      ))}
    </div>
  );
}

export default function RaiseMatches() {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const tierParam = sp.get("tier");
  const tier: TierFilter = isTier(tierParam) ? tierParam : "any";
  const stretch = sp.get("stretch") === "1";
  const typeParam = sp.get("type");
  const type = typeParam && typeParam in FUND_TYPE_LABEL ? typeParam : ALL; // an unknown value in the URL is no filter (the server would answer 400)
  const [showFilters, setShowFilters] = useState(false);
  const profile = useRaiseProfile();
  const add = useAddTarget();
  const prefetch = usePrefetchRaise();

  const setParam = (k: string, v: string | null) => {
    const p = new URLSearchParams(sp);
    if (v === null || v === "" || v === ALL) p.delete(k); else p.set(k, v);
    setSp(p, { replace: true });
  };

  const ready = !!profile.data && profileIsReady(inputOf(profile.data.profile));
  // The type is a server filter: it is part of the key, so changing it starts a new list from the first page, and every page carries it.
  const filters = useMemo(() => ({ tier: tier === "any" ? undefined : (tier as Tier), stretch: stretch || undefined, type: type === ALL ? undefined : type }), [tier, stretch, type]);
  const matches = useInfiniteList<MatchPage["items"][number], string | null, MatchPage & { next: string | null }>({
    queryKey: queryKeys.fundingRaise.matches(workspaceId, filters),
    enabled: !!workspaceId && ready,
    firstCursor: null,
    getId: (m) => m.fund.id,
    keepPrevious: true,
    retry: (n, e) => !needsProfile(e) && n < 1,
    pollMs: (first) => (first?.status === "scoring" ? SCORING_POLL_MS : false),
    fetchPage: async (cursor, signal) => {
      const page = await getMatches({ ...filters, limit: PAGE_SIZE, cursor }, signal);
      return { ...page, next: page.next_cursor };
    },
  });

  const items = matches.items;
  const first = matches.firstPage;
  const scoring = first?.status === "scoring";
  const counts = scoring ? undefined : first?.counts;
  const total = first?.total;
  const filterCount = (stretch ? 1 : 0) + (type !== ALL ? 1 : 0);
  const [addingId, setAddingId] = useState<string | null>(null);

  const tierOptions = [
    { value: "any", label: "Strong and good", ...(counts ? { count: counts.strong + counts.good } : {}) },
    { value: "strong", label: "Strong", ...(counts ? { count: counts.strong } : {}) },
    { value: "good", label: "Good", ...(counts ? { count: counts.good } : {}) },
  ];

  let body;
  if (profile.isError) body = <RaiseError error={profile.error} what="your raise profile" onRetry={() => profile.refetch()} />;
  else if (profile.isLoading) body = <CardsSkeleton label="Loading matches" />;
  else if (!ready || needsProfile(matches.error)) {
    body = <EmptyState icon={TargetIcon} title="Set up your raise profile first" description="Matches are ranked from your round, size and sectors. Add them and the ranking appears here." action={{ label: "Set up your raise", href: "/raise/profile" }} className="rounded-xl py-14" />;
  } else if (matches.isError) body = <RaiseError error={matches.error} what="your matches" onRetry={() => matches.refetch()} />;
  else if (matches.isLoading) body = <CardsSkeleton label="Loading matches" />;
  else if (scoring) body = <ScoringState progress={first?.progress} />;
  else if (items.length === 0 && !matches.hasMore) {
    body = (
      <EmptyState
        variant="no-results"
        title={stretch || tier !== "any" || type !== ALL ? "No investors match these filters" : "No strong or good matches yet"}
        description={stretch ? "Try another type or tier. Your profile may be too narrow: add more sectors or regions." : "Show stretch matches to see investors that fit less well, or widen your sectors and regions in your profile."}
        action={!stretch ? { label: "Show stretch matches", onClick: () => setParam("stretch", "1") } : { label: "Edit your profile", href: "/raise/profile" }}
        secondary={!stretch ? { label: "Edit your profile", href: "/raise/profile" } : undefined}
        className="rounded-xl py-14"
      />
    );
  } else {
    body = (
      <>
        <ul className="space-y-3" aria-label="Matches" aria-busy={matches.isFetching}>
          {items.map((m) => <MatchCard key={m.fund.id} match={m} canWrite={canWrite} adding={add.isPending && addingId === m.fund.id} onAdd={() => { setAddingId(m.fund.id); add.mutate(m.fund.id); }} />)}
        </ul>
        <InfiniteListFooter
          loaded={items.length}
          total={total}
          hasMore={matches.hasMore}
          isLoadingMore={matches.isLoadingMore}
          failed={matches.loadMoreFailed}
          errorMessage={matches.query.error instanceof Error ? matches.query.error.message : undefined}
          onLoadMore={matches.loadMore}
          onRetry={() => matches.query.fetchNextPage()}
          noun="investors"
        />
        {canWrite && <div className="rounded-xl border border-dashed p-4 text-sm"><p className="mb-2 text-muted-foreground">Ready to reach out? Add investor messages you can edit, then start a campaign yourself. Nothing is sent for you.</p><AddInvestorTemplatesButton /></div>}
      </>
    );
  }

  return (
    <PageContainer width="default">
      <PageHeader
        title="Matches"
        documentTitle="Matches"
        description="Investors ranked for your round, each with the reason they fit. Plain rules, no AI. Missing data never lowers a score."
        actions={<Button asChild variant="outline" className="max-sm:h-11" onPointerEnter={() => prefetch("/raise/pipeline")} onFocus={() => prefetch("/raise/pipeline")}><Link to="/raise/pipeline">Open pipeline</Link></Button>}
        tabs={<RaiseNav />}
      />
      {ready && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <SegmentedFilter label="Match tier" value={tier} options={tierOptions} onChange={(v) => setParam("tier", v === "any" ? null : v)} />
            <Button variant="outline" size="sm" className="h-11 sm:hidden" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="match-filters">
              <SlidersHorizontal aria-hidden /> Filters{filterCount > 0 ? ` (${filterCount})` : ""}
            </Button>
          </div>
          <div id="match-filters" className={cn("flex flex-wrap items-center gap-3 max-sm:flex-col max-sm:items-stretch", !showFilters && "max-sm:hidden")}>
            <div className="flex items-center gap-2 max-sm:min-h-11">
              <Switch id="match-stretch" checked={stretch} onCheckedChange={(v) => setParam("stretch", v ? "1" : null)} />
              <Label htmlFor="match-stretch" className="text-sm">Show stretch matches</Label>
            </div>
            <Select value={type} onValueChange={(v) => setParam("type", v)}>
              <SelectTrigger className="h-9 w-[11rem] max-sm:h-11 max-sm:w-full" aria-label="Type of investor"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>All types</SelectItem>
                {Object.entries(FUND_TYPE_LABEL).map(([k, label]) => <SelectItem key={k} value={k}>{label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {stretch && <p className="text-xs text-muted-foreground">Stretch matches score below 55. They may not list your stage, or may be missing data. Read the reasons before you add them.</p>}
        </div>
      )}
      <div className="pb-8">{body}</div>
    </PageContainer>
  );
}
