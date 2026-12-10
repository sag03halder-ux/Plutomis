"use client";

/**
 * Pipeline: the investors you are raising from, as a board (columns are stages), a funnel (where they drop off, cut four ways) or a list.
 * You set the stage of each investor (it also moves forward by itself when people you saved from the fund are contacted or reply). Marking passed asks why.
 * Nothing here sends a message. Writes need member or owner.
 */
import { Suspense, lazy, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { PageContainer, PageHeader, SegmentedFilter } from "@/components/ds";
import { PassReasonDialog } from "@/components/raise/PassReasonDialog";
import { PipelineBoard } from "@/components/raise/PipelineBoard";
import { RaiseNav } from "@/components/raise/RaiseNav";
import { CardsSkeleton, RaiseError } from "@/components/raise/RaiseStates";
import { TargetsTable } from "@/components/raise/TargetsTable";
import { useBoardColumns, useFunnelCuts, usePatchTarget, usePrefetchRaise, useRaiseTarget, useRaiseTargetList, useRemoveTarget, useUndoStage } from "@/components/raise/raise-hooks";

// loaded when first needed: the drawer (intro paths, deck drafts) when an investor is opened, the cuts when the Funnel view is chosen
const InvestorDrawer = lazy(() => import("@/components/raise/InvestorDrawer").then((m) => ({ default: m.InvestorDrawer })));
const FunnelCuts = lazy(() => import("@/components/raise/FunnelCuts").then((m) => ({ default: m.FunnelCuts })));
const loadDrawer = () => { import("@/components/raise/InvestorDrawer").catch(() => undefined); };
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspaceRole } from "@/hooks/useCrm";
import type { PassReason, Target, TargetPatch, TargetStage } from "@/lib/api/funding-raise-api";
import { TARGET_STAGE_LABEL } from "@/lib/funding-raise";

type View = "board" | "funnel" | "list";
const VIEWS: View[] = ["board", "funnel", "list"];

function CutsSkeleton() {
  return <div className="grid gap-4 md:grid-cols-2" aria-busy="true" aria-label="Loading the cuts">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-40 rounded-lg" />)}</div>;
}

