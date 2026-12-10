"use client";

/**
 * The funnel, one component for the workspace page (/funnels) and the Funnel tab of a campaign.
 *
 * Reads POST /api/v1/funnel (the server counts; nothing here is computed from other numbers except the bar widths) and
 * shows: a "biggest leak" callout, the stage rows with step and overall conversion and the moved on / waiting / ended
 * split, an optional breakdown, and a footer that says what the numbers mean. Periods are the viewer's local days.
 * Loading keeps the previous result dimmed; an error is shown as an error, never as zeros.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Download, Filter } from "lucide-react";
import { toast } from "sonner";
import { savedFunnelsApi } from "@/lib/api/saved-funnels-api";
import { saveBlob } from "@/lib/saved-funnel";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useListOptions } from "@/hooks/useCrm";
import { funnelApi, type FunnelAnchor, type FunnelBreakdown as BreakdownKey, type FunnelResult } from "@/lib/api/funnel-api";
import { ANCHOR_LABELS, DEFAULT_CONTROLS, RANGES, periodLabel, toRequest, viewerTimeZone, type FunnelControls, type RangeKey } from "@/lib/funnel";
import { queryKeys } from "@/lib/query";
import { FunnelBreakdown } from "./FunnelBreakdown";
import { FunnelInsights } from "./FunnelInsights";
import { FunnelStages } from "./FunnelStages";
import { FunnelTrend } from "./FunnelTrend";

interface Props {
  /** A campaign page: the scope is fixed to this campaign and the scope picker is hidden. */
  campaignId?: string;
  initial?: Partial<FunnelControls>;
  /** Called when a control changes (the page keeps them in the URL). */
  onControlsChange?: (c: FunnelControls) => void;
}

const BREAKDOWNS: Array<{ value: BreakdownKey; label: string }> = [
  { value: "none", label: "No breakdown" },
  { value: "campaign", label: "By campaign" },
  { value: "lead_sheet", label: "By lead sheet" },
  { value: "account", label: "By LinkedIn account" },
  { value: "actor", label: "Bot or human" },
];

function ScopePicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const options = useListOptions();
  const campaigns = options.data?.campaigns ?? [];
  const lists = options.data?.lists ?? [];
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-[220px] text-sm" aria-label="Campaign or lead sheet"><SelectValue placeholder="All leads" /></SelectTrigger>
      <SelectContent className="max-h-80">
        <SelectItem value="all">All leads</SelectItem>
        {campaigns.length > 0 && (
          <SelectGroup>
            <SelectLabel>Campaigns</SelectLabel>
            {campaigns.map((c) => <SelectItem key={c.id} value={`campaign:${c.id}`}>{c.name}</SelectItem>)}
          </SelectGroup>
        )}
        {lists.length > 0 && (
          <SelectGroup>
            <SelectLabel>Lead sheets</SelectLabel>
            {lists.map((l) => <SelectItem key={l.id} value={`sheet:${l.id}`}>{l.name}</SelectItem>)}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}

function SkeletonRows() {
  return (
    <div className="rounded-xl border bg-card" aria-busy="true" aria-label="Loading the funnel">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="grid gap-3 border-b px-4 py-4 last:border-0 md:grid-cols-[1.1fr_6rem_7.5rem_7.5rem_2.2fr]">
          <div className="space-y-1.5"><Skeleton className="h-4 w-28" /><Skeleton className="h-3 w-40" /></div>
          <Skeleton className="h-6 w-12 md:ml-auto" />
          <Skeleton className="h-8 w-16" />
          <Skeleton className="h-8 w-16" />
          <Skeleton className="h-6 w-full" />
        </div>
      ))}
    </div>
  );
}

