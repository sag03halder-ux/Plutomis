"use client";

/**
 * One saved funnel, run: the same stage rows, insights and breakdown as the Outreach funnel, with the steps the person defined.
 * The server counts (nothing here is computed from other numbers). A step the workspace cannot track yet is shown as "Not tracked yet",
 * never as zero. Every number opens exactly the people behind it in the Outreach view (same query as the bar).
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Download, Filter } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useListOptions } from "@/hooks/useCrm";
import type { FunnelBreakdown as BreakdownKey, FunnelInsight } from "@/lib/api/funnel-api";
import { savedFunnelsApi, type SavedFunnel, type SavedFunnelResult, type SavedStage } from "@/lib/api/saved-funnels-api";
import { ANCHOR_LABELS, periodLabel, viewerTimeZone } from "@/lib/funnel";
import { DEFAULT_SAVED_CONTROLS, periodText, savedDrillUrl, toSavedRequest, type SavedControls } from "@/lib/saved-funnel";
import { queryKeys } from "@/lib/query";
import { FunnelBreakdown } from "./FunnelBreakdown";
import { FunnelInsights } from "./FunnelInsights";
import { FunnelStages } from "./FunnelStages";

const BREAKDOWNS: Array<{ value: BreakdownKey; label: string }> = [
  { value: "none", label: "No breakdown" },
  { value: "campaign", label: "By campaign" },
  { value: "lead_sheet", label: "By lead sheet" },
  { value: "account", label: "By LinkedIn account" },
  { value: "actor", label: "Bot or human" },
];
const RANGES = [
  { value: "default", label: "Saved period" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "all", label: "All time" },
] as const;

function Rows() {
  return (
    <div className="rounded-xl border bg-card" aria-busy="true" aria-label="Loading the funnel">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="grid gap-3 border-b px-4 py-4 last:border-0 md:grid-cols-[1.1fr_6rem_7.5rem_7.5rem_2.2fr]">
          <div className="space-y-1.5"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-40" /></div>
          <Skeleton className="h-6 w-12 md:ml-auto" /><Skeleton className="h-8 w-16" /><Skeleton className="h-8 w-16" /><Skeleton className="h-6 w-full" />
        </div>
      ))}
    </div>
  );
}

export function SavedFunnelView({ funnel, version }: { funnel: SavedFunnel; version?: number }) {
  const { workspaceId } = useWorkspace();
  const tz = useMemo(viewerTimeZone, []);
  const options = useListOptions();
  const [controls, setControls] = useState<SavedControls>(DEFAULT_SAVED_CONTROLS);
  const set = (patch: Partial<SavedControls>) => setControls((c) => ({ ...c, ...patch }));
  const [exporting, setExporting] = useState(false);
  // a different funnel starts from its own defaults
  useEffect(() => setControls(DEFAULT_SAVED_CONTROLS), [funnel.id]);

  const req = useMemo(() => ({ ...toSavedRequest(controls, funnel.definition, tz), ...(version ? { version } : {}) }), [controls, funnel.definition, tz, version]);
  const q = useQuery<SavedFunnelResult>({
    queryKey: queryKeys.funnel.savedRun(workspaceId, funnel.id, { ...req, v: funnel.version }),
    queryFn: ({ signal }) => savedFunnelsApi.run(funnel.id, req, signal),
    enabled: !!workspaceId,
    placeholderData: (prev) => (prev?.meta.funnel.id === funnel.id ? prev : undefined),
    staleTime: 30_000,
    retry: false,
  });
  const data = q.data;
  const hasPeriod = !!req.from;
  const total = data?.meta.total_leads ?? 0;
  const campaigns = options.data?.campaigns ?? [];
  const lists = options.data?.lists ?? [];
  const scopeValue = controls.campaign ? `campaign:${controls.campaign}` : controls.sheet ? `sheet:${controls.sheet}` : "default";
  const ranVersion = data?.meta.funnel.version ?? funnel.version;

  const drillBase = { funnelId: funnel.id, version: version ?? undefined, from: req.from ?? null, to: req.to ?? null, anchor: req.anchor, tz: req.from ? tz : undefined };
  const stageIndex = (key: string) => Number(key.replace("step_", ""));
  const labelOfStep = (key: string) => `${funnel.name}: ${data?.stages.find((s) => s.key === key)?.label ?? `Step ${stageIndex(key) + 1}`}`;
  const scopeIds = { campaign: req.scope?.campaign_id ?? null, sheet: req.scope?.lead_sheet_id ?? null };
  const drill = (key: string, state: Parameters<typeof savedDrillUrl>[0]["state"]) => savedDrillUrl({ ...drillBase, ...scopeIds, step: stageIndex(key), state, label: labelOfStep(key) });

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await savedFunnelsApi.csv(funnel.id, { ...req });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      toast.error("Export failed", { description: e?.message });
    } finally {
      setExporting(false);
    }
  };

  const trackedSteps = (data?.stages.filter((s) => s.tracked) ?? []) as SavedStage[];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Funnel settings">
        <Select value={scopeValue} onValueChange={(v) => set(v === "default" ? { campaign: null, sheet: null } : v.startsWith("campaign:") ? { campaign: v.slice(9), sheet: null } : { sheet: v.slice(6), campaign: null })}>
          <SelectTrigger className="h-9 w-[220px] text-sm" aria-label="Campaign or lead sheet"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-80">
            <SelectItem value="default">{funnel.definition.scope.campaign_id || funnel.definition.scope.lead_sheet_id ? "Saved scope" : "All leads"}</SelectItem>
            {campaigns.length > 0 && <SelectGroup><SelectLabel>Campaigns</SelectLabel>{campaigns.map((c) => <SelectItem key={c.id} value={`campaign:${c.id}`}>{c.name}</SelectItem>)}</SelectGroup>}
            {lists.length > 0 && <SelectGroup><SelectLabel>Lead sheets</SelectLabel>{lists.map((l) => <SelectItem key={l.id} value={`sheet:${l.id}`}>{l.name}</SelectItem>)}</SelectGroup>}
          </SelectContent>
        </Select>
        <Select value={controls.range} onValueChange={(v) => set({ range: v as SavedControls["range"] })}>
          <SelectTrigger className="h-9 w-[160px] text-sm" aria-label="Period"><SelectValue /></SelectTrigger>
          <SelectContent>{RANGES.map((r) => <SelectItem key={r.value} value={r.value}>{r.value === "default" ? `Saved: ${periodText(funnel.definition.period)}` : r.label}</SelectItem>)}</SelectContent>
        </Select>
        {hasPeriod && (
          <Select value={controls.anchor} onValueChange={(v) => set({ anchor: v as SavedControls["anchor"] })}>
            <SelectTrigger className="h-9 w-[190px] text-sm" aria-label="Which leads are in the period"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Saved: {ANCHOR_LABELS[funnel.definition.anchor].toLowerCase()}</SelectItem>
              {(Object.keys(ANCHOR_LABELS) as Array<keyof typeof ANCHOR_LABELS>).map((a) => <SelectItem key={a} value={a}>{ANCHOR_LABELS[a]}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={controls.breakdown ?? "none"} onValueChange={(v) => set({ breakdown: v as BreakdownKey })}>
          <SelectTrigger className="h-9 w-[180px] text-sm" aria-label="Breakdown"><SelectValue /></SelectTrigger>
          <SelectContent>{BREAKDOWNS.map((b) => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent>
        </Select>
        {hasPeriod && (
          <div className="flex h-9 items-center gap-2 rounded-md border px-3">
            <Switch id="saved-funnel-compare" checked={controls.compare} onCheckedChange={(v) => set({ compare: v })} />
            <Label htmlFor="saved-funnel-compare" className="cursor-pointer text-sm font-normal">Compare with the previous period</Label>
          </div>
        )}
        <Button variant="outline" size="sm" className="ml-auto h-9" onClick={exportCsv} disabled={exporting || !data}><Download /> Download CSV</Button>
      </div>

      {version && version !== funnel.version && (
        <p className="rounded-md border border-amber-300/60 bg-amber-50 px-3 py-2 text-sm dark:border-amber-500/30 dark:bg-amber-500/10">Showing saved version {version}. The current version is {funnel.version}.</p>
      )}

      {q.isError && !data ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> Could not run the funnel. This is not zero, we just do not know. {(q.error as Error)?.message}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
        </div>
      ) : !data ? (
        <Rows />
      ) : total === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Filter /></EmptyMedia>
            <EmptyTitle>No leads to chart</EmptyTitle>
            <EmptyDescription>
              {hasPeriod
                ? `No leads were ${req.anchor === "added_in_period" ? "added" : "contacted"} in this period. Try a longer period or All time.`
                : "There are no leads in this selection yet."}
            </EmptyDescription>
          </EmptyHeader>
          {hasPeriod && <Button variant="outline" size="sm" onClick={() => set({ range: "all" })}>Show all time</Button>}
        </Empty>
      ) : (
        <div className={q.isFetching ? "space-y-4 opacity-60 transition-opacity" : "space-y-4"} aria-busy={q.isFetching}>
          {q.isError && (
            <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
              <span>Could not refresh. These numbers are from before.</span>
              <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
            </div>
          )}
          {data.meta.unavailable_steps > 0 && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground" data-testid="untracked-note">
              {data.meta.unavailable_steps === 1 ? "One step is" : `${data.meta.unavailable_steps} steps are`} not tracked in this workspace yet. {data.meta.unavailable_steps === 1 ? "It is" : "They are"} left out of the counts and shown below as not tracked, never as zero.
            </p>
          )}
          <FunnelInsights insights={data.insights as FunnelInsight[]} drill={drill} />
          {total < 5 && <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">{total} lead{total === 1 ? "" : "s"} so far. Percentages stay hidden until a step has 5 leads; the counts are shown.</p>}
          {data.meta.previous && (
            <p className="text-xs text-muted-foreground" data-testid="compare-note">
              Compared with the previous period, {periodLabel(data.meta.previous.from, data.meta.previous.to)} ({data.meta.previous.total_leads.toLocaleString()} leads). A change is only shown when both periods have 20 or more leads at the step.
            </p>
          )}
          <FunnelStages result={data} drill={drill} />
          {data.breakdown && (
            <section className="space-y-2" aria-label="Breakdown">
              <h2 className="text-base font-semibold">{BREAKDOWNS.find((b) => b.value === data.breakdown!.dimension)?.label}</h2>
              <FunnelBreakdown
                dimension={data.breakdown.dimension}
                rows={data.breakdown.rows}
                truncated={data.breakdown.truncated}
                columns={trackedSteps.map((s) => ({ key: s.key, label: s.label }))}
                linkFor={(row, key) => savedDrillUrl({ ...drillBase, step: stageIndex(key), state: "reached", label: labelOfStep(key), ...(row.kind === "campaign" ? { campaign: row.id } : { sheet: row.id }) })}
              />
            </section>
          )}
          <footer className="space-y-1 text-xs text-muted-foreground">
            <p>
              {total.toLocaleString()} lead{total === 1 ? "" : "s"}
              {hasPeriod && data.meta.from && data.meta.to ? `, ${ANCHOR_LABELS[data.meta.anchor as keyof typeof ANCHOR_LABELS].toLowerCase()}: ${periodLabel(data.meta.from, data.meta.to)}` : ", all time"}. Version {ranVersion} of this funnel. Days are in your time zone ({data.meta.tz}).
            </p>
            <p>A lead counts at a step when it passes that step and every step before it. A step that has a stage counts the lead when it reached that stage or any later one. Counts are leads: a person in two campaigns has two.</p>
            <p>Time between steps is shown only between two built-in stages and uses exact records only.</p>
            {data.meta.excluded.ignored > 0 && <p>{data.meta.excluded.ignored.toLocaleString()} ignored lead{data.meta.excluded.ignored === 1 ? " is" : "s are"} left out of the conversion rates for the steps they never reached.</p>}
            {data.meta.excluded.undated > 0 && <p>{data.meta.excluded.undated.toLocaleString()} lead{data.meta.excluded.undated === 1 ? " has" : "s have"} no date for this period. They are in All time but in no period.</p>}
          </footer>
        </div>
      )}
    </div>
  );
}