export default function RaisePipeline() {
  const { canWrite } = useWorkspaceRole();
  const [sp, setSp] = useSearchParams();
  const view: View = VIEWS.includes(sp.get("view") as View) ? (sp.get("view") as View) : "board";
  const openId = sp.get("investor");
  // each board column and the list view load 50 at a time; nothing loads every investor
  const columns = useBoardColumns(view === "board");
  const list = useRaiseTargetList(undefined, view === "list");
  const cuts = useFunnelCuts(view === "funnel");
  const patch = usePatchTarget();
  const undo = useUndoStage();
  const remove = useRemoveTarget(() => setParam("investor", null));
  const [passFor, setPassFor] = useState<Target | null>(null);
  const prefetch = usePrefetchRaise();
  // the drawer is loaded the first time an investor is opened, then stays mounted so it can animate closed
  const drawerUsed = useRef(false);
  if (openId) drawerUsed.current = true;

  // the investor of the drawer: on a page already loaded, else asked for by id (a link, or a card beyond the first 50)
  const loaded = useMemo(() => (view === "board" ? columns.flatMap((c) => c.list.items) : view === "list" ? list.items : []), [view, columns, list.items]);
  const found = openId ? loaded.find((t) => t.id === openId) ?? null : null;
  const loading = view === "board" ? columns.some((c) => c.list.isLoading) : view === "list" ? list.isLoading : false;
  const one = useRaiseTarget(openId, !found && !loading);
  const open = found ?? one.data ?? null;
  const setParam = (k: string, v: string | null) => { const p = new URLSearchParams(sp); if (v) p.set(k, v); else p.delete(k); setSp(p, { replace: true }); };

  const onMove = (t: Target, stage: TargetStage) => {
    if (stage === "passed") { setPassFor(t); return; }
    patch.mutate({ id: t.id, patch: { stage }, success: `${t.fund.name}: ${TARGET_STAGE_LABEL[stage].toLowerCase()}` });
  };
  const onPatch = (t: Target, p: TargetPatch, success?: string) => patch.mutate({ id: t.id, patch: p, success });
  const confirmPass = (reason: PassReason) => {
    if (!passFor) return;
    const t = passFor;
    setPassFor(null);
    patch.mutate({ id: t.id, patch: { stage: "passed", pass_reason: reason }, success: `${t.fund.name}: marked passed` });
  };

  // a drawer link to an investor that is not (or no longer) in the list: say so once the list has loaded
  const missing = !!openId && !open && !loading && !one.isLoading && one.isError;

  return (
    <PageContainer width="full">
      <div className="mx-auto flex w-full min-w-0 max-w-[1280px] flex-col gap-6">
        <PageHeader
          title="Pipeline"
          documentTitle="Pipeline"
          description="The investors you are raising from. Move them through the stages, see where they drop off, and open one for notes, your deck and the intro path."
          actions={<Button asChild variant="outline" className="max-sm:h-11" onPointerEnter={() => prefetch("/raise/matches")} onFocus={() => prefetch("/raise/matches")}><Link to="/raise/matches">Find more investors</Link></Button>}
          tabs={<RaiseNav />}
        />
        <div className="flex flex-wrap items-center gap-3">
          <SegmentedFilter
            label="Pipeline view"
            value={view}
            onChange={(v) => setParam("view", v === "board" ? null : v)}
            options={[{ value: "board", label: "Board" }, { value: "funnel", label: "Funnel" }, { value: "list", label: "List" }]}
          />
        </div>
      </div>

      <div className="mx-auto w-full min-w-0 max-w-[1280px] space-y-6 pb-8">
        {view === "funnel" ? (
          <>
            <section aria-label="Cuts" className="space-y-3">
              <h2 className="text-base font-semibold">Where investors drop off</h2>
              {cuts.isError ? <RaiseError error={cuts.error} what="the funnel cuts" onRetry={() => cuts.refetch()} /> : cuts.isLoading || !cuts.data ? <CutsSkeleton /> : <Suspense fallback={<CutsSkeleton />}><FunnelCuts cuts={cuts.data} /></Suspense>}
            </section>
          </>
        ) : (view === "board" ? columns.every((c) => c.list.isError) : list.isError) ? (
          <RaiseError error={view === "board" ? columns[0].list.error : list.error} what="your pipeline" onRetry={() => (view === "board" ? columns.forEach((c) => c.list.refetch()) : list.refetch())} />
        ) : (view === "board" ? columns.every((c) => c.list.isLoading) : list.isLoading) ? (
          view === "board" ? <div className="flex gap-4 overflow-hidden" aria-busy="true" aria-label="Loading your pipeline">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72 w-64 shrink-0 rounded-xl" />)}</div> : <CardsSkeleton label="Loading your pipeline" />
        ) : view === "board" ? (
          <>
            {!canWrite && <p className="text-sm text-muted-foreground" role="status">You can view the pipeline. Ask an owner or member to move investors.</p>}
            <div onPointerOver={loadDrawer} onFocus={loadDrawer}>
              <PipelineBoard columns={columns} canWrite={canWrite} onOpen={(t) => setParam("investor", t.id)} onMove={onMove} onUndo={(t) => undo.mutate(t.id)} />
            </div>
          </>
        ) : (
          <TargetsTable list={list} onOpen={(t) => setParam("investor", t.id)} />
        )}
      </div>

      {drawerUsed.current && <Suspense fallback={null}><InvestorDrawer
        target={open}
        open={!!openId && (!!open || missing)}
        canWrite={canWrite}
        saving={patch.isPending}
        onOpenChange={(o) => { if (!o) setParam("investor", null); }}
        onMove={onMove}
        onPatch={onPatch}
        onUndo={(t) => undo.mutate(t.id)}
        onRemove={async (t) => { await remove.mutateAsync(t.id); }}
      /></Suspense>}
      <PassReasonDialog open={!!passFor} fundName={passFor?.fund.name ?? ""} initial={passFor?.pass_reason} busy={patch.isPending} onCancel={() => setPassFor(null)} onConfirm={confirmPass} />
    </PageContainer>
  );
}
