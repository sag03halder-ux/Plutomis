"use client";

import { useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { AlertTriangleIcon, LightbulbIcon, Loader2Icon, SearchIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, SegmentedFilter } from "@/components/ds";
import { dismissProposal, dismissProposals, type Overview, type Proposal } from "@/lib/api/learning-api";
import { useInvalidateLearning, useLearningProposals } from "@/hooks/useLearning";
import { AcceptDialog } from "./AcceptDialog";
import { ProposalCard } from "./ProposalCard";

type Filter = "proposed" | "accepted" | "dismissed" | "stale";

export function ProposalsPanel({ overview, onScan, scanning }: { overview: Overview; onScan: () => void; scanning: boolean }) {
  const [filter, setFilter] = useState<Filter>("proposed");
  const q = useLearningProposals(filter);
  const invalidate = useInvalidateLearning();
  const [accepting, setAccepting] = useState<Proposal | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const can = overview.permissions;
  const counts = overview.proposals;

  const dismiss = useMutation({
    mutationFn: (p: Proposal) => dismissProposal(p.id),
    onSuccess: () => { invalidate(); toast.success("Dismissed. This idea will not come back for 30 days."); },
    onError: (e: Error) => { toast.error(e.message || "Could not dismiss"); invalidate(); },
  });
  const bulk = useMutation({
    mutationFn: (ids: string[]) => dismissProposals(ids),
    onSuccess: (r) => { setPicked(new Set()); invalidate(); toast.success(`${r.dismissed} dismissed${r.skipped ? `, ${r.skipped} were already decided` : ""}`); },
    onError: (e: Error) => toast.error(e.message || "Could not dismiss"),
  });
  const rows = q.data ?? [];
  const pickable = useMemo(() => rows.filter((p) => p.status === "proposed").map((p) => p.id), [rows]);
  const allPicked = pickable.length > 0 && pickable.every((id) => picked.has(id));
  const minOcc = overview.settings.min_occurrences;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedFilter
          label="Proposal status" value={filter} onChange={(v) => { setFilter(v as Filter); setPicked(new Set()); }}
          options={[{ value: "proposed", label: "Waiting", count: counts.proposed }, { value: "accepted", label: "Accepted", count: counts.accepted }, { value: "dismissed", label: "Dismissed", count: counts.dismissed }, { value: "stale", label: "Out of date", count: counts.stale }]}
        />
        {filter === "proposed" && pickable.length > 1 && can.can_dismiss && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-2 text-muted-foreground">
              <input type="checkbox" className="size-4 accent-primary" checked={allPicked} onChange={(e) => setPicked(e.target.checked ? new Set(pickable) : new Set())} aria-label="Select all waiting proposals" /> Select all
            </label>
            <Button size="sm" variant="outline" disabled={picked.size === 0 || bulk.isPending} onClick={() => bulk.mutate([...picked])}>
              {bulk.isPending ? <Loader2Icon className="animate-spin" /> : <XIcon />} Dismiss {picked.size || ""} selected
            </Button>
          </div>
        )}
      </div>

      {q.isLoading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading proposals">{[0, 1].map((i) => <Skeleton key={i} className="h-48 w-full" />)}</div>
      ) : q.isError ? (
        <Alert variant="destructive" role="alert">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>We could not load the proposals</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">Nothing was changed. <Button variant="outline" size="sm" onClick={() => q.refetch()}>Try again</Button></AlertDescription>
        </Alert>
      ) : rows.length === 0 ? (
        filter === "proposed" ? (
          <EmptyState
            variant="first-use" icon={LightbulbIcon} title="Nothing to review right now"
            description={overview.signals.qualifying === 0
              ? `Proposals appear when the same objection, question or draft edit shows up at least ${minOcc} times. ${overview.signals.total} ${overview.signals.total === 1 ? "thing has" : "things have"} been noticed so far, none often enough yet.`
              : `${overview.signals.qualifying} repeated ${overview.signals.qualifying === 1 ? "thing is" : "things are"} ready to be turned into proposals. Look for improvements to prepare them.`}
            action={can.can_scan ? { label: scanning ? "Looking" : "Look for improvements", onClick: onScan } : undefined}
          />
        ) : (
          <EmptyState variant="no-results" icon={SearchIcon} title={`No ${filter === "stale" ? "out of date" : filter} proposals`} description="They show up here once you decide on a proposal." />
        )
      ) : (
        <ul className="space-y-3">
          {rows.map((p) => (
            <li key={p.id}>
              <ProposalCard
                p={p} canAccept={can.can_accept} canDismiss={can.can_dismiss} busy={dismiss.isPending && dismiss.variables?.id === p.id}
                selected={picked.has(p.id)} onSelect={(on) => setPicked((s) => { const n = new Set(s); if (on) n.add(p.id); else n.delete(p.id); return n; })}
                onAccept={setAccepting} onDismiss={(x) => dismiss.mutate(x)}
              />
            </li>
          ))}
        </ul>
      )}
      <AcceptDialog proposal={accepting} onClose={() => setAccepting(null)} />
    </div>
  );
}
