"use client";

/**
 * One fund: who it is, what it says it invests in, and the people who write its cheques (with their LinkedIn profile when the fund's own page
 * states it). The page is a set of tabs. "Overview" is the only one today; the Portfolio tab of a later change is added to FUND_TABS below and
 * rendered in the marked slot, without touching the rest of the page.
 */
import { safeExternalUrl, safeLinkedInUrl, safeWebsiteUrl } from "@/lib/safe-link";
import { useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Check, ExternalLink, ListPlus, Loader2, Plus } from "lucide-react";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState, InfiniteListFooter, KeyValueList, PageContainer, PageHeader, SectionCard } from "@/components/ds";
import { ColdOutreachChip, ContactMethodChip, InvestingBadge, NOT_ON_PAGE_REASON, NotOnPageBadge, SectorChips, StageChips, TypeChip, UnconfirmedToggle, UnverifiedBadge } from "@/components/funds/FundBadges";
import { CopyButton } from "@/components/funds/CopyButton";
import { PortfolioTab } from "@/components/funds/PortfolioTab";
import { SaveFundsDialog } from "@/components/funds/SaveFundsDialog";
import { fundKey } from "@/components/raise/fund-prefetch";
import { useAddTarget } from "@/components/raise/raise-hooks";
import { useFundingSuite } from "@/hooks/useFundingSuite";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { useInfiniteList } from "@/hooks/useInfiniteList";
import { ApiError } from "@/lib/api/http";
import { getFund, getFundPeoplePage, type FundPerson, type FundProfile } from "@/lib/api/fundraising-api";
import { chequeText } from "@/lib/fundraising";

/** A tab of the fund page. Add an entry (key, label, render) to show another tab, for example Portfolio. */
export interface FundTab {
  key: string;
  label: string;
  render: (fund: FundProfile) => ReactNode;
}

