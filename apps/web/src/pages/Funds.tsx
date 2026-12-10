"use client";

/**
 * VC funds: a curated directory of funds. Filter by stage, sector, cheque size, city and whether a fund is investing, open a fund to see its people, or
 * select funds and save them as a list (their decision makers become the people of the list, ready for outreach). The filters live in the URL so a
 * search can be linked. Every fund row says "Unverified" until a person has checked it against its source.
 */
import { safeWebsiteUrl } from "@/lib/safe-link";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Landmark, LayoutGrid, List as ListIcon, ListPlus, Search, SlidersHorizontal } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState, InfiniteListFooter, PageContainer, PageHeader } from "@/components/ds";
import { ColdOutreachChip, InvestingBadge, SectorChips, StageChips, TypeChip, UnverifiedBadge } from "@/components/funds/FundBadges";
import { SaveFundsDialog, type SaveTarget } from "@/components/funds/SaveFundsDialog";
import { usePrefetchFund } from "@/components/raise/fund-prefetch";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { PAGE_SIZE, useInfiniteList } from "@/hooks/useInfiniteList";
import { fundFacets, searchFunds, type FundFilters, type FundSummary } from "@/lib/api/fundraising-api";
import { activeFilterCount, chequeText, suggestListName, filtersFromParams, paramsFromFilters, peopleText } from "@/lib/fundraising";
import { cn } from "@/lib/utils";

const ANY = "any";
/** What the server takes for one "save all matching" action. */
const SAVE_CAP = 300;

