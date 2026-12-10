"use client";

/**
 * Two funnels side by side (the built-in Outreach funnel or any saved funnel the caller can see), over the same period and the same
 * leads, so two definitions can be read against each other. Each side is the funnel run exactly as on its own page (the server counts);
 * a side that cannot run says so on its own, and a step the workspace does not track is shown as such, never as zero.
 * Comparing one funnel with its previous period is the "Compare with the previous period" switch on the funnel itself.
 */
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertCircle, ArrowLeftRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useListOptions } from "@/hooks/useCrm";
import { funnelApi, type FunnelResult, type FunnelStage } from "@/lib/api/funnel-api";
import { savedFunnelsApi, type SavedFunnelResult } from "@/lib/api/saved-funnels-api";
import { describeRate, periodLabel, presetPeriod, viewerTimeZone } from "@/lib/funnel";
import { queryKeys } from "@/lib/query";

type Range = "30d" | "90d" | "all";
const BUILTIN = "builtin";

function useSide(source: string, scope: { campaign_id?: string; lead_sheet_id?: string }, range: Range, tz: string) {
  const { workspaceId } = useWorkspace();
  const period = range === "all" ? null : presetPeriod(range, tz);
  const req = { scope, tz, times: false, ...(period ? { ...period, anchor: "contacted_in_period" as const } : {}) };
  return useQuery<FunnelResult | SavedFunnelResult>({
    queryKey: queryKeys.funnel.saved(workspaceId, { compare: source, req }),
    queryFn: ({ signal }) => (source === BUILTIN ? funnelApi.run(req, signal) : savedFunnelsApi.run(source.slice(6), req, signal)),
    enabled: !!workspaceId && !!source,
    staleTime: 30_000,
    retry: false,
  });
}

function Side({ title, source, q }: { title: string; source: string; q: ReturnType<typeof useSide> }) {
  const data = q.data;
  const stages = (data?.stages.filter((s) => s.tracked) ?? []) as FunnelStage[];
  const untracked = (data?.stages.filter((s) => !s.tracked) ?? []) as Array<{ key: string; label: string; reason: string }>;
  const top = Math.max(...stages.map((s) => s.reached), 1);
  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card p-4" aria-label={title} data-testid={`compare-${source === BUILTIN ? "builtin" : "saved"}`}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="truncate text-base font-semibold">{title}</h2>
        {source !== BUILTIN && <Link className="shrink-0 text-xs underline underline-offset-2" to={`/funnels/${source.slice(6)}`}>Open</Link>}
      </div>
      {q.isError ? (
        <div className="flex items-start justify-between gap-2 text-sm text-destructive" role="alert">
          <span className="flex gap-2"><AlertCircle className="mt-0.5 size-4 shrink-0" /> Could not run this funnel. {(q.error as Error)?.message}</span>
          <Button variant="outline" size="sm" onClick={() => q.refetch()}>Retry</Button>
        </div>
      ) : !data ? (
        <div className="space-y-3" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-9 w-full" />)}</div>
      ) : (
        <>
          <p className="text-xs text-muted-foreground tabular-nums">{data.meta.total_leads.toLocaleString()} leads in the selection</p>
          <ol className="space-y-2.5">
            {stages.map((s, i) => {
              const r = describeRate(s.step);
              return (
                <li key={s.key} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate">{s.label}</span>
                    <span className="shrink-0 tabular-nums">
                      <span className="font-semibold">{s.reached.toLocaleString()}</span>
                      {i > 0 && <span className="ml-1.5 text-xs text-muted-foreground">{r.percent ? `${r.percent}${r.directional ? " directional" : ""}` : r.counts}</span>}
                    </span>
                  </div>
                  <div className="h-2 rounded bg-muted"><div className="h-2 rounded bg-primary" style={{ width: `${Math.max((s.reached / top) * 100, s.reached > 0 ? 1.5 : 0)}%` }} /></div>
                </li>
              );
            })}
          </ol>
          {untracked.map((s) => <p key={s.key} className="text-sm text-muted-foreground">{s.label}: not tracked yet</p>)}
        </>
      )}
    </section>
  );
}

