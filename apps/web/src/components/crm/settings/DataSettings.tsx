"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, Play, ScanSearch } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { timeAgo } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type BackfillRun } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";

const STAT_LABELS: [string, string][] = [
  ["leads_scanned", "Leads checked"],
  ["people_created", "People created"],
  ["duplicate_leads", "Duplicate leads merged into a person"],
  ["leads_attached_to_existing_person", "Leads attached to an existing person"],
  ["companies_created", "Companies created"],
  ["leads_without_identifiers", "Leads with no usable id (skipped)"],
  ["identifier_conflicts", "Ids that match several people (review later)"],
  ["errors", "Errors"],
];

const active = (r?: BackfillRun) => r?.status === "queued" || r?.status === "running";

/** Link existing leads to people and companies. A preview writes nothing; a real run is safe to repeat. */
export function DataSettings() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const report = useQuery({
    queryKey: queryKeys.crm.backfill(workspaceId),
    queryFn: ({ signal }) => crmApi.backfillReport(signal),
    enabled: !!workspaceId,
    refetchInterval: (q) => (active(q.state.data?.runs[0]) ? 3000 : false),
  });
  const start = useMutation({
    mutationFn: (dry: boolean) => crmApi.startBackfill(dry),
    onSuccess: (_r, dry) => { qc.invalidateQueries({ queryKey: queryKeys.crm.backfill(workspaceId) }); toast.success(dry ? "Preview started" : "Linking started"); },
    onError: (e: Error) => toast.error("Could not start", { description: e.message }),
  });

  if (report.isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (report.isError || !report.data) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
        <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(report.error as Error)?.message || "Could not load the report."}</span>
        <Button variant="outline" size="sm" onClick={() => report.refetch()}>Retry</Button>
      </div>
    );
  }
  const r = report.data;
  const latest = r.runs[0];
  const busy = active(latest) || start.isPending;
  const pct = r.leads_total === 0 ? 100 : Math.round((r.leads_linked / r.leads_total) * 100);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Link leads to people and companies</CardTitle>
          <CardDescription>
            Every lead becomes a person, and people who appear in several lead sheets become one. Run a preview first: it shows what would happen and changes nothing.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[["Leads", r.leads_total], ["Linked", r.leads_linked], ["Waiting", r.leads_remaining], ["People", r.people]].map(([label, n]) => (
              <div key={label as string} className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">{label}</div><div className="mt-0.5 text-2xl font-semibold tabular-nums">{(n as number).toLocaleString()}</div></div>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">{pct}% of your leads are linked. {r.companies.toLocaleString()} companies so far.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy} onClick={() => start.mutate(true)}><ScanSearch /> Preview</Button>
            <Button disabled={busy || r.leads_remaining === 0} onClick={() => start.mutate(false)}>{busy ? <Loader2 className="animate-spin" /> : <Play />} Link leads</Button>
          </div>
        </CardContent>
      </Card>

      {r.runs.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-sm font-medium text-muted-foreground">Recent runs</h2>
          {r.runs.map((run) => (
            <Card key={run.id}>
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={run.dry_run ? "outline" : "secondary"}>{run.dry_run ? "Preview" : "Link"}</Badge>
                  <span className="text-sm capitalize">{run.status}</span>
                  {active(run) && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
                  <span className="ml-auto text-xs text-muted-foreground">{timeAgo(run.started_at)}</span>
                </div>
                {run.error && <p className="text-sm text-destructive">{run.error}</p>}
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                  {STAT_LABELS.map(([k, label]) => (
                    <div key={k} className="flex justify-between gap-3 text-sm"><dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{Number(run.stats[k] ?? 0).toLocaleString()}</dd></div>
                  ))}
                </dl>
                {run.status === "failed" && <Button size="sm" variant="outline" disabled={busy} onClick={() => crmApi.startBackfill(run.dry_run, run.id).then(() => qc.invalidateQueries({ queryKey: queryKeys.crm.backfill(workspaceId) })).catch((e: Error) => toast.error("Could not resume", { description: e.message }))}>Resume</Button>}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
