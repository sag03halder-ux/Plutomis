import { useState } from "react";
import { Link } from "react-router-dom";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { ArrowRight, ChevronDown, GripVertical, Handshake, Undo2 } from "lucide-react";
import { ScrollHint } from "@/components/crm/ScrollHint";
import { InfiniteListFooter } from "@/components/ds";
import { formatDay } from "@/components/crm/crm-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Target, TargetStage } from "@/lib/api/funding-raise-api";
import { fundTypeLabel } from "@/lib/fundraising";
import { ALL_STAGES, BOARD_COLUMNS, NEXT_STAGE, PASS_REASON_LABEL, TARGET_STAGE_LABEL } from "@/lib/funding-raise";
import type { useRaiseTargetList } from "./raise-hooks";
import { cn } from "@/lib/utils";
import { TierBadge } from "./TierBadge";

function CardBody({ t, overlay }: { t: Target; overlay?: boolean }) {
  return (
    <div className={cn("space-y-1.5", overlay && "w-64 rounded-lg border bg-card p-3 shadow-lg")}>
      <p className="line-clamp-2 break-words text-sm font-medium leading-5">{t.fund.name}</p>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {t.snapshot?.tier && t.snapshot.score !== null && <TierBadge tier={t.snapshot.tier} score={t.snapshot.score} />}
        <span>{fundTypeLabel(t.fund.fund_type)}</span>
        {t.stage_at && <span>{formatDay(t.stage_at)}</span>}
      </div>
      {(t.warm_intro_asked || t.pass_reason) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {t.warm_intro_asked && <Badge variant="secondary" className="font-normal">Warm intro asked</Badge>}
          {t.pass_reason && <Badge variant="outline" className="font-normal">{PASS_REASON_LABEL[t.pass_reason]}</Badge>}
        </div>
      )}
    </div>
  );
}

