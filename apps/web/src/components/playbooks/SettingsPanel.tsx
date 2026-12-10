"use client";

import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useUpdateSettings } from "@/hooks/usePlaybooks";
import type { Settings } from "@/lib/api/playbooks-api";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** Workspace limits for playbooks: the kill switch, the most proposals a day, and a quiet window. These only ever make playbooks do less. */
export function SettingsPanel({ open, onOpenChange, settings, canEdit }: { open: boolean; onOpenChange: (o: boolean) => void; settings: Settings; canEdit: boolean }) {
  const save = useUpdateSettings();
  const [d, setD] = useState<Settings>(settings);
  useEffect(() => { if (open) setD(settings); }, [open, settings]);
  const quiet = d.quiet_start !== null && d.quiet_end !== null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md" data-testid="playbook-settings">
        <DialogHeader><DialogTitle>Playbook settings</DialogTitle><DialogDescription>Limits for every playbook in this workspace.</DialogDescription></DialogHeader>
        <div className="space-y-5">
          <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
            <div className="space-y-0.5"><Label htmlFor="pb-kill" className="text-sm font-medium">Pause all playbooks</Label><p className="text-xs text-muted-foreground">Nothing new is proposed while this is on. What already waits in the inbox stays there.</p></div>
            <Switch id="pb-kill" checked={d.kill_switch} onCheckedChange={(v) => setD({ ...d, kill_switch: v })} disabled={!canEdit} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pb-cap" className="text-xs">Most suggested steps per day</Label>
            <Input id="pb-cap" type="number" min={1} max={500} value={d.daily_cap} onChange={(e) => setD({ ...d, daily_cap: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} disabled={!canEdit} className="max-w-32" />
            <p className="text-xs text-muted-foreground">Once the day's number is reached, playbooks wait until tomorrow. The default is 50.</p>
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3"><Label htmlFor="pb-quiet" className="text-sm font-medium">Quiet hours</Label><Switch id="pb-quiet" checked={quiet} disabled={!canEdit} onCheckedChange={(v) => setD({ ...d, quiet_start: v ? 22 : null, quiet_end: v ? 7 : null })} /></div>
            <p className="text-xs text-muted-foreground">Steps that become due in quiet hours are made when they end.</p>
            {quiet && (
              <div className="grid grid-cols-2 gap-2">
                {([["quiet_start", "From"], ["quiet_end", "Until"]] as const).map(([k, label]) => (
                  <div key={k} className="space-y-1">
                    <Label className="text-xs">{label}</Label>
                    <Select value={String(d[k] ?? 0)} onValueChange={(v) => setD({ ...d, [k]: Number(v) })} disabled={!canEdit}>
                      <SelectTrigger aria-label={label}><SelectValue /></SelectTrigger>
                      <SelectContent>{HOURS.map((h) => <SelectItem key={h} value={String(h)}>{hour(h)}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                ))}
                <div className="col-span-2 space-y-1"><Label htmlFor="pb-tz" className="text-xs">Time zone</Label><Input id="pb-tz" value={d.timezone} onChange={(e) => setD({ ...d, timezone: e.target.value })} placeholder="Europe/Berlin" maxLength={64} disabled={!canEdit} /></div>
              </div>
            )}
          </div>
        </div>
        <DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>{canEdit && <Button disabled={save.isPending} onClick={() => save.mutate(d, { onSuccess: () => onOpenChange(false) })}>{save.isPending && <Loader2Icon className="animate-spin" />} Save</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