export function FunnelCompare() {
  const { workspaceId } = useWorkspace();
  const tz = useMemo(viewerTimeZone, []);
  const options = useListOptions();
  const saved = useQuery({ queryKey: queryKeys.funnel.saved(workspaceId, { scope: "all", archived: false }), queryFn: ({ signal }) => savedFunnelsApi.list({}, signal), enabled: !!workspaceId });
  const funnels = saved.data?.funnels ?? [];
  const [a, setA] = useState(BUILTIN);
  const [b, setB] = useState("");
  const [range, setRange] = useState<Range>("90d");
  const [scope, setScope] = useState("all");
  const scopeObj = scope === "all" ? {} : scope.startsWith("campaign:") ? { campaign_id: scope.slice(9) } : { lead_sheet_id: scope.slice(6) };
  const second = b || (funnels[0] ? `saved:${funnels[0].id}` : "");
  const qa = useSide(a, scopeObj, range, tz);
  const qb = useSide(second, scopeObj, range, tz);
  const name = (src: string) => (src === BUILTIN ? "Outreach funnel" : funnels.find((f) => `saved:${f.id}` === src)?.name ?? "Saved funnel");
  const period = range === "all" ? null : presetPeriod(range, tz);
  const picker = (value: string, onChange: (v: string) => void, label: string) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-9 w-[230px] text-sm" aria-label={label}><SelectValue placeholder="Choose a funnel" /></SelectTrigger>
      <SelectContent className="max-h-80">
        <SelectItem value={BUILTIN}>Outreach funnel (built in)</SelectItem>
        {funnels.length > 0 && <SelectGroup><SelectLabel>Saved funnels</SelectLabel>{funnels.map((f) => <SelectItem key={f.id} value={`saved:${f.id}`}>{f.name}</SelectItem>)}</SelectGroup>}
      </SelectContent>
    </Select>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Compare settings">
        {picker(a, setA, "First funnel")}
        <ArrowLeftRight className="size-4 text-muted-foreground" aria-hidden />
        {picker(second, setB, "Second funnel")}
        <Select value={scope} onValueChange={setScope}>
          <SelectTrigger className="h-9 w-[200px] text-sm" aria-label="Campaign or lead sheet"><SelectValue /></SelectTrigger>
          <SelectContent className="max-h-80">
            <SelectItem value="all">All leads</SelectItem>
            {(options.data?.campaigns ?? []).length > 0 && <SelectGroup><SelectLabel>Campaigns</SelectLabel>{(options.data?.campaigns ?? []).map((c) => <SelectItem key={c.id} value={`campaign:${c.id}`}>{c.name}</SelectItem>)}</SelectGroup>}
            {(options.data?.lists ?? []).length > 0 && <SelectGroup><SelectLabel>Lead sheets</SelectLabel>{(options.data?.lists ?? []).map((l) => <SelectItem key={l.id} value={`sheet:${l.id}`}>{l.name}</SelectItem>)}</SelectGroup>}
          </SelectContent>
        </Select>
        <ToggleGroup type="single" variant="outline" size="sm" value={range} onValueChange={(v) => v && setRange(v as Range)} aria-label="Period">
          <ToggleGroupItem value="30d" className="h-9 px-3 text-sm">30 days</ToggleGroupItem>
          <ToggleGroupItem value="90d" className="h-9 px-3 text-sm">90 days</ToggleGroupItem>
          <ToggleGroupItem value="all" className="h-9 px-3 text-sm">All time</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <p className="text-xs text-muted-foreground">Both funnels use the same leads{period ? `, contacted ${periodLabel(period.from, period.to)}` : ", all time"}. Step percentages are against the step before. A funnel can start somewhere other than lead import, so its first count can differ.</p>
      {funnels.length === 0 && !saved.isPending ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">You have no saved funnels to compare yet. Build one on the Mine tab, then come back.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Side title={name(a)} source={a} q={qa} />
          {second ? <Side title={name(second)} source={second} q={qb} /> : <Skeleton className="h-48 w-full" />}
        </div>
      )}
    </div>
  );
}
