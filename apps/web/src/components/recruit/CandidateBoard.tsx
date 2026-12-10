/**
 * A job's pipeline as columns (one per stage) and as a table with bulk actions. Cards move with the Move menu (keyboard and phone) or by dragging
 * (desktop). Moving to Rejected asks why. A card moved forward by outreach (a message went out, they replied) says so.
 */
import { useState } from "react";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { ChevronDown, GripVertical, Send } from "lucide-react";
import { ScrollHint } from "@/components/crm/ScrollHint";
import { PersonAvatar, Tag } from "@/components/ds";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Candidate, Stage } from "@/lib/api/recruit-api";
import { BOARD_STAGES, REJECTION_LABEL, SOURCE_LABEL, STAGE_HINT, STAGE_LABEL } from "@/lib/recruit";
import { cn } from "@/lib/utils";
import { FitBadge, StageBadge } from "./RecruitBits";

function CardBody({ c, overlay }: { c: Candidate; overlay?: boolean }) {
  return (
    <div className={cn("space-y-2", overlay && "w-64 rounded-lg border bg-card p-3 shadow-lg")}>
      <div className="flex items-start gap-2">
        <PersonAvatar name={c.name} src={c.picture_url} className="size-8 shrink-0" />
        <div className="min-w-0">
          <p className="break-words text-sm font-medium leading-tight">{c.name}</p>
          <p className="line-clamp-2 break-words text-xs text-muted-foreground">{c.headline || [c.current_title, c.current_company].filter(Boolean).join(" at ") || "No headline"}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <FitBadge fit={c.fit} />
        {c.open_to_work && <Tag>Open to work</Tag>}
        {c.rejection_reason && <Tag>{REJECTION_LABEL[c.rejection_reason]}</Tag>}
        {c.tags.slice(0, 3).map((t) => <Tag key={t}>{t}</Tag>)}
      </div>
      {c.fit?.missing.length ? <p className="line-clamp-2 text-xs text-muted-foreground">Missing: {c.fit.missing.join(", ")}</p> : null}
      {c.stage_auto && <p className="flex items-center gap-1 text-xs text-muted-foreground"><Send className="size-3" aria-hidden /> Moved by outreach</p>}
    </div>
  );
}

