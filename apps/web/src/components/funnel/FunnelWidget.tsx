"use client";

/**
 * Dashboard widget "Outreach funnel": the funnel of the leads contacted in the Dashboard's range (7 days, 30 days or all time) as compact bars with their step rates,
 * the biggest leak in one line, and links to the full Funnels page and to the Outreach list of exactly those leads. It reads the same
 * endpoint as the Funnels page (the server counts), skips the time figures, and shows a skeleton, an empty state or an error that is
 * never a row of zeros.
 */
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, Check, Filter, Settings2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { savedFunnelsApi } from "@/lib/api/saved-funnels-api";
import { savedDrillUrl } from "@/lib/saved-funnel";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { funnelApi, type BiggestLeak, type FunnelResult, type FunnelStage } from "@/lib/api/funnel-api";
import { describeRate, drillUrl, presetPeriod, viewerTimeZone } from "@/lib/funnel";
import { RANGE_LABEL, type TimeRange } from "@/lib/dashboard-model";
import { queryKeys } from "@/lib/query";

const n = (v: number) => v.toLocaleString();

/** The Dashboard's range switch drives the funnel too: the leads contacted in the last 7 or 30 days, or all time. */
export function FunnelWidget({ range = "30d" }: { range?: TimeRange }) {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { isAdmin } = useWorkspaceRole();
  const tz = useMemo(viewerTimeZone, []);
  // the workspace setting: which saved funnel the widget shows (none: the built-in Outreach funnel)
  const setting = useQuery({ queryKey: queryKeys.funnel.saved(workspaceId, { widget: true }), queryFn: ({ signal }) => savedFunnelsApi.widget(signal), enabled: !!workspaceId, staleTime: 60_000 });
  const savedId = setting.data?.widget_funnel_id ?? null;
  // all time sends no period at all (and no anchor: there is no period to anchor)
  const req = useMemo(() => {
    const period = presetPeriod(range, tz);
    return { ...(period ? { ...period, anchor: "contacted_in_period" as const } : {}), tz, times: false };
  }, [tz, range]);
  const q = useQuery<FunnelResult>({
    queryKey: queryKeys.funnel.run(workspaceId, { widget: true, saved: savedId, ...req }),
    // a saved funnel brings its own period and scope by default; "all time" must not pick up its period, so it runs without defaults
    queryFn: async ({ signal }) => (savedId ? ((await savedFunnelsApi.run(savedId, { ...req, anchor: undefined, defaults: range !== "all" }, signal)) as unknown as FunnelResult) : funnelApi.run(req, signal)),
    enabled: !!workspaceId && (setting.isSuccess || setting.isError),
    staleTime: 60_000,
  });
  const shared = useQuery({ queryKey: queryKeys.funnel.saved(workspaceId, { scope: "shared", archived: false }), queryFn: ({ signal }) => savedFunnelsApi.list({ scope: "shared" }, signal), enabled: !!workspaceId && isAdmin });
  const choose = useMutation({
    mutationFn: (id: string | null) => savedFunnelsApi.setWidget(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.funnel.all(workspaceId) }),
    onError: (e) => toast.error("Could not change the funnel on the Dashboard", { description: (e as Error).message }),
  });
  const data = q.data;
  const stages = (data?.stages.filter((s) => s.tracked) ?? []) as FunnelStage[];
  const first = stages[0]?.reached ?? 0;
  const ctx = { from: data?.meta.from ?? (req as any).from, to: data?.meta.to ?? (req as any).to, anchor: ((data?.meta.anchor as any) ?? (req as any).anchor) as "contacted_in_period" | "added_in_period" | undefined, tz };
  const savedName = (data as any)?.meta?.funnel?.name as string | undefined;
  const drill = (key: string, state: "reached" | "waiting" = "reached") =>
    savedId
      ? savedDrillUrl({ funnelId: savedId, step: Number(key.replace("step_", "")), state, label: `${savedName ?? "Funnel"}: ${stages.find((s) => s.key === key)?.label ?? ""}`, from: ctx.from, to: ctx.to, anchor: ctx.anchor, tz, campaign: data?.meta.scope.campaign_id, sheet: data?.meta.scope.lead_sheet_id })
      : drillUrl({ ...ctx, stage: key, state });
  const leak = data?.insights.find((i): i is BiggestLeak => i.kind === "biggest_leak");
  const untracked = (data?.stages.length ?? 0) - stages.length;

  return (
    <Card data-testid="funnel-widget">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base font-semibold">{savedName ?? "Outreach funnel"}</CardTitle>
            <p className="mt-0.5 text-xs text-muted-foreground" data-testid="funnel-widget-window">{range === "all" ? "All leads, all time, and how far they got" : `Leads contacted in the ${RANGE_LABEL[range].toLowerCase()} and how far they got`}</p>
          </div>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" className="size-8" aria-label="Choose the funnel shown here" disabled={choose.isPending}><Settings2 /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Shown on the Dashboard for everyone</DropdownMenuLabel>
                  <DropdownMenuItem onSelect={() => choose.mutate(null)}>{!savedId ? <Check /> : <span className="size-4" />} Outreach funnel (built in)</DropdownMenuItem>
                  {(shared.data?.funnels ?? []).length > 0 && <DropdownMenuSeparator />}
                  {(shared.data?.funnels ?? []).map((f) => <DropdownMenuItem key={f.id} onSelect={() => choose.mutate(f.id)}>{savedId === f.id ? <Check /> : <span className="size-4" />} <span className="truncate">{f.name}</span></DropdownMenuItem>)}
                  {shared.isSuccess && shared.data.funnels.length === 0 && <p className="px-2 py-1.5 text-xs text-muted-foreground">Share a funnel with the workspace to show it here.</p>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            <Button variant="outline" size="sm" asChild>
              <Link to={savedId ? `/funnels/${savedId}` : "/funnels"}>Open funnel <ArrowRight /></Link>
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 pb-4">
        {q.isError && !data ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
            <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> Could not load the funnel. This is not zero, we just do not know.</span>
            <Button variant="outline" size="sm" onClick={() => { void setting.refetch(); void q.refetch(); }}>Retry</Button>
          </div>
        ) : !data ? (
          <div className="space-y-2.5" aria-busy="true" aria-label="Loading the funnel">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="grid grid-cols-[7.5rem_1fr_4.5rem] items-center gap-3"><Skeleton className="h-4 w-24" /><Skeleton className="h-5 w-full" /><Skeleton className="h-4 w-12 justify-self-end" /></div>
            ))}
          </div>
        ) : first === 0 ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <Filter className="size-5 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">{range === "all" ? "No leads have been contacted yet" : `No leads were contacted in the ${RANGE_LABEL[range].toLowerCase()}`}</p>
            <p className="max-w-sm text-xs text-muted-foreground">Start a campaign to see how far leads get.{range === "all" ? "" : " Switch the range above to All time to include older leads."}</p>
            {range !== "all" && <Button variant="outline" size="sm" asChild><Link to="/funnels?range=all">Show all time</Link></Button>}
          </div>
        ) : (
          <>
            <ol className="space-y-2" aria-label="Funnel stages">
              {stages.map((s, i) => {
                const rate = describeRate(s.step);
                const width = first > 0 ? Math.max((s.reached / first) * 100, s.reached > 0 ? 1.5 : 0) : 0;
                return (
                  <li key={s.key} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[8rem_minmax(0,1fr)_auto]" data-testid={`funnel-widget-${s.key}`}>
                    <span className="truncate text-sm" title={s.label}>{s.label}</span>
                    <Link
                      to={drill(s.key)}
                      className="block h-5 rounded-md bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      title={`${n(s.reached)} leads. Open them in Outreach`}
                      aria-label={`${s.label}: ${n(s.reached)} leads. Open them in Outreach`}
                    >
                      <span className="block h-full rounded-md bg-primary" style={{ width: `${width}%` }} />
                    </Link>
                    <span className="min-w-[4.5rem] text-right text-sm tabular-nums">
                      <span className="font-medium">{n(s.reached)}</span>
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
            <p className="text-xs text-muted-foreground">
              The percentage is the share that got here from the step before. * means fewer than 20 leads (directional); with fewer than 5 the counts are shown instead.
              {untracked > 0 && " Meetings and deals show here once you create a meeting type or a deal."}
            </p>
            {leak && (
              <div className="rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm dark:border-amber-500/30 dark:bg-amber-500/10" data-testid="funnel-widget-leak">
                <span className="font-medium">Biggest leak: {leak.from_label} to {leak.to_label.toLowerCase()}.</span>{" "}
                {n(leak.lost)} of {n(leak.sample)} did not get further{leak.directional ? " (directional)" : ""}.{" "}
                {leak.waiting > 0 && (
                  <Link to={drill(leak.from_stage, "waiting")} className="whitespace-nowrap font-medium underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    Review {n(leak.waiting)} waiting
                  </Link>
                )}
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
