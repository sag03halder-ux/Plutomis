"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCorners, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from "@dnd-kit/core";
import { AlertCircle, CalendarDays, GripVertical, Handshake, Plus, Search } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { MemberAvatar } from "@/components/members/MemberAvatar";
import { DealSheet } from "@/components/crm/DealSheet";
import { formatDay, formatMoney } from "@/components/crm/crm-format";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { ScrollHint } from "@/components/crm/ScrollHint";
import { crmApi, type Deal, type Pipeline, type Stage } from "@/lib/api/crm-api";
import { queryKeys } from "@/lib/query";
import { usePipelines, useWorkspaceRole } from "@/hooks/useCrm";
import { useWorkspaceMembers } from "@/hooks/useWorkspaceMembers";
import { cn } from "@/lib/utils";

/** "1,200 USD + 300 EUR": totals never mix currencies. */
export function totalsText(deals: Deal[]): string {
  const sums = new Map<string, number>();
  for (const d of deals) if (d.value !== null) sums.set(d.currency, (sums.get(d.currency) ?? 0) + d.value);
  if (sums.size === 0) return "No value";
  return [...sums].map(([cur, v]) => formatMoney(v, cur)).join(" + ");
}

export function DealsBoard() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const { data: members = [] } = useWorkspaceMembers();
  const { canWrite } = useWorkspaceRole();
  const pipelines = usePipelines();
  const [pipelineId, setPipelineId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState("all");
  const [openDeal, setOpenDeal] = useState<Deal | null>(null);
  const [creating, setCreating] = useState<{ stageId?: string } | null>(null);
  const [dragging, setDragging] = useState<Deal | null>(null);
  const [pendingLost, setPendingLost] = useState<{ deal: Deal; stage: Stage } | null>(null);
  const [lostReason, setLostReason] = useState("");

  const pipeline: Pipeline | undefined = pipelines.data?.find((p) => p.id === pipelineId) ?? pipelines.data?.find((p) => p.is_default) ?? pipelines.data?.[0];
  const filters = useMemo(() => ({ pipeline_id: pipeline?.id, owner: owner === "all" ? undefined : owner }), [pipeline?.id, owner]);
  const key = queryKeys.crm.deals(workspaceId, filters);
  const deals = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => crmApi.listDeals(filters, signal),
    enabled: !!workspaceId && !!pipeline,
  });

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));

  const move = useMutation({
    mutationFn: (v: { deal: Deal; stage: Stage; reason?: string }) => crmApi.moveDeal(v.deal.id, { stage_id: v.stage.id, lost_reason: v.reason || null }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<{ items: Deal[]; truncated: boolean }>(key);
      if (prev) qc.setQueryData(key, { ...prev, items: prev.items.map((d) => (d.id === v.deal.id ? { ...d, stage_id: v.stage.id, status: v.stage.kind } : d)) });
      return { prev };
    },
    onError: (e: Error, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      toast.error("Could not move the deal", { description: e.message });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["crm", workspaceId, "deals"] }),
  });

  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (deals.data?.items ?? []).filter((d) => !needle || d.title.toLowerCase().includes(needle) || (d.company_name ?? "").toLowerCase().includes(needle) || (d.person_name ?? "").toLowerCase().includes(needle));
  }, [deals.data, q]);

  const onDragStart = (e: DragStartEvent) => setDragging(visible.find((d) => d.id === e.active.id) ?? null);
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    if (!pipeline || !e.over) return;
    const deal = visible.find((d) => d.id === e.active.id);
    const stage = pipeline.stages.find((s) => `stage:${s.id}` === e.over!.id);
    if (!deal || !stage || stage.id === deal.stage_id) return;
    if (stage.kind === "lost") {
      setLostReason("");
      setPendingLost({ deal, stage });
      return;
    }
    move.mutate({ deal, stage });
  };

  if (pipelines.isLoading) {
    return <div className="flex min-w-0 gap-4 overflow-x-auto" aria-busy="true">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72 w-72 shrink-0 rounded-xl" />)}</div>;
  }
  if (pipelines.isError || !pipeline) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
        <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(pipelines.error as Error)?.message || "No pipeline is available for your role yet. Ask an admin to open the CRM once."}</span>
        <Button variant="outline" size="sm" onClick={() => pipelines.refetch()}>Retry</Button>
      </div>
    );
  }

  const open = visible.filter((d) => d.status === "open");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {pipelines.data!.length > 1 && (
          <Select value={pipeline.id} onValueChange={setPipelineId}>
            <SelectTrigger className="h-9 w-[190px] text-sm" aria-label="Pipeline"><SelectValue /></SelectTrigger>
            <SelectContent>{pipelines.data!.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
          </Select>
        )}
        <div className="relative min-w-[200px] max-w-xs flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search deals" aria-label="Search deals" className="h-9 pl-8 text-sm" />
        </div>
        <Select value={owner} onValueChange={setOwner}>
          <SelectTrigger className="h-9 w-[170px] text-sm" aria-label="Filter by owner"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All owners</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {members.map((m) => <SelectItem key={m.user_id} value={m.user_id}>{m.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="ml-auto flex items-center gap-4">
          <p className="text-sm text-muted-foreground"><span className="font-medium text-foreground">{open.length}</span> open, {totalsText(open)}</p>
          {canWrite && <Button onClick={() => setCreating({})}><Plus /> New deal</Button>}
        </div>
      </div>

      {deals.isError && !deals.data ? (
        <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
          <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(deals.error as Error)?.message || "Could not load deals."}</span>
          <Button variant="outline" size="sm" onClick={() => deals.refetch()}>Retry</Button>
        </div>
      ) : deals.isLoading ? (
        <div className="flex min-w-0 gap-4 overflow-x-auto" aria-busy="true">{pipeline.stages.slice(0, 4).map((s) => <Skeleton key={s.id} className="h-72 w-72 shrink-0 rounded-xl" />)}</div>
      ) : (deals.data?.items.length ?? 0) === 0 && !q ? (
        <Empty className="rounded-xl border border-dashed py-16">
          <EmptyHeader>
            <EmptyMedia variant="icon"><Handshake /></EmptyMedia>
            <EmptyTitle>No deals yet</EmptyTitle>
            <EmptyDescription>Track an opportunity with a person or company and move it through {pipeline.name}.</EmptyDescription>
          </EmptyHeader>
          {canWrite && <EmptyContent><Button onClick={() => setCreating({})}><Plus /> Create a deal</Button></EmptyContent>}
        </Empty>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
          <ScrollHint scrollClassName="snap-x snap-proximity scroll-pl-1 pb-3">
            <div className="flex w-max items-start gap-4">
              {pipeline.stages.map((stage) => (
                <Column key={stage.id} stage={stage} deals={visible.filter((d) => d.stage_id === stage.id)} members={members} canWrite={canWrite} onOpen={setOpenDeal} onAdd={() => setCreating({ stageId: stage.id })} />
              ))}
            </div>
          </ScrollHint>
          <DragOverlay>{dragging ? <CardBody deal={dragging} members={members} overlay /> : null}</DragOverlay>
        </DndContext>
      )}

      {(openDeal || creating) && (
        <DealSheet
          deal={openDeal}
          pipeline={pipeline}
          open
          initialStageId={creating?.stageId}
          onOpenChange={(o) => { if (!o) { setOpenDeal(null); setCreating(null); } }}
        />
      )}

      <Dialog open={!!pendingLost} onOpenChange={(o) => { if (!o) setPendingLost(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Mark as lost</DialogTitle>
            <DialogDescription>{pendingLost?.deal.title}. A short reason helps later when you look back at what was lost.</DialogDescription>
          </DialogHeader>
          <Textarea value={lostReason} maxLength={500} onChange={(e) => setLostReason(e.target.value)} placeholder="Reason (optional)" rows={3} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingLost(null)}>Cancel</Button>
            <Button onClick={() => { if (pendingLost) move.mutate({ ...pendingLost, reason: lostReason.trim() }); setPendingLost(null); }}>Mark as lost</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Column({ stage, deals, members, canWrite, onOpen, onAdd }: { stage: Stage; deals: Deal[]; members: ReturnType<typeof useWorkspaceMembers>["data"] & object; canWrite: boolean; onOpen: (d: Deal) => void; onAdd: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage:${stage.id}` });
  return (
    <section aria-label={stage.name} className="w-72 shrink-0 snap-start">
      <header className="mb-2 flex items-start justify-between gap-2 px-1">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-medium">
            <span className="truncate">{stage.name}</span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">{deals.length}</span>
          </h2>
          <p className="text-xs text-muted-foreground">{totalsText(deals)}{stage.kind === "open" && stage.probability > 0 ? `, ${stage.probability}%` : stage.kind !== "open" ? `, ${stage.kind}` : ""}</p>
        </div>
        {canWrite && stage.kind === "open" && (
          <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label={`Add a deal to ${stage.name}`} onClick={onAdd}><Plus /></Button>
        )}
      </header>
      <div ref={setNodeRef} className={cn("min-h-24 space-y-2 rounded-xl border border-dashed bg-muted/30 p-2 transition-colors", isOver && "border-primary bg-primary/5")}>
        {deals.length === 0 && <p className="px-2 py-6 text-center text-xs text-muted-foreground">{canWrite ? "Drop a deal here" : "No deals"}</p>}
        {deals.map((d) => <DealCard key={d.id} deal={d} members={members} draggable={canWrite} onOpen={() => onOpen(d)} />)}
      </div>
    </section>
  );
}

function DealCard({ deal, members, draggable, onOpen }: { deal: Deal; members: any[]; draggable: boolean; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: deal.id, disabled: !draggable });
  return (
    <div ref={setNodeRef} className={cn("flex items-stretch rounded-lg border bg-card transition-colors hover:border-foreground/20", isDragging && "opacity-40")}>
      {draggable && (
        <button type="button" {...attributes} {...listeners} aria-label={`Move ${deal.title}. Press space to pick up, arrow keys to choose a stage.`} className="flex w-6 shrink-0 cursor-grab items-center justify-center rounded-l-lg text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <GripVertical className="size-4" />
        </button>
      )}
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 rounded-r-lg p-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <CardBody deal={deal} members={members} />
      </button>
    </div>
  );
}

function CardBody({ deal, members, overlay }: { deal: Deal; members: any[]; overlay?: boolean }) {
  const owner = members.find((m) => m.user_id === deal.owner_user_id);
  return (
    <div className={cn("space-y-1.5", overlay && "w-72 rounded-lg border bg-card p-3 shadow-lg")}>
      <p className="line-clamp-2 break-words text-sm font-medium">{deal.title}</p>
      {(deal.company_name || deal.person_name) && <p className="truncate text-xs text-muted-foreground">{[deal.company_name, deal.person_name].filter(Boolean).join(" · ")}</p>}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium tabular-nums text-foreground">{deal.value !== null ? formatMoney(deal.value, deal.currency) : "No value"}</span>
        <span className="flex items-center gap-2">
          {deal.expected_close && <span className="inline-flex items-center gap-1"><CalendarDays className="size-3" />{formatDay(deal.expected_close)}</span>}
          {owner && <MemberAvatar member={owner} className="size-5" />}
        </span>
      </div>
    </div>
  );
}
