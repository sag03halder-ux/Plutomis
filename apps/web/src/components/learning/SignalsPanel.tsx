"use client";

import { useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangleIcon, EyeOffIcon, RotateCcwIcon, SearchIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, SectionCard, SegmentedFilter, StatusBadge, Tag } from "@/components/ds";
import { dismissSignal, reopenSignal, type Overview, type Signal } from "@/lib/api/learning-api";
import { useInvalidateLearning, useLearningSignals } from "@/hooks/useLearning";

/**
 * What the app noticed, before any proposal exists: the repeated objections, questions, heavy draft edits and handoff reasons, as short redacted
 * paraphrases with counts. A signal needs the workspace's minimum (default 3) before it can be turned into a proposal.
 */
export function SignalsPanel({ overview }: { overview: Overview }) {
  const [filter, setFilter] = useState<"active" | "dismissed">("active");
  const q = useLearningSignals(filter === "active" ? "all" : "dismissed");
  const invalidate = useInvalidateLearning();
  const can = overview.permissions;
  const min = overview.settings.min_occurrences;
  const act = useMutation({
    mutationFn: (a: { s: Signal; reopen: boolean }) => (a.reopen ? reopenSignal(a.s.id) : dismissSignal(a.s.id)),
    onSuccess: (_r, a) => { invalidate(); toast.success(a.reopen ? "Back in the list" : "Hidden. It will not be used for proposals."); },
    onError: (e: Error) => toast.error(e.message || "Could not save"),
  });
  const rows = (q.data?.signals ?? []).filter((s) => (filter === "active" ? s.status !== "dismissed" : true));
  const by = new Map<string, Signal[]>();
  for (const s of rows) by.set(s.kind_label, [...(by.get(s.kind_label) ?? []), s]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-muted-foreground">Only short, anonymised summaries are kept: names, emails, links and phone numbers are removed before anything is stored. A signal needs to be seen at least {min} times before it can become a proposal.</p>
        <SegmentedFilter label="Signals shown" value={filter} onChange={(v) => setFilter(v as "active" | "dismissed")} options={[{ value: "active", label: "Active", count: overview.signals.total }, { value: "dismissed", label: "Hidden", count: overview.signals.dismissed }]} />
      </div>
      {q.isLoading ? (
        <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading signals" />
      ) : q.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>We could not load the signals</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">Nothing was changed. <Button variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button></AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        <EmptyState variant={filter === "active" ? "first-use" : "no-results"} icon={SearchIcon} title={filter === "active" ? "Nothing noticed yet" : "No hidden signals"} description={filter === "active" ? "Once there are meeting notes, bot conversations or edited drafts, the repeated things show up here." : "Signals you hide stay here and are never used for proposals."} />
      ) : (
        <div className="space-y-4">
          {[...by.entries()].map(([label, list]) => (
            <SectionCard key={label} title={label} flush description={label === "Outcome pattern" ? "Statistics about how conversations ended. They give context but never support a proposal on their own." : undefined} as="h3">
              <ul className="divide-y">
                {list.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 md:px-5">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="break-words text-sm">{s.summary}</p>
                      <p className="text-xs text-muted-foreground">
                        {s.last_seen_at ? `Last seen ${formatDistanceToNow(new Date(s.last_seen_at), { addSuffix: true })}` : ""}{s.evidence_count > 0 ? `, ${s.evidence_count} ${s.evidence_count === 1 ? "record" : "records"}` : ""}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums" aria-label={`Seen ${s.count} times`}>{s.count}x</span>
                      {s.kind === "outcome_pattern" ? <Tag>Context</Tag> : s.status === "used" ? <StatusBadge tone="success">Used in a proposal</StatusBadge> : s.qualifies ? <StatusBadge tone="info">Ready</StatusBadge> : <StatusBadge tone="neutral">Needs {s.needs} more</StatusBadge>}
                      {can.can_dismiss && (
                        <Button size="icon" variant="ghost" aria-label={s.status === "dismissed" ? "Show this signal again" : "Hide this signal"} title={s.status === "dismissed" ? "Show again" : "Hide"} disabled={act.isPending} onClick={() => act.mutate({ s, reopen: s.status === "dismissed" })}>
                          {s.status === "dismissed" ? <RotateCcwIcon /> : <EyeOffIcon />}
                        </Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </SectionCard>
          ))}
        </div>
      )}
    </div>
  );
}
