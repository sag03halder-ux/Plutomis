"use client";

import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { templatesApi } from "@/lib/api/templates-api";

/** "41% of 120" style: the rate always comes with the count it is a share of. */
export const rate = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}% (${part.toLocaleString()} of ${whole.toLocaleString()})` : "No sends yet");

export function usePerformance(templateId: string | null) {
  const { workspaceId } = useWorkspace();
  return useQuery({
    queryKey: ["message-library", workspaceId, "performance", templateId],
    enabled: !!workspaceId && !!templateId,
    queryFn: async () => {
      const { data, error } = await templatesApi.performance(templateId!);
      if (error || !data) throw new Error(error?.message ?? "Could not load performance");
      return data;
    },
  });
}

/** Where the template is used and what those campaigns achieved, with the sample size and the limit of what is known. */
export function PerformancePanel({ templateId }: { templateId: string }) {
  const perf = usePerformance(templateId);
  if (perf.isLoading) return <div className="space-y-2"><Skeleton className="h-16" /><Skeleton className="h-10" /></div>;
  if (perf.isError || !perf.data) {
    return (
      <p className="flex items-center justify-between rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
        {(perf.error as Error)?.message ?? "Could not load performance"}
        <Button variant="outline" size="sm" onClick={() => perf.refetch()}>Retry</Button>
      </p>
    );
  }
  const { used_in, totals, note } = perf.data;
  if (used_in.length === 0) {
    return <p className="text-sm text-muted-foreground">Not used in any campaign yet. Once a campaign step holds this text, it shows up here with that campaign's results.</p>;
  }
  return (
    <section aria-label="Performance" className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Campaigns" value={String(totals.campaigns)} />
        <Stat label="Requests sent" value={totals.sent.toLocaleString()} />
        <Stat label="Accepted" value={rate(totals.accepted, totals.sent)} />
        <Stat label="Replies" value={rate(totals.replies, Math.max(totals.messages, totals.sent))} />
      </dl>
      {totals.sent < 20 && <p className="text-xs text-muted-foreground">Fewer than 20 sends, so these rates are directional only.</p>}
      <ul className="divide-y rounded-lg border">
        {used_in.map((u) => (
          <li key={u.campaign_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
            <Link to={`/campaigndetails?id=${u.campaign_id}`} className="font-medium hover:underline">{u.name}</Link>
            <Badge variant="outline" className="text-xs font-normal capitalize">{u.status}</Badge>
            <span className="text-xs text-muted-foreground">{u.steps.map((s) => s.replace(/_/g, " ")).join(", ")}{u.via === "text_match" ? " (matched by text)" : ""}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{u.sent.toLocaleString()} sent, {u.accepted.toLocaleString()} accepted, {u.replies.toLocaleString()} replies</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{note}</p>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}
