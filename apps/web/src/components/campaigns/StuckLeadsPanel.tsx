"use client";

/**
 * Leads of this campaign that sat in a status too long (rules and thresholds are the server's: GET /campaigns/:id/stuck). Each group
 * opens the Audience tab filtered to that status. An error is shown as an error, an empty result as good news.
 */
import { useQuery } from "@tanstack/react-query";
import { CheckCircle2, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { campaignOverviewApi, campaignOverviewKeys } from "@/lib/api/campaign-overview-api";
import { InlineNotice } from "./targeting/InlineNotice";

export function StuckLeadsPanel({ campaignId, onOpenAudience }: { campaignId: string; onOpenAudience: (status: string) => void }) {
  const { workspaceId } = useWorkspace();
  const q = useQuery({
    queryKey: campaignOverviewKeys.stuck(workspaceId, campaignId),
    queryFn: ({ signal }) => campaignOverviewApi.stuck(campaignId, signal),
    enabled: !!workspaceId,
    staleTime: 30_000,
  });
  const data = q.data;
  return (
    <section aria-labelledby="stuck-leads-title" className="min-w-0 rounded-xl border bg-card text-card-foreground">
      <header className="p-4 pb-3 md:px-5 md:pt-5">
        <h3 id="stuck-leads-title" className="text-base font-semibold leading-6">
          Stuck leads{data && data.total > 0 ? <span className="ml-1.5 tabular-nums text-muted-foreground">({data.total.toLocaleString()})</span> : null}
        </h3>
        <p className="mt-0.5 text-sm text-muted-foreground">Leads that have waited longer than they should</p>
      </header>
      <div className="px-4 pb-4 md:px-5 md:pb-5">
        {q.isError && !data ? (
          <InlineNotice
            tone="danger"
            action={
              <Button variant="outline" size="sm" onClick={() => q.refetch()} className="max-sm:h-11">
                Retry
              </Button>
            }
          >
            Could not check for stuck leads.
          </InlineNotice>
        ) : !data ? (
          <div className="space-y-2" aria-busy="true" aria-label="Checking for stuck leads">
            <Skeleton className="h-12 w-full motion-reduce:animate-none" />
            <Skeleton className="h-12 w-full motion-reduce:animate-none" />
          </div>
        ) : data.groups.length === 0 ? (
          <p className="flex items-center gap-2 rounded-lg bg-success-bg px-3 py-3 text-sm text-success-fg">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden /> No stuck leads right now.
          </p>
        ) : (
          <ul className="space-y-2">
            {data.groups.map((g) => (
              <li key={g.code} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border bg-warning-bg/40 px-3 py-2.5">
                <div className="flex min-w-0 items-start gap-2.5">
                  <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-medium tabular-nums">{g.count.toLocaleString()}</span> {g.label.charAt(0).toLowerCase() + g.label.slice(1)}
                    </p>
                    {g.samples.length > 0 && (
                      <p className="truncate text-xs text-muted-foreground">
                        {g.samples.map((s) => s.name).join(", ")}
                        {g.count > g.samples.length ? ` and ${g.count - g.samples.length} more` : ""}
                      </p>
                    )}
                  </div>
                </div>
                <Button variant="outline" size="sm" className="h-8 max-sm:h-11" onClick={() => onOpenAudience(g.status)}>
                  View leads
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
