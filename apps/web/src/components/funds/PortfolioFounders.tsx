/** "Portfolio founders to contact": the founders the sources name, with a copy-LinkedIn-links and a CSV export. It only copies or exports; nothing is sent from here. */
import { useState } from "react";
import { Copy, Download, ExternalLink } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { InfiniteListFooter, SectionCard } from "@/components/ds";
import { NOT_ON_PAGE_REASON, NotOnPageBadge } from "@/components/funds/FundBadges";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useInfiniteList } from "@/hooks/useInfiniteList";
import { fundraisingPortfolioApi, type OutreachFounder, type PortfolioPage } from "@/lib/api/fundraising-portfolio-api";
import { founderCsvFilename, founderLinkList, foundersCsv, safeHref } from "@/lib/fundraising-portfolio";
import { saveBlob } from "@/lib/saved-funnel";

/** Every CONFIRMED founder of the fund, fetched page by page for the two actions that need them all (copy the links, download the CSV). 5,000 at most. Founders named only by deals that were not found on the fund's page are never exported. */
async function allFounders(slug: string): Promise<OutreachFounder[]> {
  const out: OutreachFounder[] = [];
  let offset: number | null = 0;
  for (let i = 0; i < 100 && offset !== null; i++) {
    const page: PortfolioPage<OutreachFounder> = await fundraisingPortfolioApi.founders(slug, offset);
    out.push(...page.items);
    offset = page.next_offset;
  }
  return out;
}

export function PortfolioFounders({ fundName, fundSlug, total, includeUnconfirmed = false }: { fundName: string; fundSlug: string; total?: number; includeUnconfirmed?: boolean }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const founders = useInfiniteList<OutreachFounder, number>({
    queryKey: ["fundraising-portfolio", fundSlug, "founders", includeUnconfirmed ? "with-unconfirmed" : "confirmed"],
    firstCursor: 0,
    getId: (f) => `${f.name}|${f.company}|${f.year ?? "none"}|${f.linkedin_url ?? ""}`,
    fetchPage: async (offset, signal) => {
      const page = await fundraisingPortfolioApi.founders(fundSlug, offset, signal, includeUnconfirmed);
      return { items: page.items, total: page.total, next: page.next_offset };
    },
  });
  const count = founders.total ?? total ?? founders.items.length;
  // the copy and the CSV only ever hold confirmed founders: while the switch shows the others, the confirmed total (from the summary) decides
  const exportable = includeUnconfirmed ? (total ?? 0) : count;

  /** The links and the CSV cover everyone, not only the people on screen: they read the rest page by page when pressed. */
  const everyone = async (): Promise<OutreachFounder[] | null> => {
    setBusy(true);
    setStatus("Preparing the list of every founder.");
    try {
      // the copy and the CSV never include a founder whose deals were not found on the fund's page, even while the switch shows them
      return founders.hasMore || includeUnconfirmed ? await allFounders(fundSlug) : founders.items;
    } catch (e) {
      setStatus("Could not read every founder. Try again.");
      toast.error("Could not read every founder", { description: e instanceof Error ? e.message : undefined });
      return null;
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    const all = await everyone();
    if (!all) return;
    const links = founderLinkList(all);
    if (!links) { setStatus("No founder here has a LinkedIn link on file."); toast("No founder here has a LinkedIn link on file"); return; }
    const linkCount = links.split("\n").length;
    try {
      await navigator.clipboard.writeText(links);
      setStatus(`Copied ${linkCount} LinkedIn ${linkCount === 1 ? "link" : "links"}.`);
      toast.success("LinkedIn links copied");
    } catch {
      setStatus("Could not copy. Your browser blocked it.");
      toast.error("Could not copy the links", { description: "Your browser blocked access to the clipboard." });
    }
  };
  const download = async () => {
    const all = await everyone();
    if (!all) return;
    saveBlob(new Blob([foundersCsv(all, fundName)], { type: "text/csv;charset=utf-8" }), founderCsvFilename(fundSlug));
    setStatus(`Downloaded a CSV of ${all.length} ${all.length === 1 ? "founder" : "founders"}.`);
  };

  return (
    <SectionCard
      title="Portfolio founders to contact"
      description={`Founders this fund has backed, as named by the sources. They can tell you what the fund is like to work with, or introduce you. This only copies or exports: nothing is sent.${includeUnconfirmed ? " Copy and CSV leave out names not found on the fund's page." : ""}`}
      actions={
        <>
          <Button variant="outline" size="sm" onClick={copy} disabled={exportable === 0 || busy}>
            <Copy aria-hidden />Copy LinkedIn links
          </Button>
          <Button variant="outline" size="sm" onClick={download} disabled={exportable === 0 || busy}>
            <Download aria-hidden />Download CSV
          </Button>
        </>
      }
    >
      <p role="status" aria-live="polite" className="sr-only">{status}</p>
      {founders.isLoading ? (
        <div className="space-y-2" aria-busy="true" aria-label="Loading the founders">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
      ) : founders.isError ? (
        <InlineNotice tone="danger" title="Could not load the founders" action={<Button variant="outline" size="sm" onClick={() => founders.refetch()} className="max-sm:h-11">Retry</Button>}>{(founders.error as Error).message}</InlineNotice>
      ) : founders.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">No founders are named for this fund's deals yet.</p>
      ) : (
        <div className="space-y-1">
          <ul className="divide-y rounded-md border">
            {founders.items.map((f) => {
              const unconfirmed = f.evidence === "unconfirmed";
              const li = unconfirmed ? null : safeHref(f.linkedin_url);
              return (
                <li key={`${f.name}|${f.company}|${f.year ?? "none"}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-sm" data-testid="portfolio-founder" data-evidence={unconfirmed ? "unconfirmed" : "page"}>
                  <span className="min-w-0 break-words"><span className="font-medium">{f.name}</span><span className="text-muted-foreground">, {f.company}{f.year !== null ? ` (${f.year})` : ""}</span></span>
                  {unconfirmed ? (
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"><NotOnPageBadge /><span className="text-xs text-muted-foreground">{NOT_ON_PAGE_REASON}</span></span>
                  ) : li ? (
                    <a href={li} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline" aria-label={`${f.name} on LinkedIn (opens in a new tab)`}>
                      LinkedIn<ExternalLink aria-hidden className="size-3" />
                    </a>
                  ) : (
                    <span className="text-xs text-muted-foreground">No LinkedIn link on file</span>
                  )}
                </li>
              );
            })}
          </ul>
          <InfiniteListFooter
            loaded={founders.items.length}
            total={founders.total}
            hasMore={founders.hasMore}
            isLoadingMore={founders.isLoadingMore}
            failed={founders.loadMoreFailed}
            errorMessage={(founders.query.error as Error | null)?.message}
            onLoadMore={founders.loadMore}
            onRetry={() => founders.query.fetchNextPage()}
            noun="founders"
          />
        </div>
      )}
    </SectionCard>
  );
}