/** `stages`: the columns of the workspace (agency mode has its own, see boardStages). */
export function MoveMenu({ c, onMove, size = "sm", stages = BOARD_STAGES }: { c: Candidate; onMove: (c: Candidate, stage: Stage) => void; size?: "sm" | "default"; stages?: Stage[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant={size === "sm" ? "ghost" : "outline"} size="sm" className={cn("shrink-0 gap-1 text-xs max-sm:h-11", size === "sm" && "h-7 px-2")} aria-label={`Move ${c.name} to another stage`}>
          Move <ChevronDown className="size-3" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {stages.filter((s) => s !== c.stage).map((s) => <DropdownMenuItem key={s} onSelect={() => onMove(c, s)}>Move to {STAGE_LABEL[s].toLowerCase()}</DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Card({ c, canWrite, onOpen, onMove, stages }: { c: Candidate; canWrite: boolean; onOpen: (c: Candidate) => void; onMove: (c: Candidate, stage: Stage) => void; stages: Stage[] }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: c.id, disabled: !canWrite });
  return (
    <li ref={setNodeRef} className={cn("flex items-stretch rounded-lg border bg-card transition-colors hover:border-foreground/20", isDragging && "opacity-40")} data-testid="candidate-card">
      {canWrite && (
        <button type="button" {...attributes} {...listeners} aria-label={`Drag ${c.name}. Press space to pick up, arrow keys to choose a stage.`} className="hidden w-6 shrink-0 cursor-grab items-center justify-center rounded-l-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex">
          <GripVertical className="size-4" aria-hidden />
        </button>
      )}
      <button type="button" onClick={() => onOpen(c)} className="min-w-0 flex-1 rounded-lg p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring" aria-label={`Open ${c.name}`}>
        <CardBody c={c} />
      </button>
      {canWrite && <div className="flex items-start p-1"><MoveMenu c={c} onMove={onMove} stages={stages} /></div>}
    </li>
  );
}

function Column({ stage, items, canWrite, onOpen, onMove, stages }: { stage: Stage; items: Candidate[]; canWrite: boolean; onOpen: (c: Candidate) => void; onMove: (c: Candidate, stage: Stage) => void; stages: Stage[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage:${stage}`, disabled: !canWrite });
  return (
    <section aria-label={STAGE_LABEL[stage]} className="w-72 shrink-0 snap-start" data-testid={`col-${stage}`}>
      <header className="mb-2 px-1">
        <h3 className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{STAGE_LABEL[stage]}</span>
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground" aria-label={`${items.length} candidates`}>{items.length}</span>
        </h3>
        <p className="text-xs text-muted-foreground">{STAGE_HINT[stage]}</p>
      </header>
      <ul ref={setNodeRef} className={cn("min-h-24 space-y-2 rounded-xl border border-dashed bg-muted/30 p-2 transition-colors", isOver && "border-primary bg-primary/5")}>
        {items.length === 0 && <li className="list-none px-2 py-6 text-center text-xs text-muted-foreground">{canWrite ? "Drop a candidate here" : "None yet"}</li>}
        {items.map((c) => <Card key={c.id} c={c} canWrite={canWrite} onOpen={onOpen} onMove={onMove} stages={stages} />)}
      </ul>
    </section>
  );
}

export function CandidateBoard({ items, canWrite, onOpen, onMove, stages = BOARD_STAGES }: { items: Candidate[]; canWrite: boolean; onOpen: (c: Candidate) => void; onMove: (c: Candidate, stage: Stage) => void; stages?: Stage[] }) {
  const [dragging, setDragging] = useState<Candidate | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const onDragStart = (e: DragStartEvent) => setDragging(items.find((c) => c.id === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    if (!e.over) return;
    const c = items.find((x) => x.id === e.active.id);
    const stage = String(e.over.id).replace("stage:", "") as Stage;
    if (c && c.stage !== stage) onMove(c, stage);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
      <ScrollHint scrollClassName="snap-x snap-proximity scroll-pl-1 pb-3">
        <div className="flex w-max items-start gap-4">
          {stages.map((s) => <Column key={s} stage={s} items={items.filter((c) => c.stage === s)} canWrite={canWrite} onOpen={onOpen} onMove={onMove} stages={stages} />)}
        </div>
      </ScrollHint>
      <DragOverlay>{dragging ? <CardBody c={dragging} overlay /> : null}</DragOverlay>
    </DndContext>
  );
}

/** The same candidates as rows, for sorting by fit and acting on many at once. */
export function CandidateTable({ items, selected, onSelect, onOpen, canWrite }: { items: Candidate[]; selected: Set<string>; onSelect: (next: Set<string>) => void; onOpen: (c: Candidate) => void; canWrite: boolean }) {
  const all = items.length > 0 && items.every((c) => selected.has(c.id));
  const toggle = (id: string) => { const n = new Set(selected); if (n.has(id)) n.delete(id); else n.add(id); onSelect(n); };
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[720px] text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            {canWrite && <th className="w-10 p-3"><Checkbox checked={all} onCheckedChange={() => onSelect(all ? new Set() : new Set(items.map((c) => c.id)))} aria-label="Select every candidate shown" /></th>}
            <th className="p-3 font-medium">Candidate</th>
            <th className="p-3 font-medium">Fit</th>
            <th className="p-3 font-medium">Why</th>
            <th className="p-3 font-medium">Stage</th>
            <th className="p-3 font-medium">Source</th>
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.id} className="border-t align-top hover:bg-muted/30">
              {canWrite && <td className="p-3"><Checkbox checked={selected.has(c.id)} onCheckedChange={() => toggle(c.id)} aria-label={`Select ${c.name}`} /></td>}
              <td className="p-3">
                <button type="button" onClick={() => onOpen(c)} className="flex items-start gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <PersonAvatar name={c.name} src={c.picture_url} className="size-8 shrink-0" />
                  <span className="min-w-0">
                    <span className="block font-medium hover:underline">{c.name}</span>
                    <span className="line-clamp-1 block max-w-[16rem] text-xs text-muted-foreground">{c.headline}</span>
                  </span>
                </button>
              </td>
              <td className="p-3"><FitBadge fit={c.fit} /></td>
              <td className="max-w-[22rem] p-3 text-xs text-muted-foreground"><span className="line-clamp-2">{c.fit?.ai_line || c.fit?.line || "Not checked yet"}</span></td>
              <td className="p-3"><StageBadge stage={c.stage} auto={c.stage_auto} /></td>
              <td className="p-3 text-xs text-muted-foreground">{SOURCE_LABEL[c.source] ?? c.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