function PersonRow({ p }: { p: FundPerson }) {
  const unconfirmed = p.evidence === "unconfirmed";
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3" data-testid="fund-person" data-evidence={unconfirmed ? "unconfirmed" : "page"}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <span className="min-w-0 break-words">{p.name}</span>
          {unconfirmed ? <NotOnPageBadge /> : p.decision_maker && <Badge variant="secondary" className="font-normal">Decision maker</Badge>}
        </p>
        <p className="text-xs text-muted-foreground">{p.title || "Title not stated"}</p>
      </div>
      {unconfirmed ? (
        // lower trust: no email, no links, nothing to act on, and the reason is said
        <p className="min-w-0 text-xs text-muted-foreground" data-testid="person-no-actions">{NOT_ON_PAGE_REASON}</p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {p.email && (
            <span className="inline-flex items-center text-sm" data-testid="person-email">
              <a href={`mailto:${p.email}`} className="underline-offset-2 hover:underline">{p.email}</a>
              <CopyButton value={p.email} label={`email of ${p.name}`} />
            </span>
          )}
          {safeExternalUrl(p.twitter_url) && (
            <a href={safeExternalUrl(p.twitter_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1 text-sm underline-offset-2 hover:underline max-sm:min-h-11">
              Twitter <ExternalLink className="size-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {p.has_linkedin && safeLinkedInUrl(p.linkedin_url) ? (
            <a href={safeLinkedInUrl(p.linkedin_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-9 items-center gap-1 text-sm underline-offset-2 hover:underline max-sm:min-h-11">
              LinkedIn profile <ExternalLink className="size-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
            </a>
          ) : (
            <span className="text-xs text-muted-foreground">No LinkedIn profile on file</span>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The people of the fund, 50 at a time. The first 50 came with the profile; the rest load as the list scrolls. People whose name was not found on the fund's page are
 * left out until the person turns the switch on; the count of them comes with the profile.
 */
function PeopleList({ fund }: { fund: FundProfile }) {
  const { workspaceId } = useWorkspace();
  const [showUnconfirmed, setShowUnconfirmed] = useState(false);
  const unconfirmedCount = fund.people_unconfirmed ?? 0;
  const total = fund.people_total ?? fund.people.length;
  const people = useInfiniteList<FundPerson, number>({
    queryKey: ["fundraising", workspaceId, "fund-people", fund.slug, showUnconfirmed ? "with-unconfirmed" : "confirmed"],
    enabled: !!workspaceId,
    firstCursor: 0,
    getId: (p) => p.id,
    // the profile's first 50 are the confirmed people: they are the first page only while the switch is off
    ...(showUnconfirmed ? {} : { initialPage: { items: fund.people, total, next: fund.people.length < total ? fund.people.length : null } }),
    fetchPage: async (offset, signal) => {
      const page = await getFundPeoplePage(fund.slug, offset, signal, showUnconfirmed);
      return { items: page.items, total: page.total, next: page.next_offset };
    },
  });
  return (
    <>
      <UnconfirmedToggle id="people-unconfirmed" checked={showUnconfirmed} onChange={setShowUnconfirmed} count={unconfirmedCount} className="mb-2" />
      {people.items.length === 0 && !people.isLoading && (
        <p className="py-3 text-sm text-muted-foreground">None of the people on file were found on the fund's page.</p>
      )}
      <ul className="divide-y" aria-label="People at this fund">
        {people.items.map((p) => <PersonRow key={p.id} p={p} />)}
      </ul>
      <InfiniteListFooter
        loaded={people.items.length}
        total={people.total}
        hasMore={people.hasMore}
        isLoadingMore={people.isLoadingMore}
        failed={people.loadMoreFailed}
        errorMessage={(people.query.error as Error | null)?.message}
        onLoadMore={people.loadMore}
        onRetry={() => people.query.fetchNextPage()}
        noun="people"
      />
    </>
  );
}

function Overview({ fund }: { fund: FundProfile }) {
  const cheque = chequeText(fund.cheque_min_usd, fund.cheque_max_usd);
  // the counts come from the whole team (the server); the names are those on the first page, decision makers first
  const noProfile = fund.people.filter((p) => p.decision_maker && !p.has_linkedin);
  const noProfileCount = fund.people_without_linkedin ?? noProfile.length;
  const dms = fund.decision_makers || fund.people.filter((p) => p.decision_maker).length;
  const individual = fund.fund_type === "angel_investor";
  return (
    <div className="space-y-6">
      <SectionCard title={individual ? "About" : "What the fund says"}>
        {fund.description ? <p className="mb-4 text-sm">{fund.description}</p> : <p className="mb-4 text-sm text-muted-foreground">No description on file.</p>}
        <KeyValueList
          items={[
            { label: "Type", value: fund.fund_type_label },
            // an individual angel investor often states none of these: show only what is on file instead of a column of "Not stated"
            ...(individual && !fund.stages.length ? [] : [{ label: "Stages", value: fund.stages.length ? <StageChips items={fund.stages} max={6} /> : "Not stated" }]),
            ...(individual && !fund.sectors.length ? [] : [{ label: "Sectors", value: fund.sectors.length ? <SectorChips items={fund.sectors} max={8} /> : "Not stated" }]),
            ...(individual && !cheque ? [] : [{ label: "Cheque size", value: cheque ?? "Not stated" }]),
            ...(individual && !fund.hq_city ? [] : [{ label: "Based in", value: [fund.hq_city, fund.country].filter(Boolean).join(", ") || "Not stated" }]),
          ]}
        />
        <p className="mt-4 text-xs text-muted-foreground">
          These are the fund's own words, not what it has done.{" "}
          {safeExternalUrl(fund.source_url) ? <>Read from <a href={safeExternalUrl(fund.source_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">the fund's page<span className="sr-only"> (opens in a new tab)</span></a>.</> : "No source page is recorded."}
          {!fund.verified && " Nobody has checked this against the source yet."}
        </p>
      </SectionCard>

      {(fund.contact_method || fund.cold_outreach || fund.contact_email || fund.twitter_url) && (
        <SectionCard title="Contact">
          {(fund.contact_method || fund.cold_outreach) && (
            <div className="mb-3 flex flex-wrap gap-1.5" aria-label="How to approach this fund">
              {fund.contact_method && <ContactMethodChip method={fund.contact_method} />}
              {fund.cold_outreach && <ColdOutreachChip value={fund.cold_outreach} />}
            </div>
          )}
          <KeyValueList
            items={[
              ...(fund.contact_email ? [{ label: "Email", value: (
                <span className="inline-flex items-center" data-testid="fund-email">
                  <a href={`mailto:${fund.contact_email}`} className="underline-offset-2 hover:underline">{fund.contact_email}</a>
                  <CopyButton value={fund.contact_email} label="the fund email" />
                </span>
              ) }] : []),
              ...(fund.twitter_url && safeExternalUrl(fund.twitter_url) ? [{ label: "Twitter", value: (
                <a href={safeExternalUrl(fund.twitter_url) ?? undefined} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                  {fund.twitter_url.replace(/^https?:\/\/(www\.|mobile\.)?/, "")} <ExternalLink className="size-3.5" aria-hidden /><span className="sr-only">(opens in a new tab)</span>
                </a>
              ) }] : []),
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">Addresses are shown as the source list gives them. Check one before you rely on it.</p>
        </SectionCard>
      )}

      <SectionCard title="People">
        {fund.people.length === 0 && (fund.people_unconfirmed ?? 0) === 0 ? (
          <EmptyState
            title={individual ? "An individual investor" : "No people on file yet"}
            description={individual ? "This is one person, so there is no team to list. Saving it as a list adds nobody unless a person with a LinkedIn profile is on file." : "The team of this fund has not been added to the directory."}
            className="py-8"
          />
        ) : (
          <>
            {noProfileCount > 0 && (
              <InlineNotice tone="warning" className="mb-3" title={`${noProfileCount} of ${dms} decision ${dms === 1 ? "maker has" : "makers have"} no LinkedIn profile on file`}>
                When you save this fund as a list, these people are not added, because a list finds people by their LinkedIn profile: {noProfile.slice(0, 8).map((p) => p.name).join(", ")}{noProfileCount > Math.min(noProfile.length, 8) ? ` and ${noProfileCount - Math.min(noProfile.length, 8)} more` : ""}.
              </InlineNotice>
            )}
            <PeopleList fund={fund} />
          </>
        )}
      </SectionCard>
    </div>
  );
}

/** The tabs of the page. Overview is first and the default. */
export const FUND_TABS: FundTab[] = [
  { key: "overview", label: "Overview", render: (fund) => <Overview fund={fund} /> },
  { key: "portfolio", label: "Portfolio", render: (fund) => <PortfolioTab fundSlug={fund.slug} fundName={fund.name} statedSectors={fund.sectors} statedStages={fund.stages} /> },
];

export default function FundProfilePage() {
  const { slug = "" } = useParams();
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const [saveOpen, setSaveOpen] = useState(false);
  const [tab, setTab] = useState(FUND_TABS[0].key);
  const suite = useFundingSuite();
  const add = useAddTarget();
  const [added, setAdded] = useState<string | null>(null);
  const fund = useQuery({
    queryKey: fundKey(workspaceId, slug),
    enabled: !!workspaceId && !!slug,
    queryFn: ({ signal }) => getFund(slug, signal),
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  const f = fund.data;
  const notFound = fund.error instanceof ApiError && fund.error.status === 404;

  return (
    <PageContainer width="wide">
      <PageHeader
        title={f?.name ?? "VC fund"}
        documentTitle={f?.name ?? "VC fund"}
        breadcrumb={[{ label: "VC funds", to: "/funds" }, { label: f?.name ?? "Fund" }]}
        status={f && <span className="flex flex-wrap items-center gap-2"><TypeChip type={f.fund_type} label={f.fund_type_label} /><InvestingBadge status={f.investing} />{!f.verified && <UnverifiedBadge />}</span>}
        description={f ? [f.hq_city, f.country].filter(Boolean).join(", ") : undefined}
        actions={
          f && (
            <>
              {safeWebsiteUrl(f.website) && (
                <Button asChild variant="outline" className="max-sm:h-11">
                  <a href={safeWebsiteUrl(f.website) ?? undefined} target="_blank" rel="noopener noreferrer">Website <ExternalLink aria-hidden /><span className="sr-only">(opens in a new tab)</span></a>
                </Button>
              )}
              {canWrite && <Button variant={suite.enabled ? "outline" : "default"} onClick={() => setSaveOpen(true)} className="max-sm:h-11"><ListPlus aria-hidden /> Save as list</Button>}
              {/* with the Funding suite on: put the fund itself in the raise pipeline (nothing is sent; the people stay a separate "save as list") */}
              {canWrite && suite.enabled && (added ? (
                <Button asChild variant="secondary" className="max-sm:h-11" data-testid="fund-in-pipeline"><Link to={`/raise/pipeline?investor=${encodeURIComponent(added)}`}><Check aria-hidden /> In your pipeline</Link></Button>
              ) : (
                <Button className="max-sm:h-11" disabled={add.isPending} onClick={() => add.mutate(f.id, { onSuccess: ({ target }) => setAdded(target.id) })}>
                  {add.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Plus aria-hidden />} Add to raise pipeline
                </Button>
              ))}
            </>
          )
        }
      />

      {fund.isLoading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading the fund">
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </div>
      ) : notFound ? (
        <EmptyState variant="no-results" title="Fund not found" description="This fund is not in the directory, or its address changed." action={{ label: "Back to VC funds", href: "/funds" }} className="rounded-xl py-16" />
      ) : fund.isError ? (
        <InlineNotice tone="danger" title="Could not load this fund" action={<Button variant="outline" size="sm" onClick={() => fund.refetch()} className="max-sm:h-11">Retry</Button>}>
          {(fund.error as Error).message}
        </InlineNotice>
      ) : f ? (
        <Tabs value={tab} onValueChange={setTab}>
          {FUND_TABS.length > 1 && (
            <TabsList className="h-auto w-full flex-wrap justify-start sm:w-auto">
              {FUND_TABS.map((t) => <TabsTrigger key={t.key} value={t.key}>{t.label}</TabsTrigger>)}
            </TabsList>
          )}
          {FUND_TABS.map((t) => <TabsContent key={t.key} value={t.key} className="mt-4">{t.render(f)}</TabsContent>)}
        </Tabs>
      ) : null}
      <SaveFundsDialog open={saveOpen} onOpenChange={setSaveOpen} target={f ? { fundIds: [f.id], label: f.name, suggestedName: `${f.name} team` } : null} />
    </PageContainer>
  );
}
