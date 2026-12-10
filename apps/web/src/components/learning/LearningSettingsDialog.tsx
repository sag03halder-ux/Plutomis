"use client";

import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveSettings, type LearningSettings } from "@/lib/api/learning-api";
import { useInvalidateLearning } from "@/hooks/useLearning";

export function LearningSettingsDialog({ open, onClose, settings }: { open: boolean; onClose: () => void; settings: LearningSettings }) {
  const invalidate = useInvalidateLearning();
  const [weekly, setWeekly] = useState(settings.weekly_enabled);
  const [min, setMin] = useState(String(settings.min_occurrences));
  const [sample, setSample] = useState(String(settings.experiment_min_sample));
  useEffect(() => { if (open) { setWeekly(settings.weekly_enabled); setMin(String(settings.min_occurrences)); setSample(String(settings.experiment_min_sample)); } }, [open, settings]);
  const save = useMutation({
    mutationFn: () => saveSettings({ weekly_enabled: weekly, min_occurrences: Number(min), experiment_min_sample: Number(sample) }),
    onSuccess: () => { invalidate(); toast.success("Saved"); onClose(); },
    onError: (e: Error) => toast.error(e.message || "Could not save"),
  });
  const minOk = Number.isInteger(Number(min)) && Number(min) >= 2 && Number(min) <= 20;
  const sampleOk = Number.isInteger(Number(sample)) && Number(sample) >= 30 && Number(sample) <= 5000;
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Learning settings</DialogTitle>
          <DialogDescription>These only decide how much has to happen before something is suggested. They never change what is sent or any limit.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <label className="flex items-start justify-between gap-4 rounded-md border px-3 py-2.5 text-sm">
            <span><span className="font-medium">Look for improvements every week</span><span className="block text-xs text-muted-foreground">Collects what repeats and prepares proposals, within the Brain's model budget. You can always start it yourself.</span></span>
            <Switch checked={weekly} onCheckedChange={setWeekly} aria-label="Look for improvements every week" />
          </label>
          <div className="space-y-1.5">
            <Label htmlFor="ls-min">Times something must repeat before it can become a proposal</Label>
            <Input id="ls-min" type="number" inputMode="numeric" min={2} max={20} value={min} onChange={(e) => setMin(e.target.value)} aria-invalid={!minOk} />
            <p className="text-xs text-muted-foreground">From 2 to 20. Default 3.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ls-sample">Default attempts per wording in an experiment</Label>
            <Input id="ls-sample" type="number" inputMode="numeric" min={30} max={5000} value={sample} onChange={(e) => setSample(e.target.value)} aria-invalid={!sampleOk} />
            <p className="text-xs text-muted-foreground">From 30 to 5,000. Default 100. No winner is named before it.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={!minOk || !sampleOk || save.isPending}>{save.isPending && <Loader2Icon className="animate-spin" />} Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
