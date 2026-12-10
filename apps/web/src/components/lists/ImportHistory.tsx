"use client";

import { useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { leadsApi, type ImportRun } from "@/lib/api/leads-api";
import { timeAgo } from "@/components/crm/crm-format";
import { sourceLabel } from "./lists-model";

export const RUN_SOURCE: Record<string, string> = {
  csv: "CSV file",
  linkedin_search: "LinkedIn search",
  linkedin_url: "LinkedIn URL",
  post_engagers: "Post engagers",
  group_members: "Group members",
  connections: "Existing connections",
  invitations: "Incoming invitations",
  profiles: "Profiles",
};
export const runSource = (s: string) => RUN_SOURCE[s] ?? sourceLabel(s);

const STATUS: Record<string, { label: string; className: string }> = {
  completed: { label: "Completed", className: "border-emerald-600/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" },
  started: { label: "Running in the background", className: "border-blue-600/30 bg-blue-500/10 text-blue-800 dark:text-blue-300" },
  failed: { label: "Failed", className: "border-red-600/30 bg-red-500/10 text-red-800 dark:text-red-300" },
  unknown: { label: "No result recorded", className: "border-border bg-muted text-muted-foreground" },
};

/** A background import that was never closed (older runs, or a server restart in the middle) stops reading "Running" after this long. */
export const RUN_STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/** Which status chip a run gets: "started" for longer than RUN_STALE_AFTER_MS means no result was recorded. */
export function runStatusKey(r: Pick<ImportRun, "status" | "created_at">, now: number = Date.now()): string {
  if (r.status !== "started") return r.status;
  const t = new Date(r.created_at).getTime();
  return Number.isFinite(t) && now - t > RUN_STALE_AFTER_MS ? "unknown" : "started";
}

/** The counts of a run as one plain sentence; a background import that has not reported counts says so. */
export function runSummary(r: Pick<ImportRun, "created_count" | "duplicate_count" | "invalid_count" | "status">): string {
  if (r.created_count === null && r.duplicate_count === null && r.invalid_count === null) return r.status === "failed" ? "Nothing was added." : r.status === "started" ? "The importer adds people as it finds them." : "The number of people added was not recorded.";
  const parts = [`${(r.created_count ?? 0).toLocaleString()} added`];
  if (r.duplicate_count) parts.push(`${r.duplicate_count.toLocaleString()} already there`);
  if (r.invalid_count) parts.push(`${r.invalid_count.toLocaleString()} could not be used`);
  return parts.join(", ");
}

interface Props {
  /** only the imports into this list; every list when left out */
  leadSheetId?: string;
}

export function ImportHistory({ leadSheetId }: Props) {
  const { workspaceId } = useWorkspace();
  const runs = useQuery({
    queryKey: ["lists", workspaceId, "import-runs", leadSheetId ?? "all"],
    enabled: !!workspaceId,
    queryFn: async () => {
      const { data, error } = await leadsApi.listImportRuns(leadSheetId);
      if (error || !data) throw new Error(error?.message ?? "Could not load the import history");
      return data;
    },
  });
  if (runs.isLoading) return <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 rounded-lg" />)}</div>;
  if (runs.isError) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
        <span>{(runs.error as Error).message}</span>
        <Button variant="outline" size="sm" onClick={() => runs.refetch()}>Retry</Button>
      </div>
    );
  }
  const data = runs.data ?? [];
  if (data.length === 0) {
    return (
      <Empty className="rounded-xl border border-dashed py-12">
        <EmptyHeader>
          <EmptyMedia variant="icon"><History /></EmptyMedia>
          <EmptyTitle>No imports yet</EmptyTitle>
          <EmptyDescription>Each import is recorded here with who ran it, when, and how many people it added, skipped or could not use.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <ol className="divide-y rounded-xl border bg-card">
      {data.map((r) => {
        const st = STATUS[runStatusKey(r)] ?? STATUS.completed!;
        return (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 p-4">
            <div className="min-w-0 flex-1 basis-60">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {runSource(r.source)}{r.file_name ? <span className="truncate font-normal text-muted-foreground">{r.file_name}</span> : null}
              </p>
              <p className="text-sm text-muted-foreground">{runSummary({ ...r, status: runStatusKey(r) })}</p>
              {r.error && <p className="text-xs text-destructive">{r.error}</p>}
            </div>
            {!leadSheetId && r.lead_sheet_id && <Link to={`/lists/${r.lead_sheet_id}`} className="text-sm text-primary hover:underline">{r.lead_sheet_name ?? "List"}</Link>}
            <Badge variant="outline" className={`text-xs font-normal ${st.className}`}>{st.label}</Badge>
            {r.feeds_running_campaign && <span className="text-xs text-muted-foreground">Fed a running campaign</span>}
            <span className="text-xs text-muted-foreground" title={r.created_at}>{timeAgo(r.created_at)}{r.created_by_name ? ` by ${r.created_by_name}` : ""}</span>
          </li>
        );
      })}
    </ol>
  );
}