function FundRow({ fund, selected, onToggle, canSelect, view, onWarm }: { fund: FundSummary; selected: boolean; onToggle: () => void; canSelect: boolean; view: "cards" | "list"; onWarm: (slug: string) => void }) {
  const cheque = chequeText(fund.cheque_min_usd, fund.cheque_max_usd);
  return (
    <li className={cn("flex gap-3 rounded-xl border bg-card p-3.5", selected && "border-primary ring-1 ring-primary", view === "list" && "items-start")} data-testid="fund-row">
      {canSelect && (
        <Checkbox checked={selected} onCheckedChange={onToggle} aria-label={`Select ${fund.name}`} className="mt-1 size-5 max-sm:size-6" />
      )}
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link to={`/funds/${fund.slug}`} onPointerEnter={() => onWarm(fund.slug)} onFocus={() => onWarm(fund.slug)} className="truncate text-base font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{fund.name}</Link>
          <TypeChip type={fund.fund_type} label={fund.fund_type_label} />
          <InvestingBadge status={fund.investing} />
          {fund.cold_outreach && <ColdOutreachChip value={fund.cold_outreach} />}
          {!fund.verified && <UnverifiedBadge />}
        </div>
        <p className="text-xs text-muted-foreground">{[fund.hq_city, fund.country].filter(Boolean).join(", ")}</p>
        {fund.description && <p className={cn("text-sm text-muted-foreground", view === "cards" ? "line-clamp-2" : "line-clamp-1")}>{fund.description}</p>}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <StageChips items={fund.stages} />
          <SectorChips items={fund.sectors} max={view === "cards" ? 3 : 5} />
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{cheque ? `Cheque ${cheque}` : "Cheque not stated"}</span>
          <span>{peopleText(fund)}</span>
          {safeWebsiteUrl(fund.website) && (
            <a href={safeWebsiteUrl(fund.website) ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
              Website <ExternalLink className="size-3" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
        </div>
      </div>
    </li>
  );
}

export default function FundsPage() {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const filters = useMemo(() => filtersFromParams(sp), [sp]);
  const view = sp.get("view") === "list" ? "list" : "cards";
  const [q, setQ] = useState(filters.q ?? "");
  const [showFilters, setShowFilters] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [saveTarget, setSaveTarget] = useState<SaveTarget | null>(null);
  const prefetchFund = usePrefetchFund();

  const setFilters = (next: FundFilters, extra: Record<string, string> = {}) => {
    const p = paramsFromFilters(next);
    if (view === "list") p.set("view", "list");
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    setSp(p, { replace: true });
    setAllMatching(false);
  };
  // the search box writes to the URL after a short pause
  useEffect(() => {
    if ((filters.q ?? "") === q.trim()) return;
    const t = setTimeout(() => setFilters({ ...filters, q: q.trim() || undefined }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);

  const facets = useQuery({ queryKey: ["fundraising", workspaceId, "facets"], enabled: !!workspaceId, queryFn: ({ signal }) => fundFacets(signal), staleTime: 5 * 60_000 });
  // the server pages the search (50 at a time); the next 50 load as the list scrolls (or with Load more) instead of rendering the whole directory
  const funds = useInfiniteList({
    queryKey: ["fundraising", workspaceId, "funds", filters],
    enabled: !!workspaceId,
    firstCursor: 0,
    getId: (f: FundSummary) => f.id,
    keepPrevious: true,
    fetchPage: async (offset: number, signal) => {
      const page = await searchFunds({ ...filters, limit: PAGE_SIZE, offset }, signal);
      return { items: page.items, total: page.total, next: page.next_offset !== undefined ? page.next_offset : offset + page.items.length < page.total && page.items.length > 0 ? offset + page.items.length : null };
    },
  });

  const items = funds.items;
  const total = funds.total ?? 0;
  const filterCount = activeFilterCount(filters);
  const anyFilter = filterCount > 0 || !!filters.q;
  const empty = (facets.data?.total ?? 1) === 0;
  const saveCount = allMatching ? Math.min(total, SAVE_CAP) : selected.size;

  const toggle = (id: string) => {
    setAllMatching(false);
    setSelected((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };
  const allOnPage = items.length > 0 && items.every((f) => selected.has(f.id));
  const togglePage = () => {
    setAllMatching(false);
    setSelected((cur) => { const n = new Set(cur); for (const f of items) { if (allOnPage) n.delete(f.id); else n.add(f.id); } return n; });
  };
  const openSave = () => {
    if (allMatching) setSaveTarget({ filters, label: `${saveCount} ${saveCount === 1 ? "fund" : "funds"} matching your filters`, suggestedName: suggestListName(filters) });
    else setSaveTarget({ fundIds: [...selected], label: `${selected.size} selected ${selected.size === 1 ? "fund" : "funds"}`, suggestedName: "VC funds" });
  };

  const select = (key: keyof FundFilters, options: Array<{ key: string; label: string }> | undefined, label: string) => (
    <Select value={(filters[key] as string) ?? ANY} onValueChange={(v) => setFilters({ ...filters, [key]: v === ANY ? undefined : v })}>
      <SelectTrigger className="h-9 w-[10.5rem] max-sm:h-11 max-sm:w-full" aria-label={label}><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value={ANY}>{label}</SelectItem>
        {(options ?? []).map((o) => <SelectItem key={o.key} value={o.key}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );

  return (
    <PageContainer width="wide">
      <PageHeader
        title="VC funds"
        documentTitle="VC funds"
        description={funds.firstPage ? `${total.toLocaleString()} ${total === 1 ? "organisation" : "organisations"}${anyFilter ? " match" : ""}. Filter, open a fund to see who writes the cheques, or save funds as a list to start outreach.` : "A curated directory of funds and the people who write their cheques"}
      />

      <div className="space-y-4 pb-24">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by fund, city, person or email" aria-label="Search funds" className="h-9 pl-8 max-sm:h-11" />
          </div>
          <Button variant="outline" size="sm" className="sm:hidden h-11" onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="fund-filters">
            <SlidersHorizontal aria-hidden /> Filters{filterCount > 0 ? ` (${filterCount})` : ""}
          </Button>
          <div className="flex items-center gap-1" role="group" aria-label="Layout">
            <Button variant={view === "cards" ? "secondary" : "ghost"} size="icon" className="size-9 max-sm:size-11" aria-pressed={view === "cards"} aria-label="Cards" onClick={() => setFilters(filters, { view: "cards" })}><LayoutGrid aria-hidden /></Button>
            <Button variant={view === "list" ? "secondary" : "ghost"} size="icon" className="size-9 max-sm:size-11" aria-pressed={view === "list"} aria-label="List" onClick={() => setFilters(filters, { view: "list" })}><ListIcon aria-hidden /></Button>
          </div>
        </div>

        <div id="fund-filters" className={cn("flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch", !showFilters && "max-sm:hidden")}>
          {select("stage", facets.data?.stages, "Any stage")}
          {select("sector", facets.data?.sectors, "Any sector")}
          {select("fund_type", facets.data?.types?.filter((t) => t.funds > 0).map((t) => ({ key: t.key, label: `${t.label} (${t.funds.toLocaleString()})` })), "All types")}
          {select("cheque", facets.data?.cheques, "Any cheque size")}
          {select("city", facets.data?.cities.map((c) => ({ key: c.city, label: `${c.city} (${c.funds})` })), "Any city")}
          <div className="flex items-center gap-2 max-sm:min-h-11">
            <Switch id="fund-active" checked={!!filters.active} onCheckedChange={(v) => setFilters({ ...filters, active: v || undefined })} />
            <Label htmlFor="fund-active" className="text-sm">Actively investing</Label>
          </div>
          <div className="flex items-center gap-2 max-sm:min-h-11">
            <Switch id="fund-cold" checked={!!filters.cold_outreach} onCheckedChange={(v) => setFilters({ ...filters, cold_outreach: v || undefined })} />
            <Label htmlFor="fund-cold" className="text-sm">Takes cold outreach</Label>
          </div>
          <div className="flex items-center gap-2 max-sm:min-h-11">
            <Switch id="fund-email" checked={!!filters.has_email} onCheckedChange={(v) => setFilters({ ...filters, has_email: v || undefined })} />
            <Label htmlFor="fund-email" className="text-sm">Has contact email</Label>
          </div>
          {anyFilter && <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={() => { setQ(""); setSp(view === "list" ? new URLSearchParams({ view: "list" }) : new URLSearchParams(), { replace: true }); setAllMatching(false); }}>Clear</Button>}
        </div>
        {filters.cheque && <p className="text-xs text-muted-foreground">Funds that have not stated a cheque range are not shown while a cheque size is chosen.</p>}
        {filters.cold_outreach && <p className="text-xs text-muted-foreground">Shows funds marked as sometimes or always taking cold outreach. Funds with no information on this are not shown.</p>}
        {filters.has_email && <p className="text-xs text-muted-foreground">Shows funds with an email on file for the fund or for someone at it. Open the fund to see the address.</p>}
        {filters.active && <p className="text-xs text-muted-foreground">Actively investing means a person marked the fund as investing. It is not guessed from news.</p>}

        {funds.isError ? (
          <InlineNotice tone="danger" title="Could not load the funds" action={<Button variant="outline" size="sm" onClick={() => funds.refetch()} className="max-sm:h-11">Retry</Button>}>
            {(funds.error as Error).message}
          </InlineNotice>
        ) : funds.isLoading ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2" aria-busy="true" aria-label="Loading funds">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="space-y-2 rounded-xl border bg-card p-4"><Skeleton className="h-4 w-1/2" /><Skeleton className="h-3 w-1/3" /><Skeleton className="h-3 w-full" /><Skeleton className="h-5 w-2/3" /></div>
            ))}
          </div>
        ) : items.length === 0 ? (
          anyFilter ? (
            <EmptyState variant="no-results" title="No funds match" description="Try fewer filters. Funds without a stated cheque range or stage do not match those filters." action={{ label: "Clear filters", onClick: () => { setQ(""); setSp(new URLSearchParams(), { replace: true }); } }} className="rounded-xl py-16" />
          ) : (
            <EmptyState icon={Landmark} title={empty ? "No funds loaded yet" : "No funds to show"} description="The directory is loaded and checked by the Plutomis team. Funds will appear here once they are added." className="rounded-xl py-16" />
          )
        ) : (
          <>
            {canWrite && (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                <label className="flex min-h-9 items-center gap-2 max-sm:min-h-11">
                  <Checkbox checked={allOnPage} onCheckedChange={togglePage} className="size-5" aria-label="Select all funds shown" />
                  Select the funds shown
                </label>
                {allOnPage && total > items.length && !allMatching && (
                  <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setAllMatching(true)}>Select all {total.toLocaleString()} matching funds{total > SAVE_CAP ? ` (the first ${SAVE_CAP} are saved)` : ""}</Button>
                )}
                {allMatching && <span className="text-muted-foreground">All {Math.min(total, SAVE_CAP).toLocaleString()} matching funds selected.</span>}
              </div>
            )}
            <ul className={cn("gap-3", view === "cards" ? "grid grid-cols-1 md:grid-cols-2" : "flex flex-col")} aria-label="Funds" aria-busy={funds.isFetching}>
              {items.map((f) => <FundRow key={f.id} fund={f} view={view} canSelect={canWrite} selected={allMatching || selected.has(f.id)} onToggle={() => toggle(f.id)} onWarm={prefetchFund} />)}
            </ul>
            <InfiniteListFooter
              loaded={items.length}
              total={total}
              hasMore={funds.hasMore}
              isLoadingMore={funds.isLoadingMore}
              failed={funds.loadMoreFailed}
              errorMessage={(funds.query.error as Error | null)?.message}
              onLoadMore={funds.loadMore}
              onRetry={() => funds.query.fetchNextPage()}
              noun="funds"
            />
          </>
        )}
      </div>

      {canWrite && saveCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t bg-background/95 p-3 backdrop-blur supports-[backdrop-filter]:bg-background/80" role="region" aria-label="Selected funds">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2">
            <p className="text-sm"><span className="font-medium">{saveCount.toLocaleString()}</span> {saveCount === 1 ? "fund" : "funds"} selected</p>
            <div className="flex items-center gap-2 max-sm:w-full">
              <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={() => { setSelected(new Set()); setAllMatching(false); }}>Clear selection</Button>
              <Button onClick={openSave} className="max-sm:h-11 max-sm:flex-1"><ListPlus aria-hidden /> Save as list</Button>
            </div>
          </div>
        </div>
      )}
      <SaveFundsDialog open={!!saveTarget} onOpenChange={(o) => { if (!o) setSaveTarget(null); }} target={saveTarget} />
    </PageContainer>
  );
}
