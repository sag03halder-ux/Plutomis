"use client";

/**
 * The Fundraising tab of Funnels: where the investors you saved from VC funds are. Added, contacted and replied are read from the leads, the
 * same way the Outreach funnel reads them, so the two pages agree. Intro call, partner meeting, term sheet and passed are marked by a person, from the
 * stage menu of an investor's row (member and up). A mark can be undone. Every number opens the people behind it.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { InfiniteListFooter } from "@/components/ds";
import { ChevronDown, Info, Landmark, Loader2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { InlineNotice } from "@/components/campaigns/targeting";
import { EmptyState } from "@/components/ds";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { useWorkspaceRole } from "@/hooks/useCrm";
import { PAGE_SIZE, useInfiniteList } from "@/hooks/useInfiniteList";
import {
  getPipeline, getPipelinePeople, markInvestorStage, undoInvestorMark,
  type Markable, type PipelineKey, type PipelinePerson, type PipelineStage, type PipelineState,
} from "@/lib/api/fundraising-api";
import { MARK_LABEL, PIPELINE_LABEL, rateText } from "@/lib/fundraising";
import { cn } from "@/lib/utils";

const n = (v: number) => v.toLocaleString();
const STATE_LABEL: Record<PipelineState, string> = { reached: "reached this stage", moved_on: "moved on", waiting: "still waiting", ended: "ended here" };
const MARKS: Markable[] = ["intro_call", "partner_meeting", "term_sheet", "passed"];

/** The stage menu of one investor: mark a stage, or undo the latest mark. Viewers see the stage as text. */
export function InvestorStageMenu({ person, onChanged }: { person: Pick<PipelinePerson, "lead_id" | "name" | "stage" | "passed">; onChanged: () => void }) {
  const mark = useMutation({
    mutationFn: (stage: Markable) => markInvestorStage(person.lead_id, stage),
    onSuccess: (_r, stage) => { toast.success(`${person.name}: marked ${MARK_LABEL[stage].toLowerCase()}`); onChanged(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save the mark. Try again."),
  });
  const undo = useMutation({
    mutationFn: () => undoInvestorMark(person.lead_id),
    onSuccess: () => { toast.success(`Undid the latest mark for ${person.name}`); onChanged(); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Nothing to undo, or you cannot undo this mark."),
  });
  const busy = mark.isPending || undo.isPending;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={busy} className="max-sm:h-11" aria-label={`Update the stage of ${person.name}`}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null} Update stage <ChevronDown aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {MARKS.map((m) => <DropdownMenuItem key={m} onSelect={() => mark.mutate(m)}>Mark {MARK_LABEL[m].toLowerCase()}</DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => undo.mutate()}><Undo2 aria-hidden /> Undo the latest mark</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function StageRow({ s, max, onOpen, active }: { s: PipelineStage; max: number; onOpen: (stage: PipelineKey, state: PipelineState) => void; active: { stage: PipelineKey; state: PipelineState } | null }) {
  const width = max > 0 ? Math.max((s.reached / max) * 100, s.reached > 0 ? 1.5 : 0) : 0;
  const parts: Array<{ state: PipelineState; count: number; cls: string }> = [
    { state: "moved_on", count: s.moved_on ?? 0, cls: "bg-primary" },
    { state: "waiting", count: s.waiting ?? 0, cls: "bg-primary/25" },
    { state: "ended", count: s.ended_here, cls: "border border-dashed border-primary/60 bg-transparent" },
  ];
  const last = s.moved_on === null;
  return (
    <li className="grid gap-2 rounded-xl border bg-card p-3.5 md:grid-cols-[minmax(11rem,1.2fr)_6rem_8rem_minmax(0,2fr)] md:items-center" data-testid={`pipeline-${s.key}`}>
      <div className="min-w-0">
        <p className="text-sm font-medium">{s.label}</p>
        <p className="text-xs text-muted-foreground">{s.hint}</p>
      </div>
      <button
        type="button"
        onClick={() => onOpen(s.key, "reached")}
        disabled={s.reached === 0}
        className={cn("rounded text-left text-2xl font-semibold tabular-nums focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:text-muted-foreground", active?.stage === s.key && active.state === "reached" && "underline")}
        aria-label={`${s.label}: ${n(s.reached)} investors. Open these people`}
      >
        {n(s.reached)}
      </button>
      <div className="text-xs text-muted-foreground tabular-nums">
        {s.step_rate === null ? <span>First step</span> : <span><span className="font-medium text-foreground">{rateText(s.step_rate)}</span> of the step before</span>}
        {s.implied > 0 && (
          <p className="mt-0.5 inline-flex items-start gap-1" title="Counted because a later step was recorded for them, not because this step was recorded.">
            <Info className="mt-0.5 size-3 shrink-0" aria-hidden /> {n(s.implied)} implied
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-1.5">
        <div className="h-5 w-full rounded-md bg-muted/50" role="group" aria-label={`${s.label}: where the ${n(s.reached)} investors are`}>
          <div className="flex h-full overflow-hidden rounded-md" style={{ width: `${width}%` }}>
            {s.reached > 0 && !last && parts.filter((p) => p.count > 0).map((p) => (
              <button
                key={p.state}
                type="button"
                onClick={() => onOpen(s.key, p.state)}
                style={{ width: `${(p.count / s.reached) * 100}%` }}
                className={cn("block h-full min-w-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", p.cls)}
                title={`${n(p.count)} ${STATE_LABEL[p.state]}. Open these people`}
                aria-label={`${s.label}: ${n(p.count)} ${STATE_LABEL[p.state]}. Open these people`}
              />
            ))}
          </div>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {last
            ? `${n(s.ended_here)} ended here. Nothing is tracked after a term sheet.`
            : `${n(s.moved_on ?? 0)} moved on, ${n(s.waiting ?? 0)} still waiting, ${n(s.ended_here)} ended`}
        </p>
      </div>
    </li>
  );
}

function People({ stage, state, label, canWrite, onChanged }: { stage: PipelineKey; state: PipelineState; label: string; canWrite: boolean; onChanged: () => void }) {
  const { workspaceId } = useWorkspace();
  // the people behind a bar, 50 at a time; the next 50 load as the list scrolls
  const q = useInfiniteList<PipelinePerson, number>({
    queryKey: ["fundraising", workspaceId, "pipeline-people", stage, state],
    enabled: !!workspaceId,
    firstCursor: 0,
    getId: (p) => p.lead_id,
    fetchPage: async (offset, signal) => {
      const page = await getPipelinePeople({ stage, state, limit: PAGE_SIZE, offset }, signal);
      return { items: page.items, total: page.total, next: page.next_offset !== undefined ? page.next_offset : offset + page.items.length < page.total && page.items.length > 0 ? offset + page.items.length : null };
    },
  });
  return (
    <section className="space-y-2 rounded-xl border bg-card p-3.5" aria-label={`Investors: ${label}`} data-testid="pipeline-people">
      <h3 className="text-sm font-semibold">{label}{q.total !== null ? ` (${n(q.total)})` : ""}</h3>
      {q.isLoading ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
      ) : q.isError ? (
        <InlineNotice tone="danger" title="Could not load these people" action={<Button variant="outline" size="sm" onClick={() => q.refetch()} className="max-sm:h-11">Retry</Button>}>{(q.error as Error).message}</InlineNotice>
      ) : !q.items.length ? (
        <p className="py-4 text-sm text-muted-foreground">Nobody is here right now.</p>
      ) : (
        <>
        <ul className="divide-y">
          {q.items.map((p) => (
            <li key={p.lead_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {p.person_id ? <Link to={`/crm/people/${p.person_id}`} className="hover:underline">{p.name}</Link> : p.name}
                  <Badge variant="secondary" className="font-normal">{PIPELINE_LABEL[p.stage]}{p.implied ? ", implied" : ""}</Badge>
                  {p.passed && <Badge variant="outline" className="font-normal">Passed</Badge>}
                  {p.ended && !p.passed && <Badge variant="outline" className="font-normal">Ended</Badge>}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {p.headline || p.company || ""}
                  {p.fund && <>{p.headline || p.company ? ". Fund: " : "Fund: "}<Link to={`/funds/${p.fund.slug}`} className="underline-offset-2 hover:underline">{p.fund.name}</Link></>}
                </p>
              </div>
              {canWrite && <InvestorStageMenu person={p} onChanged={onChanged} />}
            </li>
          ))}
        </ul>
        <InfiniteListFooter loaded={q.items.length} total={q.total} hasMore={q.hasMore} isLoadingMore={q.isLoadingMore} failed={q.loadMoreFailed} errorMessage={(q.query.error as Error | null)?.message} onLoadMore={q.loadMore} onRetry={() => q.query.fetchNextPage()} noun="investors" />
        </>
      )}
    </section>
  );
}

export function FundraisingTab() {
  const { workspaceId } = useWorkspace();
  const { canWrite } = useWorkspaceRole();
  const qc = useQueryClient();
  const [open, setOpen] = useState<{ stage: PipelineKey; state: PipelineState } | null>(null);
  const funnel = useQuery({ queryKey: ["fundraising", workspaceId, "pipeline"], enabled: !!workspaceId, queryFn: ({ signal }) => getPipeline(signal) });
  const refresh = () => qc.invalidateQueries({ queryKey: ["fundraising", workspaceId] });

  if (funnel.isLoading) {
    return <div className="space-y-3" aria-busy="true" aria-label="Loading the fundraising pipeline">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-20 w-full rounded-xl" />)}</div>;
  }
  if (funnel.isError) {
    return (
      <InlineNotice tone="danger" title="Could not load the fundraising pipeline" action={<Button variant="outline" size="sm" onClick={() => funnel.refetch()} className="max-sm:h-11">Retry</Button>}>
        {(funnel.error as Error).message}
      </InlineNotice>
    );
  }
  const d = funnel.data!;
  if (d.investors === 0) {
    return (
      <EmptyState
        icon={Landmark}
        title="No investors in your pipeline yet"
        description="Pick funds in VC funds and save them as a list. The investors in that list appear here, and you can follow them from first message to a term sheet."
        action={{ label: "Open VC funds", href: "/funds" }}
        className="rounded-xl py-16"
      />
    );
  }
  const max = d.stages[0]?.reached ?? 0;
  const stage = open ? d.stages.find((s) => s.key === open.stage) : null;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {n(d.investors)} {d.investors === 1 ? "investor" : "investors"} from {n(d.funds)} {d.funds === 1 ? "fund" : "funds"}. {n(d.passed)} passed.
        Contacted and Replied come from your outreach, exactly as in the Outreach funnel. {canWrite ? "Use Update stage on an investor to record an intro call, a partner meeting, a term sheet or a pass." : "Ask a teammate with edit access to record intro calls, meetings and term sheets."}
      </p>
      <ol className="space-y-2" aria-label="Fundraising stages">
        {d.stages.map((s) => <StageRow key={s.key} s={s} max={max} onOpen={(k, st) => setOpen({ stage: k, state: st })} active={open} />)}
      </ol>
      {open && stage ? (
        <div className="space-y-2">
          <People stage={open.stage} state={open.state} label={`${stage.label}: ${STATE_LABEL[open.state]}`} canWrite={canWrite} onChanged={refresh} />
          <Button variant="ghost" size="sm" onClick={() => setOpen(null)} className="max-sm:h-11">Close the list</Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Click a number or a bar to see the people behind it.</p>
      )}
    </div>
  );
}
