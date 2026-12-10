"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { crmApi, type Pipeline, type Stage, type StageKind } from "@/lib/api/crm-api";
import { usePipelines } from "@/hooks/useCrm";

export function PipelinesSettings() {
  const { workspaceId } = useWorkspace();
  const qc = useQueryClient();
  const pipelines = usePipelines();
  const [selected, setSelected] = useState<string | null>(null);
  const [newPipeline, setNewPipeline] = useState("");
  const [newStage, setNewStage] = useState("");
  const pipeline = pipelines.data?.find((p) => p.id === selected) ?? pipelines.data?.find((p) => p.is_default) ?? pipelines.data?.[0];
  const refresh = () => qc.invalidateQueries({ queryKey: ["crm", workspaceId] });
  const fail = (title: string) => (e: Error) => toast.error(title, { description: e.message });

  const createPipeline = useMutation({ mutationFn: () => crmApi.createPipeline(newPipeline.trim()), onSuccess: (p: Pipeline) => { refresh(); setNewPipeline(""); setSelected(p.id); }, onError: fail("Could not create the pipeline") });
  const patchPipeline = useMutation({ mutationFn: (v: { id: string; body: { name?: string; is_default?: boolean } }) => crmApi.updatePipeline(v.id, v.body), onSuccess: refresh, onError: fail("Could not update the pipeline") });
  const deletePipeline = useMutation({ mutationFn: (id: string) => crmApi.deletePipeline(id), onSuccess: () => { refresh(); setSelected(null); toast.success("Pipeline deleted"); }, onError: fail("Could not delete the pipeline") });
  const createStage = useMutation({ mutationFn: () => crmApi.createStage(pipeline!.id, { name: newStage.trim() }), onSuccess: () => { refresh(); setNewStage(""); }, onError: fail("Could not add the stage") });
  const patchStage = useMutation({ mutationFn: (v: { id: string; body: { name?: string; probability?: number; kind?: StageKind } }) => crmApi.updateStage(v.id, v.body), onSuccess: refresh, onError: fail("Could not update the stage") });
  const deleteStage = useMutation({ mutationFn: (id: string) => crmApi.deleteStage(id), onSuccess: refresh, onError: fail("Could not delete the stage") });
  const reorder = useMutation({ mutationFn: (ids: string[]) => crmApi.reorderStages(pipeline!.id, ids), onSuccess: refresh, onError: fail("Could not reorder the stages") });

  if (pipelines.isLoading) return <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full rounded-lg" />)}</div>;
  if (pipelines.isError || !pipeline) {
    return (
      <div className="flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">
        <span className="flex items-center gap-2"><AlertCircle className="size-4" /> {(pipelines.error as Error)?.message || "No pipeline yet."}</span>
        <Button variant="outline" size="sm" onClick={() => pipelines.refetch()}>Retry</Button>
      </div>
    );
  }

  const move = (index: number, delta: number) => {
    const ids = pipeline.stages.map((s) => s.id);
    const j = index + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[index], ids[j]] = [ids[j]!, ids[index]!];
    reorder.mutate(ids);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={pipeline.id} onValueChange={setSelected}>
          <SelectTrigger className="h-9 w-[220px]" aria-label="Pipeline"><SelectValue /></SelectTrigger>
          <SelectContent>{pipelines.data!.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}{p.is_default ? " (default)" : ""}</SelectItem>)}</SelectContent>
        </Select>
        <form className="ml-auto flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (newPipeline.trim()) createPipeline.mutate(); }}>
          <Input value={newPipeline} onChange={(e) => setNewPipeline(e.target.value)} maxLength={100} placeholder="New pipeline name" aria-label="New pipeline name" className="h-9 w-52" />
          <Button type="submit" variant="outline" disabled={!newPipeline.trim() || createPipeline.isPending}><Plus /> Add pipeline</Button>
        </form>
      </div>

      <div className="space-y-3 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Input key={pipeline.id} defaultValue={pipeline.name} maxLength={100} aria-label="Pipeline name" className="h-9 max-w-xs" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== pipeline.name) patchPipeline.mutate({ id: pipeline.id, body: { name: v } }); }} />
          {pipeline.is_default ? <Badge variant="secondary">Default</Badge> : <Button variant="outline" size="sm" onClick={() => patchPipeline.mutate({ id: pipeline.id, body: { is_default: true } })}>Make default</Button>}
          {!pipeline.is_default && <Button variant="ghost" size="sm" className="ml-auto text-red-600 hover:text-red-600 dark:text-red-400" onClick={() => deletePipeline.mutate(pipeline.id)}><Trash2 /> Delete pipeline</Button>}
        </div>

        <ol className="space-y-2">
          {pipeline.stages.map((s, i) => (
            <StageRow key={s.id} stage={s} first={i === 0} last={i === pipeline.stages.length - 1} onMove={(d) => move(i, d)} onPatch={(body) => patchStage.mutate({ id: s.id, body })} onDelete={() => deleteStage.mutate(s.id)} />
          ))}
        </ol>

        <form className="flex items-center gap-2 pt-1" onSubmit={(e) => { e.preventDefault(); if (newStage.trim()) createStage.mutate(); }}>
          <Input value={newStage} onChange={(e) => setNewStage(e.target.value)} maxLength={100} placeholder="New stage name" aria-label="New stage name" className="h-9 max-w-xs" />
          <Button type="submit" variant="outline" disabled={!newStage.trim() || createStage.isPending}><Plus /> Add stage</Button>
        </form>
        <p className="text-xs text-muted-foreground">A deal moved to a won or lost stage is closed. A stage with deals in it cannot be deleted or switched between open, won and lost.</p>
      </div>
    </div>
  );
}

function StageRow({ stage, first, last, onMove, onPatch, onDelete }: { stage: Stage; first: boolean; last: boolean; onMove: (d: number) => void; onPatch: (b: { name?: string; probability?: number; kind?: StageKind }) => void; onDelete: () => void }) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
      <div className="flex flex-col">
        <Button variant="ghost" size="icon" className="size-6" aria-label={`Move ${stage.name} up`} disabled={first} onClick={() => onMove(-1)}><ArrowUp className="size-3.5" /></Button>
        <Button variant="ghost" size="icon" className="size-6" aria-label={`Move ${stage.name} down`} disabled={last} onClick={() => onMove(1)}><ArrowDown className="size-3.5" /></Button>
      </div>
      <Input key={`${stage.id}-${stage.name}`} defaultValue={stage.name} maxLength={100} aria-label="Stage name" className="h-9 min-w-40 flex-1" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== stage.name) onPatch({ name: v }); }} />
      <Select value={stage.kind} onValueChange={(v) => onPatch({ kind: v as StageKind })}>
        <SelectTrigger className="h-9 w-28" aria-label={`Type of ${stage.name}`}><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value="open">Open</SelectItem><SelectItem value="won">Won</SelectItem><SelectItem value="lost">Lost</SelectItem></SelectContent>
      </Select>
      <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <Input key={`${stage.id}-${stage.probability}`} type="number" min={0} max={100} defaultValue={stage.probability} aria-label={`Win probability of ${stage.name}`} className="h-9 w-20" onBlur={(e) => { const n = Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))); if (n !== stage.probability) onPatch({ probability: n }); }} />%
      </label>
      <Button variant="ghost" size="icon" className="size-8" aria-label={`Delete ${stage.name}`} onClick={onDelete}><Trash2 /></Button>
    </li>
  );
}