function MoveMenu({ t, onMove, onUndo }: { t: Target; onMove: (t: Target, stage: TargetStage) => void; onUndo: (t: Target) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7 shrink-0 gap-1 px-2 text-xs max-sm:h-11" aria-label={`Move ${t.fund.name} to another stage`}>
          Move <ChevronDown className="size-3" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {ALL_STAGES.filter((s) => s !== t.stage).map((s) => <DropdownMenuItem key={s} onSelect={() => onMove(t, s)}>Move to {TARGET_STAGE_LABEL[s].toLowerCase()}</DropdownMenuItem>)}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => onUndo(t)}><Undo2 aria-hidden /> Undo the latest mark</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Card({ t, canWrite, onOpen, onMove, onUndo }: { t: Target; canWrite: boolean; onOpen: (t: Target) => void; onMove: (t: Target, stage: TargetStage) => void; onUndo: (t: Target) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: t.id, disabled: !canWrite });
  const next = NEXT_STAGE[t.stage];
  return (
    <li ref={setNodeRef} className={cn("group/card rounded-lg border bg-card transition-colors hover:border-foreground/20", isDragging && "opacity-40")} data-testid="board-card">
      <div className="flex items-stretch">
        {canWrite && (
          <button type="button" {...attributes} {...listeners} aria-label={`Drag ${t.fund.name}. Press space to pick up, arrow keys to choose a stage.`} className="hidden w-6 shrink-0 cursor-grab items-center justify-center rounded-l-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex">
            <GripVertical className="size-4" aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={() => onOpen(t)}
          // Shift + Right arrow moves a focused card one stage on: the keyboard way to work the board without dragging
          onKeyDown={(e) => { if (canWrite && next && e.shiftKey && e.key === "ArrowRight") { e.preventDefault(); onMove(t, next); } }}
          aria-keyshortcuts={canWrite && next ? "Shift+ArrowRight" : undefined}
          className="min-w-0 flex-1 rounded-lg px-3 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          aria-label={`Open ${t.fund.name}`}
        >
          <CardBody t={t} />
        </button>
        {canWrite && <div className="flex items-start p-1"><MoveMenu t={t} onMove={onMove} onUndo={onUndo} /></div>}
      </div>
      {canWrite && next && (
        <button
          type="button"
          onClick={() => onMove(t, next)}
          className="flex w-full items-center justify-between gap-2 border-t px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring max-sm:min-h-11"
          aria-label={`Move ${t.fund.name} to ${TARGET_STAGE_LABEL[next].toLowerCase()}`}
          data-testid="next-stage"
        >
          <span>Mark {TARGET_STAGE_LABEL[next].toLowerCase()}</span>
          <ArrowRight className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}

/** One column of the board is one list that loads 50 and then 50 more; its count is the server's total for the stage. */
export type BoardColumn = { key: TargetStage; list: ReturnType<typeof useRaiseTargetList> };

function Column({ col, list, canWrite, onOpen, onMove, onUndo }: { col: (typeof BOARD_COLUMNS)[number]; list: BoardColumn["list"]; canWrite: boolean; onOpen: (t: Target) => void; onMove: (t: Target, stage: TargetStage) => void; onUndo: (t: Target) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage:${col.key}`, disabled: !canWrite });
  const items = list.items;
  const count = list.total ?? items.length;
  return (
    <section aria-label={col.label} className="w-72 shrink-0 snap-start max-sm:w-[78vw]" data-testid={`col-${col.key}`}>
      <header className="mb-2 px-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{col.label}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground" aria-label={`${count} investors`}>{count.toLocaleString()}</span>
        </h3>
        <p className="text-xs text-muted-foreground">{col.hint}</p>
      </header>
      <ul ref={setNodeRef} className={cn("min-h-24 space-y-2 rounded-xl border border-dashed bg-muted/30 p-2 transition-colors", isOver && "border-primary bg-primary/5")}>
        {list.isLoading && [0, 1].map((i) => <li key={i} className="list-none space-y-2 rounded-lg border bg-card p-3" aria-hidden><span className="block h-4 w-3/4 animate-pulse rounded bg-muted" /><span className="block h-3 w-1/2 animate-pulse rounded bg-muted" /></li>)}
        {list.isError && <li className="list-none px-2 py-4 text-center text-xs text-muted-foreground" role="alert">Could not load this column. <button type="button" className="underline underline-offset-2" onClick={() => list.refetch()}>Retry</button></li>}
        {!list.isLoading && !list.isError && items.length === 0 && !list.hasMore && <li className="list-none px-2 py-6 text-center text-xs text-muted-foreground">{canWrite ? "Drop an investor here" : "None yet"}</li>}
        {items.map((t) => <Card key={t.id} t={t} canWrite={canWrite} onOpen={onOpen} onMove={onMove} onUndo={onUndo} />)}
      </ul>
      {(items.length > 0 || list.hasMore || list.loadMoreFailed) && (
        <InfiniteListFooter compact loaded={items.length} total={list.total} hasMore={list.hasMore} isLoadingMore={list.isLoadingMore} failed={list.loadMoreFailed} errorMessage={(list.query.error as Error | null)?.message} onLoadMore={list.loadMore} onRetry={() => list.query.fetchNextPage()} noun="investors" endText="End of this column." />
      )}
    </section>
  );
}

/** The pipeline as columns. Cards move through the Move menu (keyboard and phone) or by dragging (desktop). The server refuses a move behind a mark already made; Undo takes the latest mark back. */
export function PipelineBoard({ columns, canWrite, onOpen, onMove, onUndo }: { columns: BoardColumn[]; canWrite: boolean; onOpen: (t: Target) => void; onMove: (t: Target, stage: TargetStage) => void; onUndo: (t: Target) => void }) {
  const [dragging, setDragging] = useState<Target | null>(null);
  const loaded = columns.flatMap((c) => c.list.items);
  const everyTotal = columns.reduce((n, c) => n + (c.list.total ?? c.list.items.length), 0);
  const settled = columns.every((c) => !c.list.isLoading);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  const onDragStart = (e: DragStartEvent) => setDragging(loaded.find((t) => t.id === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    if (!e.over) return;
    const t = loaded.find((x) => x.id === e.active.id);
    const stage = String(e.over.id).replace("stage:", "") as TargetStage;
    if (!t || t.stage === stage) return;
    onMove(t, stage);
  };

  if (settled && everyTotal === 0 && columns.every((c) => !c.list.isError)) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-4 py-16 text-center" data-testid="board-empty">
        <Handshake className="size-8 text-muted-foreground" aria-hidden />
        <p className="font-medium">No investors in your pipeline yet</p>
        <p className="max-w-md text-sm text-muted-foreground">Add investors from your matches. They show up here as columns you can move them through.</p>
        <Button asChild className="mt-2 max-sm:h-11"><Link to="/raise/matches">Review your matches</Link></Button>
      </div>
    );
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
      {canWrite && <p className="mb-2 text-xs text-muted-foreground max-sm:hidden">Drag a card to another stage, or focus it and press Shift and the right arrow to move it one stage on.</p>}
      <ScrollHint scrollClassName="snap-x snap-proximity scroll-pl-1 pb-3">
        <div className="flex w-max items-start gap-4">
          {BOARD_COLUMNS.map((c) => <Column key={c.key} col={c} list={columns.find((x) => x.key === c.key)!.list} canWrite={canWrite} onOpen={onOpen} onMove={onMove} onUndo={onUndo} />)}
        </div>
      </ScrollHint>
      <DragOverlay>{dragging ? <CardBody t={dragging} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}
