/** The deals by year: a section per year, a card per company with sector and stage chips, its founders and the page the row came from. */
import { ExternalLink } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { CountChip, InfiniteListFooter, Tag } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { NotOnPageBadge } from "@/components/funds/FundBadges";
import { useInfiniteList } from "@/hooks/useInfiniteList";
import { fundraisingPortfolioApi, type PortfolioDeal } from "@/lib/api/fundraising-portfolio-api";
import { SECTOR_LABELS, STAGE_LABELS, YEAR_NOT_STATED, labelOf, safeHref } from "@/lib/fundraising-portfolio";

const extLink = "inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2";

function DealCard({ deal }: { deal: PortfolioDeal }) {
  const site = safeHref(deal.company_url);
  const source = safeHref(deal.source_url);
  const unconfirmed = deal.evidence === "unconfirmed";
  return (
    <li className={`min-w-0 space-y-2 rounded-lg border bg-card p-3 text-card-foreground ${unconfirmed ? "border-dashed" : ""}`} data-testid="portfolio-deal" data-evidence={unconfirmed ? "unconfirmed" : "page"}>
      <div className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 break-words text-sm font-semibold">
          {site ? <a href={site} target="_blank" rel="noopener noreferrer" className={extLink}>{deal.company}<ExternalLink aria-hidden className="size-3 shrink-0" /><span className="sr-only"> (opens the company site in a new tab)</span></a> : deal.company}
        </h4>
        {unconfirmed ? <NotOnPageBadge className="h-auto min-h-5 whitespace-normal text-left" /> : !deal.verified && <span title="Read from a public page and not checked by a person yet"><Tag>Unverified</Tag></span>}
      </div>
      {(deal.sector || deal.stage) && (
        <div className="flex flex-wrap gap-1">
          {deal.sector && <Tag>{labelOf(SECTOR_LABELS, deal.sector)}</Tag>}
          {deal.stage && <Tag>{labelOf(STAGE_LABELS, deal.stage)}</Tag>}
        </div>
      )}
      {deal.founders.length > 0 ? (
        <ul className="space-y-0.5 text-sm" aria-label={`Founders of ${deal.company}`}>
          {deal.founders.map((f) => {
            const li = safeHref(f.linkedin_url);
            return (
              <li key={`${f.name}|${f.linkedin_url ?? ""}`} className="flex flex-wrap items-center gap-x-2 break-words">
                <span>{f.name}</span>
                {li && <a href={li} target="_blank" rel="noopener noreferrer" className={`${extLink} text-xs`} aria-label={`${f.name} on LinkedIn (opens in a new tab)`}>LinkedIn<ExternalLink aria-hidden className="size-3" /></a>}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">Founders not on file</p>
      )}
      {source && <a href={source} target="_blank" rel="noopener noreferrer" className={`${extLink} text-xs`}>Source<ExternalLink aria-hidden className="size-3" /><span className="sr-only"> for {deal.company} (opens in a new tab)</span></a>}
    </li>
  );
}

function YearSection({ year, deals, count }: { year: number | null; deals: PortfolioDeal[]; count: number }) {
  const undated = year === null;
  const id = `portfolio-year-${undated ? "not-stated" : year}`;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={id} className="text-base font-semibold tabular-nums">{undated ? YEAR_NOT_STATED : year}</h3>
        <CountChip>{count}</CountChip>
        {undated && <span className="text-xs text-muted-foreground">The source lists these companies without a year.</span>}
      </div>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {deals.map((d) => <DealCard key={d.id} deal={d} />)}
      </ul>
    </section>
  );
}

/** Consecutive deals of the same year form one section (the server sends newest year first, the undated last), so a year can carry on across pages. */
export function groupDealsByYear(deals: PortfolioDeal[]): Array<{ year: number | null; deals: PortfolioDeal[] }> {
  const out: Array<{ year: number | null; deals: PortfolioDeal[] }> = [];
  for (const d of deals) {
    const last = out[out.length - 1];
    if (last && last.year === d.year) last.deals.push(d);
    else out.push({ year: d.year, deals: [d] });
  }
  return out;
}

/**
 * The deals by year, 50 at a time: the next 50 load as the list scrolls (or with Load more). The count beside a year is the server's count for the whole
 * year (`yearCounts`, from deals_by_year), not the part loaded so far.
 */
export function PortfolioDeals({ slug, yearCounts, includeUnconfirmed = false }: { slug: string; yearCounts: Array<{ year: number | null; count: number }>; includeUnconfirmed?: boolean }) {
  const deals = useInfiniteList<PortfolioDeal, number>({
    queryKey: ["fundraising-portfolio", slug, "deals", includeUnconfirmed ? "with-unconfirmed" : "confirmed"],
    firstCursor: 0,
    getId: (d) => d.id,
    fetchPage: async (offset, signal) => {
      const page = await fundraisingPortfolioApi.deals(slug, offset, signal, includeUnconfirmed);
      return { items: page.items, total: page.total, next: page.next_offset };
    },
  });
  const countOf = (year: number | null) => yearCounts.find((y) => y.year === year)?.count;
  if (deals.isLoading) return <div className="space-y-3" aria-busy="true" aria-label="Loading the deals"><Skeleton className="h-6 w-24" /><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}</div></div>;
  if (deals.isError) return <InlineNotice tone="danger" title="Could not load the deals" action={<Button variant="outline" size="sm" onClick={() => deals.refetch()} className="max-sm:h-11">Retry</Button>}>{(deals.error as Error).message}</InlineNotice>;
  return (
    <div className="space-y-5">
      {groupDealsByYear(deals.items).map((g) => <YearSection key={g.year ?? "not-stated"} year={g.year} deals={g.deals} count={countOf(g.year) ?? g.deals.length} />)}
      <InfiniteListFooter
        loaded={deals.items.length}
        total={deals.total}
        hasMore={deals.hasMore}
        isLoadingMore={deals.isLoadingMore}
        failed={deals.loadMoreFailed}
        errorMessage={(deals.query.error as Error | null)?.message}
        onLoadMore={deals.loadMore}
        onRetry={() => deals.query.fetchNextPage()}
        noun="companies"
      />
    </div>
  );
}
