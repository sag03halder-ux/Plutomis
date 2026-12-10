"use client";

/**
 * The funnel of one campaign as a compact summary on the Overview tab: how many leads reached each step and the share that got there
 * from the step before. It reads the same endpoint as the Funnel tab (the server counts; nothing is recomputed here) over all time,
 * and the full view stays one click away. An error is shown as an error, never as zeros.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, Filter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { funnelApi, type BiggestLeak, type FunnelResult, type FunnelStage } from "@/lib/api/funnel-api";
import { describeRate, viewerTimeZone } from "@/lib/funnel";
import { queryKeys } from "@/lib/query";

export function CampaignFunnelSummary({ campaignId, onOpenFunnel, canOpenFunnel }: { campaignId: string; onOpenFunnel?: () => void; canOpenFunnel: boolean }) {
  const { workspaceId } = useWorkspace();
  const tz = useMemo(viewerTimeZone, []);
  const req = useMemo(() => ({ scope: { campaign_id: campaignId }, tz, times: false }), [campaignId, tz]);
  const q = useQuery<FunnelResult>({
    queryKey: queryKeys.funnel.run(workspaceId, { summary: true, ...req }),
    queryFn: ({ signal }) => funnelApi.run(req, signal),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
  const data = q.data;
  const stages = (data?.stages.filter((s) => s.tracked) ?? []) as FunnelStage[];
  const first = stages[0]?.reached ?? 0;
  const leak = data?.insights.find((i): i is BiggestLeak => i.kind === "biggest_leak");

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base font-semibold">Funnel</CardTitle>
            <p className="mt-0.5 text-sm text-muted-foreground">How far this campaign's leads got, all time</p>
          </div>
          {canOpenFunnel && (
            <Button variant="outline" size="sm" onClick={onOpenFunnel}>
              Open full funnel <ArrowRight />
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {q.isError && !data ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
            <span className="flex items-center gap-2">
              <AlertCircle className="size-4 shrink-0" /> Could not load the funnel. This is not zero, we just do not know.
            </span>
            <Button variant="outline" size="sm" onClick={() => q.refetch()}>
              Retry
            </Button>
          </div>
        ) : !data ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading the funnel">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="grid grid-cols-[7rem_1fr_4.5rem] items-center gap-3">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-4 w-12 justify-self-end" />
              </div>
            ))}
          </div>
        ) : first === 0 ? (
          <div className="flex flex-col items-center gap-1.5 py-6 text-center">
            <Filter className="size-5 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">Add leads to see your funnel</p>
            <p className="max-w-sm text-sm text-muted-foreground">Once leads are in the campaign and requests go out, each step shows here.</p>
          </div>
        ) : (
          <>
            <ol className="space-y-2" aria-label="Funnel steps">
              {stages.map((s, i) => {
                const rate = describeRate(s.step);
                const width = Math.max((s.reached / first) * 100, s.reached > 0 ? 1.5 : 0);
                return (
                  <li key={s.key} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto]">
                    <span className="truncate text-sm" title={s.label}>
                      {s.label}
                    </span>
                    <span className="block h-5 rounded-md bg-muted/50" role="img" aria-label={`${s.label}: ${s.reached.toLocaleString()} leads`}>
                      <span className="block h-full rounded-md bg-primary" style={{ width: `${width}%` }} />
                    </span>
                    <span className="min-w-[4.5rem] text-right text-sm tabular-nums">
                      <span className="font-medium">{s.reached.toLocaleString()}</span>
                      {i > 0 && (
                        <span className="ml-1.5 text-xs text-muted-foreground" title={rate.counts}>
                          {rate.percent ? `${rate.percent}${rate.directional ? "*" : ""}` : rate.counts}
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ol>
            <p className="text-xs text-muted-foreground">The percentage is the share that got here from the step before. * means fewer than 20 leads, so it is only a hint.</p>
            {leak && (
              <p className="rounded-md bg-muted px-3 py-2 text-sm">
                <span className="font-medium">Biggest leak: {leak.from_label} to {leak.to_label.toLowerCase()}.</span> {leak.lost.toLocaleString()} of {leak.sample.toLocaleString()} did not get further{leak.directional ? " (directional)" : ""}.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