export function FunnelView({ campaignId, initial, onControlsChange }: Props) {
  const { workspaceId } = useWorkspace();
  const tz = useMemo(viewerTimeZone, []);
  const [controls, setControls] = useState<FunnelControls>({ ...DEFAULT_CONTROLS, ...initial });
  const set = (patch: Partial<FunnelControls>) => setControls((c) => ({ ...c, ...patch }));
  useEffect(() => onControlsChange?.(controls), [controls]); // eslint-disable-line react-hooks/exhaustive-deps

  const req = useMemo(() => toRequest(controls, campaignId, tz), [controls, campaignId, tz]);
  const q = useQuery<FunnelResult>({
    queryKey: queryKeys.funnel.run(workspaceId, req),
    queryFn: ({ signal }) => funnelApi.run(req, signal),
    enabled: !!workspaceId,
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });
  const data = q.data;
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, filename } = await savedFunnelsApi.builtinCsv(req);
      saveBlob(blob, filename);
    } catch (e: any) {
      toast.error("Export failed", { description: e?.message });
    } finally {
      setExporting(false);
    }
  };
  const ctx = {
    campaign: req.scope?.campaign_id ?? null,
    sheet: req.scope?.lead_sheet_id ?? null,
    from: req.from ?? null,
    to: req.to ?? null,
    anchor: req.anchor,
    tz: req.from ? tz : undefined,
  };
  const scopeValue = controls.campaign ? `campaign:${controls.campaign}` : controls.sheet ? `sheet:${controls.sheet}` : "all";
  const hasPeriod = !!req.from;
  const total = data?.meta.total_leads ?? 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Funnel settings">
        {!campaignId && (
          <ScopePicker
            value={scopeValue}
            onChange={(v) => set(v === "all" ? { campaign: null, sheet: null } : v.startsWith("campaign:") ? { campaign: v.slice(9), sheet: null } : { sheet: v.slice(6), campaign: null })}
          />
        )}
        <ToggleGroup type="single" value={controls.range} onValueChange={(v) => v && set({ range: v as RangeKey })} variant="outline" size="sm" aria-label="Period" className="flex-wrap justify-start">
          {RANGES.map((r) => <ToggleGroupItem key={r.value} value={r.value} className="h-9 whitespace-nowrap px-3 text-sm">{r.label}</ToggleGroupItem>)}
        </ToggleGroup>
        {controls.range === "custom" && (
          <div className="flex items-center gap-1.5">
            <Input type="date" value={controls.from} max={controls.to || undefined} onChange={(e) => set({ from: e.target.value })} className="h-9 w-[9.5rem]" aria-label="From date" />
            <span className="text-sm text-muted-foreground">to</span>
            <Input type="date" value={controls.to} min={controls.from || undefined} onChange={(e) => set({ to: e.target.value })} className="h-9 w-[9.5rem]" aria-label="To date" />
          </div>
        )}
        {controls.range !== "all" && (
          <Select value={controls.anchor} onValueChange={(v) => set({ anchor: v as FunnelAnchor })}>
            <SelectTrigger className="h-9 w-[190px] text-sm" aria-label="Which leads are in the period"><SelectValue /></SelectTrigger>
            <SelectContent>
              {(Object.keys(ANCHOR_LABELS) as FunnelAnchor[]).map((a) => <SelectItem key={a} value={a}>{ANCHOR_LABELS[a]}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Select value={controls.breakdown} onValueChange={(v) => set({ breakdown: v as BreakdownKey })}>
          <SelectTrigger className="h-9 w-[190px] text-sm" aria-label="Breakdown"><SelectValue /></SelectTrigger>
          <SelectContent>{BREAKDOWNS.map((b) => <SelectItem key={b.value} value={b.value}>{b.label}</SelectItem>)}</SelectContent>
        </Select>
        {controls.range !== "all" && (
          <div className="flex h-9 items-center gap-2 rounded-md border px-3">
            <Switch id="funnel-compare" checked={controls.compare} onCheckedChange={(v) => set({ compare: v })} aria-label="Compare with the previous period" />
            <Label htmlFor="funnel-compare" className="cursor-pointer text-sm font-normal">Compare with the previous period</Label>
          </div>
        )}
        <Button variant="outline" size="sm" className="ml-auto h-9" onClick={exportCsv} disabled={exporting || !data}><Download /> Download CSV</Button>
      </div>
      {controls.range === "custom" && !hasPeriod && <p className="text-sm text-muted-foreground">Pick both dates to limit the period. Until then every lead is counted.</p>}

      {q.isError && !data ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-3 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4 shrink-0" /> Could not load the funnel. This is not zero, we just do not know. {(q.error as Error)?.message}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
        </div>
      ) : !data ? (
        <SkeletonRows />
      ) : total === 0 ? (
        <Empty className="rounded-xl border border-dashed py-14">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Filter /></EmptyMedia>
            <EmptyTitle>No leads to chart</EmptyTitle>
            <EmptyDescription>
              {hasPeriod
                ? `No leads were ${controls.anchor === "added_in_period" ? "added" : "contacted"} in this period${data.meta.excluded.undated > 0 ? `, and ${data.meta.excluded.undated.toLocaleString()} have no date for it` : ""}. Try a longer period or All time.`
                : "Add leads to a campaign and send the first requests to see the funnel."}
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
          <FunnelInsights insights={data.insights} ctx={ctx} />
          {total < 5 && <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">{total} lead{total === 1 ? "" : "s"} so far. Percentages stay hidden until a step has 5 leads; the counts are shown.</p>}
          {data.meta.previous && (
            <p className="text-xs text-muted-foreground" data-testid="compare-note">
              Compared with the previous period, {periodLabel(data.meta.previous.from, data.meta.previous.to)} ({data.meta.previous.total_leads.toLocaleString()} leads). A change is only shown when both periods have 20 or more leads at the step.
            </p>
          )}
          <FunnelStages result={data} ctx={ctx} />
          {data.trend && <FunnelTrend result={data} bucket={controls.bucket} onBucketChange={(b) => set({ bucket: b })} fetching={q.isFetching} />}
          {data.breakdown && (
            <section className="space-y-2" aria-label="Breakdown">
              <h2 className="text-base font-semibold">{BREAKDOWNS.find((b) => b.value === data.breakdown!.dimension)?.label}</h2>
              <FunnelBreakdown dimension={data.breakdown.dimension} rows={data.breakdown.rows} truncated={data.breakdown.truncated} ctx={{ from: ctx.from, to: ctx.to, anchor: ctx.anchor, tz: ctx.tz }} />
            </section>
          )}
          <footer className="space-y-1 text-xs text-muted-foreground">
            <p>
              {total.toLocaleString()} lead{total === 1 ? "" : "s"}
              {hasPeriod && data.meta.from && data.meta.to ? `, ${ANCHOR_LABELS[data.meta.anchor].toLowerCase()}: ${periodLabel(data.meta.from, data.meta.to)}` : ", all time"}. Days are in your time zone ({data.meta.tz}); the daily counters elsewhere use UTC days, so the two can differ near midnight.
            </p>
            <p>A lead counts at a step when it reached it or any later step. Leads counted only through a later step are shown as implied. Counts are leads: a person in two campaigns has two.</p>
            {Object.keys(data.meta.tracking_since).length > 0 && (
              <p>
                Exact times are recorded since:{" "}
                {data.stages
                  .filter((s) => s.tracked && s.key !== "added" && data.meta.tracking_since[s.key])
                  .map((s) => `${s.label} ${new Date(data.meta.tracking_since[s.key]!).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`)
                  .join(", ")}.
              </p>
            )}
            <p>Qualified, meeting and deal steps count a lead only when that step happened to it; they are measured against the step named under their rate. A deal is attached to the lead of its person that replied last before the deal closed. Times use exact records only and are plain elapsed time.</p>
            {data.meta.excluded.ignored > 0 && <p>{data.meta.excluded.ignored.toLocaleString()} ignored lead{data.meta.excluded.ignored === 1 ? " is" : "s are"} left out of the conversion rates for the steps they never reached.</p>}
            {data.meta.excluded.undated > 0 && <p>{data.meta.excluded.undated.toLocaleString()} lead{data.meta.excluded.undated === 1 ? " has" : "s have"} no date for this period (for example requests sent before dates were recorded). They are in All time but in no period.</p>}
          </footer>
        </div>
      )}
    </div>
  );
}
