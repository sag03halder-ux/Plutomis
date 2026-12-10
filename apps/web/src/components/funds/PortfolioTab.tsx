/**
 * The Portfolio tab of a fund's profile: the startups the fund backed by year, what it really backs (compared with what it says), whether it is deploying now,
 * and the founders to contact. Data is global and read only (GET /api/v1/fundraising/funds/:slug/portfolio). States: loading, error with Retry, and an empty state
 * that says plainly that no portfolio data is on file yet.
 *
 * Wiring (FundProfile.tsx, added once the fund pages are on master):
 *   <PortfolioTab fundSlug={fund.slug} fundName={fund.name} statedSectors={fund.sectors} statedStages={fund.stages} />
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { EmptyState, SectionCard, StatusBadge } from "@/components/ds";
import { UnconfirmedToggle } from "@/components/funds/FundBadges";
import { Skeleton } from "@/components/ui/skeleton";
import { fundraisingPortfolioApi, type FundPortfolio } from "@/lib/api/fundraising-portfolio-api";
import { dealsText } from "@/lib/fundraising-portfolio";
import { PortfolioDeals } from "./PortfolioDeals";
import { PortfolioFocus } from "./PortfolioFocus";
import { PortfolioFounders } from "./PortfolioFounders";

export interface PortfolioTabProps {
  fundSlug: string;
  fundName: string;
  /** What the fund says it backs (sector keys such as "fintech"), from its profile. Empty when unknown. */
  statedSectors?: string[];
  /** Stage keys such as "seed". */
  statedStages?: string[];
}

function Loading() {
  return (
    <div className="space-y-4" aria-busy="true">
      <p role="status" className="sr-only">Loading the portfolio</p>
      <Skeleton className="h-20 w-full" />
      <Skeleton className="h-48 w-full" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 w-full" />)}
      </div>
    </div>
  );
}

function ActivityBanner({ data }: { data: FundPortfolio }) {
  const { activity } = data;
  const unconfirmed = data.unconfirmed_deals ?? 0;
  const years = data.deals_by_year.filter((y) => y.year !== null).length;
  const undated = data.undated_deals;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card p-4" aria-label="Is this fund investing now">
      <StatusBadge tone={activity.verdict === "active" ? "success" : "neutral"} pulse={activity.verdict === "active"}>
        {activity.verdict === "active" ? "Active now" : activity.verdict === "quiet" ? "Quiet" : "Not enough data"}
      </StatusBadge>
      <div className="min-w-0 text-sm">
        <p className="font-medium">
          {activity.last_deal_year !== null ? (
            <>
              {`Latest deal on file: ${activity.last_deal_year}`}
              <span className="font-normal text-muted-foreground">
                {`, ${dealsText(data.deals_total)} across ${years} ${years === 1 ? "year" : "years"}`}
                {undated > 0 ? `, ${undated} without a stated year` : ""}
              </span>
            </>
          ) : data.deals_total > 0 ? (
            `${dealsText(data.deals_total)} on file, none with a stated year`
          ) : unconfirmed > 0 ? (
            "No deals found on the fund's page"
          ) : (
            "No deals on file"
          )}
        </p>
        <p className="text-muted-foreground">{activity.reason}</p>
      </div>
    </div>
  );
}

/** The confirmed deals of a year plus the unconfirmed ones, for the section counts while the unconfirmed are shown. */
function sumYearCounts(a: Array<{ year: number | null; count: number }>, b: Array<{ year: number | null; count: number }>) {
  const out = new Map<number | null, number>();
  for (const y of [...a, ...b]) out.set(y.year, (out.get(y.year) ?? 0) + y.count);
  return [...out.entries()].map(([year, count]) => ({ year, count }));
}

export function PortfolioTab({ fundSlug, fundName, statedSectors = [], statedStages = [] }: PortfolioTabProps) {
  // companies and founders whose name was not found on the fund's page are left out until the person turns this on; the numbers above never include them
  const [showUnconfirmed, setShowUnconfirmed] = useState(false);
  const q = useQuery<FundPortfolio>({
    queryKey: ["fundraising-portfolio", fundSlug, "summary"],
    // the numbers over every deal; the deals and the founders load 50 at a time in their own lists
    queryFn: ({ signal }) => fundraisingPortfolioApi.get(fundSlug, signal, { lists: false }),
    staleTime: 5 * 60_000,
  });

  if (q.isPending) return <Loading />;
  if (q.isError) {
    return (
      <EmptyState
        variant="error"
        title="Could not load the portfolio"
        description={q.error instanceof Error && q.error.message ? q.error.message : "Something went wrong. Try again in a moment."}
        action={{ label: "Retry", onClick: () => void q.refetch() }}
      />
    );
  }
  const data = q.data;
  const unconfirmedDeals = data.unconfirmed_deals ?? 0;
  if (data.deals_total === 0 && unconfirmedDeals === 0) {
    return (
      <EmptyState
        variant="first-use"
        title="No portfolio data is on file yet"
        description={`We only list deals we can source from public pages, so an empty tab means nothing has been added for ${fundName} yet. It does not mean the fund has made no investments.`}
      />
    );
  }

  const yearCounts = showUnconfirmed ? sumYearCounts(data.deals_by_year, data.unconfirmed_by_year ?? []) : data.deals_by_year;
  return (
    <div className="space-y-6">
      <ActivityBanner data={data} />
      <UnconfirmedToggle id="portfolio-unconfirmed" checked={showUnconfirmed} onChange={setShowUnconfirmed} count={unconfirmedDeals} />
      {data.unverified_deals > 0 && (
        <p className="text-sm text-muted-foreground">
          {data.unverified_deals === data.deals_total ? "Every deal here is unverified" : `${data.unverified_deals} of ${data.deals_total} deals are unverified`}:
          they were read from the public pages linked on each card and have not been checked by a person yet. Check the source before you rely on a year or a founder.
        </p>
      )}
      {data.deals_total > 0 && (
        <SectionCard title="What they really back" description="Sectors and stages of the deals on file, next to what the fund says it backs.">
          <PortfolioFocus all={data.actual_focus.all} recent={data.actual_focus.last_3_years} statedSectors={statedSectors} statedStages={statedStages} undated={data.undated_deals} />
        </SectionCard>
      )}
      {(data.deals_total > 0 || showUnconfirmed) && (
        <SectionCard title="Startups by year" description="Newest first. Companies whose source states no year are listed last.">
          <PortfolioDeals slug={fundSlug} yearCounts={yearCounts} includeUnconfirmed={showUnconfirmed} />
        </SectionCard>
      )}
      {(data.deals_total > 0 || showUnconfirmed) && <PortfolioFounders fundName={fundName} fundSlug={fundSlug} total={data.founders_total} includeUnconfirmed={showUnconfirmed} />}
    </div>
  );
}

export default PortfolioTab;
