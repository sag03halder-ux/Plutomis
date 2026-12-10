"use client";

/**
 * The top of the Outreach view: the five counters, the sort picker, the status chips with counts and the CSV export.
 * Everything the old Lead Tracker showed above its list, driven by /crm/people/outreach-summary so the numbers are the same
 * lead counts and follow the selected lead sheet or campaign (the rail) and the People filters (tags, owner, ...) like the
 * table below; as in the tracker, the search box narrows the list only.
 */

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Download, Filter, Loader2, Mic, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type ListFilters } from "@/lib/api/crm-api";
import { statusLabel } from "@/lib/lead-status";
import { queryKeys } from "@/lib/query";
import { cn } from "@/lib/utils";
import { OUTREACH_SORTS, OUTREACH_TILES, funnelChipLabel, funnelToFilter, hasScope, sameStatuses, scopeFromParams, sumCounts, type OutreachParams, type OutreachSort } from "@/components/crm/outreach-state";

interface Props {
  params: OutreachParams;
  onChange: (next: Partial<OutreachParams>) => void;
  /** The People filters in force (search, tags, owner, properties). The status and campaign come from `params`. */
  filters: ListFilters;
  /** Matching people, for the line under the counters. */
  people: number | null;
}

export function OutreachBar({ params, onChange, filters, people }: Props) {
  const { workspaceId } = useWorkspace();
  const [exporting, setExporting] = useState(false);

  // The counters ignore the status filter and the search (as the tracker's did), and follow the campaign and the other People filters.
  const summaryReq = useMemo(() => {
    const { q: _search, ...rest } = filters;
    return { filters: { ...rest, ...scopeFromParams(params), ...funnelToFilter(params.funnel) } };
  }, [filters, params.campaign, params.sheet, params.funnel]);
  const summary = useQuery({
    queryKey: queryKeys.crm.outreach(workspaceId, summaryReq),
    queryFn: ({ signal }) => crmApi.outreachSummary(summaryReq, signal),
    enabled: !!workspaceId,
    placeholderData: (prev) => prev,
  });
  const counts = summary.data?.lead_status_counts ?? {};
  const totals = summary.data?.totals;
  const allCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const scopeActive = hasScope(params);
  const filtersActive = params.statuses.length > 0 || scopeActive || !!filters.q || !!params.funnel || !!params.notes;

  const exportCsv = async () => {
    setExporting(true);
    try {
      const { blob, rows, truncated } = await crmApi.exportOutreach({
        filters: { ...filters, ...scopeFromParams(params), ...funnelToFilter(params.funnel), ...(params.notes ? { has_notes: true } : {}), ...(params.statuses.length ? { outreach_status: params.statuses } : {}) },
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `outreach-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success(`Exported ${rows.toLocaleString()} lead${rows === 1 ? "" : "s"}`, {
        description: truncated ? `Limited to the first ${rows.toLocaleString()}. Narrow the filters for the rest.` : undefined,
      });
    } catch (e: any) {
      toast.error("Export failed", { description: e?.message });
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {params.funnel && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm" data-testid="funnel-chip">
          <Filter className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="min-w-0">
            <span className="text-muted-foreground">Funnel: </span>
            <span className="font-medium">{funnelChipLabel(params.funnel)}</span>
          </span>
          <Button variant="ghost" size="sm" className="ml-auto h-7 px-2" onClick={() => onChange({ funnel: undefined })} aria-label="Remove the funnel filter">
            <X /> Remove
          </Button>
          <p className="basis-full text-xs text-muted-foreground">The counters below show where these leads are now. The funnel counts the same leads, so its number matches this list.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        {OUTREACH_TILES.map((tile) => {
          const n = sumCounts(counts, tile.statuses);
          const active = sameStatuses(params.statuses, tile.statuses);
          return (
            <button
              key={tile.key}
              type="button"
              onClick={() => onChange({ statuses: active ? [] : tile.statuses })}
              title={tile.hint}
              aria-pressed={active}
              className={cn("rounded-xl border bg-card p-3 text-left transition-colors hover:bg-muted/40", active && "border-primary bg-primary/5")}
            >
              <div className="text-xs text-muted-foreground">{tile.label}</div>
              {summary.data ? <div className="mt-0.5 text-2xl font-semibold tabular-nums">{n.toLocaleString()}</div> : <Skeleton className="mt-1.5 h-7 w-14" />}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select value={params.sort} onValueChange={(v) => onChange({ sort: v as OutreachSort })}>
          <SelectTrigger className="h-9 w-[170px] text-sm" aria-label="Sort people"><SelectValue /></SelectTrigger>
          <SelectContent>
            {OUTREACH_SORTS.map((s) => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {(params.statuses.length > 0 || scopeActive || params.funnel || params.notes) && (
          <Button variant="ghost" size="sm" onClick={() => onChange({ statuses: [], campaign: null, sheet: null, funnel: undefined, notes: false })}>Clear filters</Button>
        )}
        {(params.campaign || params.sheet) && (
          <Button variant="ghost" size="sm" asChild>
            <Link to={`/funnels?${params.campaign ? `campaign=${params.campaign}` : `sheet=${params.sheet}`}`}>Open funnel for this selection</Link>
          </Button>
        )}
        <Button variant="outline" size="sm" className="ml-auto h-9" onClick={exportCsv} disabled={exporting || (totals?.leads ?? 0) === 0}>
          {exporting ? <Loader2 className="animate-spin" /> : <Download />}
          Export CSV{filtersActive ? " (filtered)" : ""}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by meeting notes">
        <Button variant={params.notes ? "default" : "outline"} size="sm" className="h-7 rounded-full text-xs" aria-pressed={!!params.notes} data-testid="has-notes-chip" onClick={() => onChange({ notes: !params.notes })}>
          <Mic aria-hidden className="size-3.5" /> Has meeting notes
        </Button>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by status">
        <Button variant={params.statuses.length === 0 ? "default" : "outline"} size="sm" className="h-7 rounded-full text-xs" onClick={() => onChange({ statuses: [] })}>
          All <span className="ml-1.5 tabular-nums opacity-80">{allCount.toLocaleString()}</span>
        </Button>
        {Object.entries(counts)
          .filter(([s, n]) => n > 0 || params.statuses.includes(s))
          .sort(([, a], [, b]) => b - a)
          .map(([s, n]) => {
            const on = sameStatuses(params.statuses, [s]);
            return (
              <Button key={s} variant={on ? "default" : "outline"} size="sm" className="h-7 rounded-full text-xs" aria-pressed={on} onClick={() => onChange({ statuses: on ? [] : [s] })}>
                {statusLabel(s)}
                <span className="ml-1.5 tabular-nums opacity-80">{n.toLocaleString()}</span>
              </Button>
            );
          })}
      </div>

      {summary.isError && !summary.data && (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span>{(summary.error as Error)?.message || "Could not load the counters."}</span>
          <Button variant="outline" size="sm" onClick={() => summary.refetch()}>Retry</Button>
        </div>
      )}

      {totals && (
        <p className="text-sm text-muted-foreground" data-testid="outreach-totals">
          {totals.leads.toLocaleString()} lead{totals.leads === 1 ? "" : "s"} across {totals.people.toLocaleString()} {totals.people === 1 ? "person" : "people"}
          {totals.unlinked_leads > 0 ? `, ${totals.unlinked_leads.toLocaleString()} without a profile yet` : ""}. Counts are leads; a person in two campaigns has two. Each person shows the status of their furthest-along lead, and a reply always wins.
          {people !== null && params.statuses.length > 0 ? ` ${people.toLocaleString()} ${people === 1 ? "person matches" : "people match"} the status.` : ""}
        </p>
      )}
    </div>
  );
}
