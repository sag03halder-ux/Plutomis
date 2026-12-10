"use client";

import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveSettings, type BrainSettings, type BudgetLimits } from "@/lib/api/brain-check-api";
import { useInvalidateBrain } from "@/hooks/useBrainCheck";

const FIELDS: { key: keyof BudgetLimits; label: string; hint: string; min: number; max: number }[] = [
  { key: "run_max_calls", label: "Model calls per check", hint: "Most calls one check may make.", min: 1, max: 12 },
  { key: "fill_max_calls", label: "Model calls per fill", hint: "Most calls one fill from SOPs may make.", min: 1, max: 6 },
  { key: "day_max_calls", label: "Model calls per day", hint: "For the whole Brain, counted from midnight UTC.", min: 2, max: 200 },
  { key: "day_max_tokens", label: "Tokens per day", hint: "Words read and written, in tokens.", min: 20000, max: 2000000 },
];

/** Admin only: whether the weekly and automatic checks may use the model, and the budgets. Every number has a default and a range. */
export function BrainSettingsDialog({ open, onOpenChange, settings }: { open: boolean; onOpenChange: (o: boolean) => void; settings: BrainSettings }) {
  const invalidate = useInvalidateBrain();
  const [model, setModel] = useState(settings.model_checks_enabled);
  const [weekly, setWeekly] = useState(settings.weekly_enabled);
  const [nums, setNums] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!open) return;
    setModel(settings.model_checks_enabled);
    setWeekly(settings.weekly_enabled);
    setNums(Object.fromEntries(FIELDS.map((f) => [f.key, settings.overrides[f.key] ? String(settings.overrides[f.key]) : ""])));
  }, [open, settings]);
  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { model_checks_enabled: model, weekly_enabled: weekly };
      for (const f of FIELDS) body[f.key] = nums[f.key]?.trim() ? Number(nums[f.key]) : null;
      return saveSettings(body as Parameters<typeof saveSettings>[0]);
    },
    onSuccess: () => {
      invalidate();
      toast.success("Saved");
      onOpenChange(false);
    },
    onError: (e: Error) => toast.error(e.message || "Could not save"),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Brain check settings</DialogTitle>
          <DialogDescription>The model is used only for judgments. The deterministic checks always run and cost nothing.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <label className="flex items-start justify-between gap-4 text-sm">
            <span><span className="font-medium">Use the model in automatic checks</span><span className="block text-xs text-muted-foreground">The weekly check and the check after an SOP change then also judge pricing, bot setup and contradictions, within the budget.</span></span>
            <Switch checked={model} onCheckedChange={setModel} aria-label="Use the model in automatic checks" />
          </label>
          <label className="flex items-start justify-between gap-4 text-sm">
            <span><span className="font-medium">Weekly check</span><span className="block text-xs text-muted-foreground">Runs once a week and after your SOPs or profile change.</span></span>
            <Switch checked={weekly} onCheckedChange={setWeekly} aria-label="Weekly check" />
          </label>
          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-xs font-medium text-muted-foreground">Budgets (leave empty for the default)</p>
            {FIELDS.map((f) => (
              <div key={f.key} className="grid items-center gap-x-3 gap-y-1 sm:grid-cols-[1fr_8rem]">
                <Label htmlFor={`b-${f.key}`} className="text-sm">{f.label}<span className="block text-xs font-normal text-muted-foreground">{f.hint} Allowed {f.min.toLocaleString("en-US")} to {f.max.toLocaleString("en-US")}.</span></Label>
                <Input id={`b-${f.key}`} inputMode="numeric" value={nums[f.key] ?? ""} placeholder={String(settings.budget[f.key])} onChange={(e) => setNums((n) => ({ ...n, [f.key]: e.target.value.replace(/[^\d]/g, "") }))} />
              </div>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
