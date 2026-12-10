"use client";

import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspace } from "@/contexts/WorkspaceContext";
import { createExperiment, assignArm, type Arm, type Experiment } from "@/lib/api/learning-api";
import { campaignsApi } from "@/lib/api/campaigns-api";
import { templatesApi } from "@/lib/api/templates-api";
import { useInvalidateLearning } from "@/hooks/useLearning";

const asList = (d: unknown): any[] => (Array.isArray(d) ? d : Array.isArray((d as any)?.data) ? (d as any).data : []);

/** Propose an A/B comparison of a message template. It records the idea only: nothing is created or sent. */
export function ExperimentDialog({ open, onClose, defaultMin }: { open: boolean; onClose: () => void; defaultMin: number }) {
  const { workspaceId } = useWorkspace();
  const invalidate = useInvalidateLearning();
  const templates = useQuery({ queryKey: ["learning", workspaceId, "templates-pick"], queryFn: async () => asList((await templatesApi.list(workspaceId!)).data), enabled: open && !!workspaceId });
  const usable = useMemo(() => (templates.data ?? []).filter((t: any) => ["connection_request", "follow_up", "sales", "meeting", "email", "inmail"].includes(t.type)), [templates.data]);
  const [tplId, setTplId] = useState("");
  const [name, setName] = useState("");
  const [variant, setVariant] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [min, setMin] = useState(String(defaultMin));
  const tpl = usable.find((t: any) => t.id === tplId);
  const metric = tpl?.type === "connection_request" ? "acceptance_rate" : "reply_rate";

  useEffect(() => { if (open) { setTplId(""); setName(""); setVariant(""); setHypothesis(""); setMin(String(defaultMin)); } }, [open, defaultMin]);
  const create = useMutation({
    mutationFn: () => createExperiment({ name: name.trim(), hypothesis: hypothesis.trim() || undefined, template_id: tplId, variant_text: variant.trim(), metric, min_sample: Number(min) || undefined }),
    onSuccess: () => { invalidate(); toast.success("Experiment proposed. Nothing was created or sent."); onClose(); },
    onError: (e: Error) => toast.error(e.message || "Could not propose the experiment"),
  });
  const valid = !!tplId && name.trim().length > 0 && variant.trim().length > 0 && variant.trim() !== (tpl?.message ?? "").trim();

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !create.isPending) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Test two wordings</DialogTitle>
          <DialogDescription>Pick a message template and write a second wording. You then give each wording its own campaign; the tracker only counts what those campaigns already record. It never sends or starts anything.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="exp-template">Template to test</Label>
            <Select value={tplId} onValueChange={(v) => { setTplId(v); const t = usable.find((x: any) => x.id === v); setVariant(t?.message ?? ""); if (!name && t) setName(`${t.name ?? "Template"}: second wording`); }}>
              <SelectTrigger id="exp-template"><SelectValue placeholder={templates.isLoading ? "Loading templates" : usable.length ? "Choose a template" : "No templates yet"} /></SelectTrigger>
              <SelectContent>{usable.map((t: any) => <SelectItem key={t.id} value={t.id}>{t.name ?? "Untitled"}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exp-variant">Wording B</Label>
            <Textarea id="exp-variant" value={variant} onChange={(e) => setVariant(e.target.value)} rows={5} maxLength={2000} placeholder="Write the second wording. Keep the {{variables}} the first one uses." />
            {tpl && variant.trim() === (tpl.message ?? "").trim() && <p className="text-xs text-muted-foreground">Change the text so it differs from the current wording.</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exp-name">Name</Label>
            <Input id="exp-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={160} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="exp-hyp">What do you expect? (optional)</Label>
            <Input id="exp-hyp" value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} maxLength={500} placeholder="A shorter ask gets more replies" />
          </div>
          <div className="grid items-start gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Measured by</Label>
              <p className="rounded-md border bg-muted/30 px-3 py-2 text-sm">{tpl ? (metric === "acceptance_rate" ? "Acceptance rate" : "Reply rate") : "Set by the template type"}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exp-min">Attempts per wording</Label>
              <Input id="exp-min" type="number" inputMode="numeric" min={30} max={5000} value={min} onChange={(e) => setMin(e.target.value)} />
              <p className="text-xs text-muted-foreground">Needed before a result is named, from 30 to 5,000.</p>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={create.isPending}>Cancel</Button>
          <Button onClick={() => create.mutate()} disabled={!valid || create.isPending}>{create.isPending && <Loader2Icon className="animate-spin" />} Propose experiment</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Choose the campaign that uses one of the two wordings. The campaign itself is not edited or started. */
export function AssignDialog({ target, onClose }: { target: { exp: Experiment; arm: Arm } | null; onClose: () => void }) {
  const { workspaceId } = useWorkspace();
  const invalidate = useInvalidateLearning();
  const camps = useQuery({ queryKey: ["learning", workspaceId, "campaigns-pick"], queryFn: async () => asList((await campaignsApi.list(workspaceId!)).data), enabled: !!target && !!workspaceId });
  const [id, setId] = useState("");
  useEffect(() => setId(""), [target?.exp.id, target?.arm.label]);
  const taken = target?.exp.arms.map((a) => a.campaign_id).filter(Boolean) ?? [];
  const save = useMutation({
    mutationFn: () => assignArm(target!.exp.id, target!.arm.label, id),
    onSuccess: () => { invalidate(); toast.success("Saved. Counting starts from now."); onClose(); },
    onError: (e: Error) => toast.error(e.message || "Could not assign the campaign"),
  });
  return (
    <Dialog open={!!target} onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Campaign for text {target?.arm.label}</DialogTitle>
          <DialogDescription>Pick the campaign whose message uses this wording. Both campaigns should start from equal lists with the same working hours. Counting starts from the numbers it has now; the campaign is not changed or started.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="assign-campaign">Campaign</Label>
          <Select value={id} onValueChange={setId}>
            <SelectTrigger id="assign-campaign"><SelectValue placeholder={camps.isLoading ? "Loading campaigns" : "Choose a campaign"} /></SelectTrigger>
            <SelectContent>{(camps.data ?? []).filter((c: any) => !taken.includes(c.id)).map((c: any) => <SelectItem key={c.id} value={c.id}>{c.name ?? "Untitled"}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={!id || save.isPending}>{save.isPending && <Loader2Icon className="animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
